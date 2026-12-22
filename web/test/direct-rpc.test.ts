import { beforeEach, describe, expect, it, vi } from "vitest";
import { fromDatabase, nameOk, prepare, toCatalog } from "@/server/rpc-sql";

const db = vi.hoisted(() => ({ callAsSession: vi.fn() }));
vi.mock("@/server/rpc-db", async (original) => ({ ...(await original<typeof import("@/server/rpc-db")>()), callAsSession: db.callAsSession }));

import { POST } from "@/app/api/v1/rpc/[name]/route";
import { proxy } from "@/proxy";
import { NextRequest } from "next/server";
import { NotStarted, poolConfig } from "@/server/rpc-db";

const catalog = toCatalog([
  { name: "list_holidays", arg_names: ["p_year"], arg_types: ["integer"], n_defaults: 0, returns_set: false, returns_void: false },
  { name: "list_my_requests", arg_names: ["p_kind", "p_limit"], arg_types: ["text", "integer"], n_defaults: 2, returns_set: false, returns_void: false },
]);
const JSON_TYPE = "application/json";

describe("direct data calls: the statement", () => {
  it("values travel as one bound parameter, never inside the SQL", () => {
    const q = prepare(catalog, "list_holidays", JSON_TYPE, `{"p_year":"2026'); drop table x;--"}`);
    expect(q.sql).toContain("$1");
    expect(q.sql).not.toContain("drop table");
    expect(q.arg).toContain("drop table");
  });
  it("only listed functions and their own fields are accepted", () => {
    expect(() => prepare(catalog, "pg_sleep", JSON_TYPE, "{}")).toThrow(expect.objectContaining({ status: 404 }));
    expect(() => prepare(catalog, "list_holidays", JSON_TYPE, `{"p_other":1}`)).toThrow(expect.objectContaining({ status: 422 }));
    expect(() => prepare(catalog, "list_holidays", JSON_TYPE, "{bad")).toThrow(expect.objectContaining({ status: 400 }));
    expect(() => prepare(catalog, "list_my_requests", JSON_TYPE, "{}")).not.toThrow();
    for (const n of ["internal_x", 'a"b', "A", "", "x".repeat(64)]) expect(nameOk(n)).toBe(false);
  });
  it("keeps the database's own refusals and hides unexpected errors", () => {
    expect(fromDatabase({ code: "P0001", message: "VALIDATION_FAILED", detail: `{"message":"Check it","field_errors":{"date":"Too old"}}` })).toMatchObject({ status: 422, fieldErrors: { date: "Too old" } });
    const e = fromDatabase({ code: "XX000", message: "relation secret_table is broken" });
    expect(e.status).toBe(500);
    expect(JSON.stringify(e.body("r"))).not.toContain("secret_table");
  });
  it("uses Supabase's transaction pooler with its certificate checked", () => {
    const c = poolConfig("postgres://u.ref:p%40ss@aws-0-ap-south-1.pooler.supabase.com:5432/postgres");
    expect(c).toMatchObject({ port: 6543, password: "p@ss", ssl: { ca: expect.stringContaining("BEGIN CERTIFICATE") } });
    expect(c.ssl).not.toHaveProperty("rejectUnauthorized", false);
  });
});

describe("direct data calls: the route", () => {
  const call = (headers: Record<string, string> = {}, body = "{}") =>
    POST(new Request("https://hrms.example/api/v1/rpc/get_dashboard", { method: "POST", body, headers: { host: "hrms.example", origin: "https://hrms.example", "content-type": JSON_TYPE, cookie: "a=1; __Host-hrms_session=tok", ...headers } }), { params: Promise.resolve({ name: "get_dashboard" }) });
  beforeEach(() => {
    db.callAsSession.mockReset();
    vi.stubEnv("API_ORIGIN", "https://api.example");
    vi.stubEnv("PROXY_SECRET", "s3cret");
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("answers with the session cookie's data and is never cached", async () => {
    db.callAsSession.mockResolvedValue(`{"data":1}`);
    const r = await call();
    expect([r.status, await r.text(), r.headers.get("cache-control")]).toEqual([200, `{"data":1}`, "no-store"]);
    expect(db.callAsSession).toHaveBeenCalledWith(expect.objectContaining({ token: "tok", name: "get_dashboard" }));
  });
  it("refuses other sites and oversized bodies before touching the database", async () => {
    expect((await call({ origin: "https://evil.example" })).status).toBe(403);
    expect((await call({ "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await call({}, "x".repeat(2 * 1024 * 1024 + 1))).status).toBe(413);
    expect(db.callAsSession).not.toHaveBeenCalled();
  });
  it("asks the API instead when the call never started, and only then", async () => {
    const fetched = vi.fn(async () => new Response(`{"data":"api"}`, { status: 200 }));
    vi.stubGlobal("fetch", fetched);
    db.callAsSession.mockRejectedValueOnce(new NotStarted("connect"));
    expect(await (await call()).text()).toBe(`{"data":"api"}`);
    const [url, init] = fetched.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("https://api.example/v1/rpc/get_dashboard");
    expect(new Headers(init.headers).get("x-proxy-secret")).toBe("s3cret");
    // A call that did start may have saved something: it is not sent twice.
    db.callAsSession.mockRejectedValueOnce(new Error("connection lost"));
    expect((await call()).status).toBe(500);
    expect(fetched).toHaveBeenCalledOnce();
  });
  it("is off until the database address is set", () => {
    const go = (path: string) => proxy(new NextRequest(`https://hrms.example${path}`, { method: "POST" })).headers;
    expect(go("/api/v1/rpc/get_dashboard").get("x-middleware-rewrite")).toBe("https://api.example/v1/rpc/get_dashboard");
    vi.stubEnv("RPC_DATABASE_URL", "postgres://x");
    expect(go("/api/v1/rpc/get_dashboard").get("x-middleware-next")).toBe("1");
    expect(go("/api/v1/auth/login").get("x-middleware-rewrite")).toBe("https://api.example/v1/auth/login");
  });
});
