// The rules of server/src/rpc.rs and server/src/error.rs, for calls answered
// beside the database. Keep the two in step.
//
// A browser may call a function only when it is in schema `public`, EXECUTE-able
// by role `authenticated` and not `internal_*`. SQL is built from the database's
// own catalog names, never from the request; values travel as one jsonb parameter.

export interface Signature {
  name: string;
  args: { name: string; type: string; optional: boolean }[];
  returnsSet: boolean;
  returnsVoid: boolean;
}

export type Catalog = Map<string, Signature[]>;

export const CATALOG_SQL = `
select p.proname::text as name,
       coalesce(p.proargnames, '{}')::text[] as arg_names,
       coalesce((select array_agg(format_type(t, null) order by i)
                   from unnest(p.proargtypes::oid[]) with ordinality u(t, i)), '{}')::text[] as arg_types,
       p.pronargdefaults::int as n_defaults,
       p.proretset as returns_set,
       (p.prorettype = 'pg_catalog.void'::regtype) as returns_void
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.prokind = 'f'
  and p.proargmodes is null
  and p.pronargs = coalesce(array_length(p.proargnames, 1), 0)
  and p.proname not like 'internal\\_%'
  and has_function_privilege('authenticated', p.oid, 'execute')`;

export interface CatalogRow {
  name: string;
  arg_names: string[];
  arg_types: string[];
  n_defaults: number;
  returns_set: boolean;
  returns_void: boolean;
}

export function toCatalog(rows: CatalogRow[]): Catalog {
  const out: Catalog = new Map();
  for (const r of rows) {
    const firstDefault = r.arg_names.length - r.n_defaults;
    const sig: Signature = {
      name: r.name,
      args: r.arg_names.map((name, i) => ({ name, type: r.arg_types[i], optional: i >= firstDefault })),
      returnsSet: r.returns_set,
      returnsVoid: r.returns_void,
    };
    out.set(r.name, [...(out.get(r.name) ?? []), sig]);
  }
  return out;
}

export class RpcError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fieldErrors: Record<string, unknown>;
  readonly retryable: boolean;
  readonly requestId?: string;

  constructor(status: number, code: string, message: string, more: { fieldErrors?: Record<string, unknown>; retryable?: boolean; requestId?: string } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.fieldErrors = more.fieldErrors ?? {};
    this.retryable = more.retryable ?? false;
    this.requestId = more.requestId;
  }

  body(requestId: string) {
    return { error: { code: this.code, message: this.message, field_errors: this.fieldErrors, retryable: this.retryable, request_id: this.requestId ?? requestId } };
  }
}

const invalid = (message: string, fieldErrors?: Record<string, unknown>) => new RpcError(422, "VALIDATION_FAILED", message, { fieldErrors });
export const notFound = () => new RpcError(404, "NOT_FOUND", "Not found.");
export const signInFirst = () => new RpcError(401, "AUTH_REQUIRED", "Please sign in.");
const internal = () => new RpcError(500, "INTERNAL", "Something went wrong. Please try again.", { retryable: true });

export const nameOk = (name: string) => /^[a-z0-9][a-z0-9_]{0,62}$/.test(name) && !name.startsWith("internal_");

/** Picks the overload whose parameters accept exactly the given keys. */
function pick(sigs: Signature[], keys: string[]): Signature {
  let best: Signature | undefined;
  let unknown: string | undefined;
  let missing: string | undefined;
  for (const s of sigs) {
    const extra = keys.find((k) => !s.args.some((a) => a.name === k));
    if (extra !== undefined) {
      unknown ??= extra;
      continue;
    }
    const lacks = s.args.find((a) => !a.optional && !keys.includes(a.name));
    if (lacks) {
      missing ??= lacks.name;
      continue;
    }
    if (!best || s.args.length < best.args.length) best = s;
  }
  if (best) return best;
  if (missing !== undefined) throw invalid(`Missing value: ${missing}.`, { [missing]: "required" });
  if (unknown !== undefined) throw invalid(`Unknown field: ${unknown}.`, { [unknown]: "unknown" });
  throw invalid("Invalid arguments.");
}

const quote = (s: string) => `"${s.replaceAll('"', '""')}"`;

export function buildSql(sig: Signature, keys: string[]): string {
  const used = sig.args.filter((a) => keys.includes(a.name));
  const fn = `public.${quote(sig.name)}`;
  const call = `${fn}(${used.map((a) => `${quote(a.name)} => x.${quote(a.name)}`).join(", ")})`;
  const from = `jsonb_to_record($1::jsonb) as x(${used.map((a) => `${quote(a.name)} ${a.type}`).join(", ")})`;
  const none = used.length === 0;
  if (sig.returnsSet) {
    const rows = "select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) from";
    return none ? `${rows} ${fn}() r where $1::jsonb is not null` : `${rows} ${from} cross join lateral ${call} r`;
  }
  if (sig.returnsVoid) return none ? `select null::jsonb from (select ${fn}()) v where $1::jsonb is not null` : `select null::jsonb from (select ${call} from ${from}) v`;
  return none ? `select to_jsonb(${fn}()) where $1::jsonb is not null` : `select to_jsonb(${call}) from ${from}`;
}

/** SQL and jsonb text for a call. The body's own text is sent on, so numbers keep every digit. */
export function prepare(catalog: Catalog, name: string, contentType: string | null, body: string): { sql: string; arg: string } {
  const sigs = nameOk(name) ? catalog.get(name) : undefined;
  if (!sigs) {
    // Same order as the Rust server: a bad name first, then a bad body, then an unknown name.
    if (nameOk(name)) parse(contentType, body);
    throw notFound();
  }
  const args = parse(contentType, body);
  const keys = Object.keys(args ?? {});
  return { sql: buildSql(pick(sigs, keys), keys), arg: args ? body : "{}" };
}

function parse(contentType: string | null, body: string): object | null {
  if (/^[\t\n\f\r ]*$/.test(body)) return null;
  if (contentType?.split(";")[0].trim() !== "application/json") throw new RpcError(415, "UNSUPPORTED_MEDIA_TYPE", "Send JSON (Content-Type: application/json).");
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    throw new RpcError(400, "INVALID_JSON", "The request body is not valid JSON.");
  }
  if (v === null) return null;
  if (typeof v !== "object" || Array.isArray(v)) throw invalid("The request body must be a JSON object.");
  return v;
}

const STATUS: Record<string, number> = { AUTH_REQUIRED: 401, NOT_FOUND: 404, FILE_TOO_LARGE: 413, INVALID_FILE_TYPE: 415, RATE_LIMITED: 429 };
for (const c of ["ACCESS_DENIED", "PASSWORD_CHANGE_REQUIRED", "REAUTH_REQUIRED", "ACCOUNT_INACTIVE", "SELF_APPROVAL_FORBIDDEN", "VERIFICATION_FAILED"]) STATUS[c] = 403;
for (const c of ["STALE_VERSION", "CONFLICT", "REQUEST_LOCKED", "IDEMPOTENCY_CONFLICT", "OPERATION_IN_PROGRESS", "CREDENTIAL_OPERATION_PENDING", "PERIOD_BUSY", "ARCHIVE_STALE", "OVERLAPPING_LEAVE", "LEAVE_ATTENDANCE_CONFLICT"]) STATUS[c] = 409;

const INVALID_VALUE = new Set(["22P02", "22007", "22008", "22003", "22023", "22001", "23502", "23514", "22004", "2201B"]);

/** A database error as the browser may see it. SQL text never leaves the server. */
export function fromDatabase(e: { code?: string; message?: string; detail?: string }): RpcError {
  const state = e.code ?? "";
  if (state === "P0001" && /^[A-Z_]+$/.test(e.message ?? "")) {
    const code = e.message!;
    let d: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(e.detail ?? "{}");
      if (parsed && typeof parsed === "object") d = parsed as Record<string, unknown>;
    } catch {
      /* no usable detail */
    }
    const fields = d.field_errors;
    return new RpcError(STATUS[code] ?? 422, code, typeof d.message === "string" ? d.message : code, {
      fieldErrors: fields && typeof fields === "object" && !Array.isArray(fields) ? (fields as Record<string, unknown>) : {},
      retryable: d.retryable === true,
      requestId: typeof d.request_id === "string" ? d.request_id : undefined,
    });
  }
  if (state === "42501") return new RpcError(403, "ACCESS_DENIED", "You do not have access to this.");
  if (INVALID_VALUE.has(state)) return invalid("Some values are not valid.");
  if (state === "23505") return new RpcError(409, "CONFLICT", "This already exists.");
  if (state === "23503") return invalid("A referenced record does not exist.");
  if (["40001", "40P01", "55P03"].includes(state)) return new RpcError(409, "CONFLICT", "Someone else changed this at the same time. Please try again.", { retryable: true });
  if (state === "57014") return new RpcError(503, "UNAVAILABLE", "That took too long. Please try again.", { retryable: true });
  return internal();
}
