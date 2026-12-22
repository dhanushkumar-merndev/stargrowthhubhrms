// The database connection for data calls answered beside the database.

import { createHash } from "node:crypto";
import { attachDatabasePool } from "@vercel/functions";
import pg from "pg";
import { CATALOG_SQL, type Catalog, type CatalogRow, fromDatabase, nameOk, prepare, signInFirst, toCatalog } from "./rpc-sql";
import { SUPABASE_CA } from "./supabase-ca";

const JSONB = 3802;
const CATALOG_MS = 5 * 60_000;
/** After the database could not be reached, calls go to Render for this long. */
const REST_MS = 30_000;

/** The call never started, so it is safe to send it to the Rust API instead. */
export class NotStarted extends Error {}

/** Render's DATABASE_URL works here too: Supabase's session pooler (5432) has
 *  few places, so many short web calls use its transaction pooler (6543). */
export function poolConfig(url: string): pg.PoolConfig {
  const u = new URL(url);
  const supabase = /\.supabase\.(com|co)$/.test(u.hostname);
  return {
    host: u.hostname,
    port: u.hostname.endsWith(".pooler.supabase.com") ? 6543 : Number(u.port || 5432),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.slice(1)) || "postgres",
    ssl: supabase ? { ca: SUPABASE_CA } : undefined,
    application_name: "web-hrms-rpc",
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 3_000,
    query_timeout: 20_000, // above the 15 s limit set for each call
    // jsonb is passed on as the database wrote it, not parsed and written again.
    types: { getTypeParser: ((oid: number, format?: "text") => (oid === JSONB ? (v: string) => v : pg.types.getTypeParser(oid, format))) as typeof pg.types.getTypeParser },
  };
}

let pool: pg.Pool | undefined;
let catalog: { at: number; value: Promise<Catalog> } | undefined;
let restUntil = 0;

function open(): pg.Pool {
  if (!pool) {
    pool = new pg.Pool(poolConfig(process.env.RPC_DATABASE_URL!));
    pool.on("error", () => {}); // an idle connection was closed; the pool opens another
    attachDatabasePool(pool);
  }
  return pool;
}

function functions(fresh = false): Promise<Catalog> {
  const age = Date.now() - (catalog?.at ?? 0);
  if (!catalog || age > (fresh ? 10_000 : CATALOG_MS)) {
    const value = open()
      .query<CatalogRow>(CATALOG_SQL)
      .then((r) => toCatalog(r.rows));
    const mine = { at: Date.now(), value };
    catalog = mine;
    value.catch(() => {
      if (catalog === mine) catalog = undefined;
    });
  }
  return catalog.value;
}

export interface Call {
  token: string | null;
  requestId: string;
  name: string;
  contentType: string | null;
  body: string;
}

/** Runs one call as the holder of the session cookie; returns its JSON text. */
export async function callAsSession(c: Call): Promise<string> {
  // Anything not shaped like one of our tokens never reaches the database.
  if (!c.token || !/^[A-Za-z0-9_-]{43}$/.test(c.token)) throw signInFirst();
  if (Date.now() < restUntil) throw new NotStarted("database resting");
  const hash = createHash("sha256").update(c.token).digest();

  let db: pg.PoolClient | undefined;
  let call: { sql: string; arg: string };
  try {
    let known: Catalog;
    const opening = open().connect();
    [db, known] = await Promise.all([opening, functions()]).catch((e) => {
      // One of the two failed; a connection that did open goes back to the pool.
      opening.then((c) => c.release(true)).catch(() => {});
      throw new NotStarted("connect", { cause: e });
    });
    const who = await db
      .query<{ session_id: string; user_id: string; email: string }>("select session_id, user_id, email from iam.resolve_session($1)", [hash])
      .catch((e) => {
        throw new NotStarted("session", { cause: e });
      });
    if (!who.rows[0]) throw signInFirst();
    // A function added by a newer release: read the list again before saying no.
    if (nameOk(c.name) && !known.has(c.name)) known = await functions(true).catch(() => known);
    call = prepare(known, c.name, c.contentType, c.body);

    const { session_id, user_id, email } = who.rows[0];
    await db
      .query("begin")
      .then(() =>
        db!.query(
          `select set_config('role', 'authenticated', true), set_config('request.jwt.claims', $1, true),
                  set_config('hrms.request_id', $2, true), set_config('statement_timeout', '15s', true)`,
          [JSON.stringify({ sub: user_id, role: "authenticated", session_id, email }), c.requestId],
        ),
      )
      .catch((e) => {
        throw new NotStarted("begin", { cause: e });
      });
  } catch (e) {
    if (e instanceof NotStarted) {
      restUntil = Date.now() + REST_MS;
      db?.release(true);
    } else db?.release();
    throw e;
  }

  try {
    const out = await db.query<[string | null]>({ text: call.sql, values: [call.arg], rowMode: "array" });
    await db.query("commit");
    db.release();
    return out.rows[0]?.[0] ?? "null";
  } catch (e) {
    const clean = await db.query("rollback").then(
      () => true,
      () => false,
    );
    db.release(!clean);
    const err = fromDatabase(e as { code?: string; message?: string; detail?: string });
    if (err.status === 500) console.error("rpc failed", { name: c.name, requestId: c.requestId, sqlstate: (e as { code?: string }).code });
    throw err;
  }
}
