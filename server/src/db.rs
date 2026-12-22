//! Postgres access. Every request runs in its own transaction where the role,
//! JWT-style claims, request id and statement timeout are set with
//! `set_config(..., true)` (transaction-local), so nothing leaks between
//! requests that share a pooled connection.

use std::time::Duration;

use serde::Serialize;
use serde_json::{Value, json};
use sqlx::{
    PgPool, Postgres, Transaction,
    postgres::{PgConnectOptions, PgPoolOptions},
};
use uuid::Uuid;

use crate::error::ApiResult;

/// Longest a single statement of a request may run.
const STATEMENT_TIMEOUT: &str = "15s";

pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

/// Who the database should believe is calling. Built only by the server after
/// it verified the session cookie (never from client input).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Claims {
    pub sub: Uuid,
    pub session_id: Uuid,
    /// The internal alias (iam.users.email); hrms.resolve_actor compares it.
    pub email: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Caller<'a> {
    /// A signed-in employee (role `authenticated`).
    User(&'a Claims),
    /// The server itself (role `service_role`): internal_* RPCs only.
    Service,
}

pub async fn connect(url: &str, max_connections: u32) -> Result<PgPool, sqlx::Error> {
    let opts: PgConnectOptions = url.parse()?;
    // Supabase's pooler and the free tier work best with few, recycled
    // connections. Every request already pays several round trips to the
    // database (BEGIN, claims, the call, COMMIT), so we avoid adding more:
    //  * prepared statements are cached on session connections (DEPLOY.md:
    //    session pooler, port 5432); without the cache every query is parsed
    //    twice (prepare + execute). Transaction-mode poolers (port 6543) cannot
    //    keep them, so the cache stays off there.
    //  * no ping before each checkout (two checkouts per request = two extra
    //    round trips). A dead connection fails one query and is dropped; the
    //    shorter idle timeout keeps that rare.
    let session_pooler = statement_cache_ok(&opts);
    let cache = if session_pooler { 100 } else { 0 };
    let opts = opts
        .statement_cache_capacity(cache)
        .application_name("web-hrms");
    PgPoolOptions::new()
        .max_connections(max_connections)
        .min_connections(1)
        .acquire_timeout(Duration::from_secs(10))
        .idle_timeout(Some(Duration::from_secs(120)))
        .max_lifetime(Some(Duration::from_secs(1800)))
        .test_before_acquire(false)
        // One-statement calls (query_as_session) cannot limit themselves: a
        // timeout set inside a statement only applies to the next one. A
        // transaction-mode pooler shares its connections, so it is left alone.
        .after_connect(move |conn, _| {
            Box::pin(async move {
                if session_pooler {
                    sqlx::query("select set_config('statement_timeout', $1, false)")
                        .bind(STATEMENT_TIMEOUT)
                        .execute(conn)
                        .await?;
                }
                Ok(())
            })
        })
        .connect_with(opts)
        .await
}

/// False for PgBouncer transaction pooling (Supabase port 6543), where a
/// prepared statement may land on another server connection.
fn statement_cache_ok(opts: &PgConnectOptions) -> bool {
    opts.get_port() != 6543
}

pub async fn migrate(pool: &PgPool) -> Result<(), sqlx::migrate::MigrateError> {
    // Migrations may take longer than a request is allowed to.
    let mut conn = pool.acquire().await?;
    let limit: String = sqlx::query_scalar("select current_setting('statement_timeout')")
        .fetch_one(&mut *conn)
        .await?;
    let set = "select set_config('statement_timeout', $1, false)";
    sqlx::query(set).bind("0").execute(&mut *conn).await?;
    MIGRATOR.run(&mut *conn).await?;
    sqlx::query(set).bind(limit).execute(&mut *conn).await?;
    Ok(())
}

/// Starts a transaction acting as `caller`. `request_id` must be a UUID.
pub async fn begin_as(
    pool: &PgPool,
    caller: Caller<'_>,
    request_id: Uuid,
) -> ApiResult<Transaction<'static, Postgres>> {
    let mut tx = pool.begin().await?;
    let (role, claims) = match caller {
        Caller::User(c) => (
            "authenticated",
            json!({ "sub": c.sub, "role": "authenticated", "session_id": c.session_id, "email": c.email }),
        ),
        Caller::Service => ("service_role", json!({ "role": "service_role" })),
    };
    sqlx::query(
        "select set_config('role', $1, true),
                set_config('request.jwt.claims', $2, true),
                set_config('hrms.request_id', $3, true),
                set_config('statement_timeout', $4, true)",
    )
    .bind(role)
    .bind(claims.to_string())
    .bind(request_id.to_string())
    .bind(STATEMENT_TIMEOUT)
    .execute(&mut *tx)
    .await?;
    Ok(tx)
}

/// Runs `select <sql>` returning one jsonb value inside a caller transaction.
pub async fn query_json(
    pool: &PgPool,
    caller: Caller<'_>,
    request_id: Uuid,
    sql: &str,
    arg: Value,
) -> ApiResult<Value> {
    let mut tx = begin_as(pool, caller, request_id).await?;
    let v: Option<Value> = sqlx::query_scalar(sql)
        .bind(arg)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(v.unwrap_or(Value::Null))
}

/// Runs `select <sql>` as the holder of a session cookie in one round trip
/// (iam.call_as_session). `None` = the cookie no longer opens a session.
pub async fn query_as_session(
    pool: &PgPool,
    token_hash: &[u8; 32],
    request_id: Uuid,
    sql: &str,
    arg: Value,
) -> ApiResult<Option<Value>> {
    // fetch_all reads to the end, so an error raised at commit is not missed.
    let call = "select iam.call_as_session($1, $2, $3, $4)";
    let rows: Vec<Option<Value>> = sqlx::query_scalar(call)
        .bind(&token_hash[..])
        .bind(request_id)
        .bind(sql)
        .bind(arg)
        .fetch_all(pool)
        .await?;
    Ok(rows.into_iter().next().map(|v| v.unwrap_or(Value::Null)))
}

/// Calls a `public.internal_*` function as the server with named arguments.
/// `name` and argument names are compile-time constants in our code.
pub async fn service_call(pool: &PgPool, name: &'static str, args: Value) -> ApiResult<Value> {
    crate::rpc::call_internal(pool, name, args, Uuid::new_v4()).await
}
