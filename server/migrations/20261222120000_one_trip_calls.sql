-- [web-hrms] One round trip per API call.
--
-- A signed-in call used to take five trips to the database: resolve the
-- cookie, BEGIN, set the caller, run the function, COMMIT. This does the same
-- steps, in the same order, inside one statement (its own transaction).
--
-- * SECURITY INVOKER on purpose: Postgres does not allow changing `role` in a
--   definer function, and this way it grants nobody anything new. Only the
--   owner (the API server's login) can execute it.
-- * p_sql is built by the server from catalog names only (server/src/rpc.rs);
--   values travel in p_arg. It runs as role `authenticated`, as before.
-- * No `set search_path`: p_sql names types the way the server's catalog query
--   printed them, under the login's normal path. Everything here is qualified.
-- * Returns no row when the cookie is unknown, expired or idle. The API then
--   runs iam.resolve_session, which removes the session, and answers 401.
-- * last_seen_at is written after the call, at most every 5 minutes, so the
--   parallel calls of one page never wait for each other's session row.
create or replace function iam.call_as_session(p_token_hash bytea, p_request_id uuid, p_sql text, p_arg jsonb)
returns setof jsonb
language plpgsql volatile security invoker as $$
declare
  v_session uuid;
  v_user uuid;
  v_email text;
  v_seen timestamptz;
  v_out jsonb;
begin
  select s.id, s.user_id, u.email, s.last_seen_at into v_session, v_user, v_email, v_seen
    from iam.sessions s join iam.users u on u.id = s.user_id
   where s.token_hash = p_token_hash
     and (s.not_after is null or s.not_after > pg_catalog.now())
     and s.last_seen_at > pg_catalog.now() - iam.idle_timeout();
  if not found then return; end if;

  perform pg_catalog.set_config('request.jwt.claims', pg_catalog.jsonb_build_object(
            'sub', v_user, 'role', 'authenticated', 'session_id', v_session, 'email', v_email)::text, true),
          pg_catalog.set_config('hrms.request_id', p_request_id::text, true);
  perform pg_catalog.set_config('role', 'authenticated', true);
  execute p_sql into v_out using p_arg;

  if v_seen < pg_catalog.now() - interval '5 minutes' then
    perform pg_catalog.set_config('role', 'none', true);
    update iam.sessions set last_seen_at = pg_catalog.now(), refreshed_at = pg_catalog.now()
     where id = v_session and last_seen_at = v_seen;
    perform pg_catalog.set_config('role', 'authenticated', true);
  end if;
  return next v_out;
end;
$$;

revoke all on function iam.call_as_session(bytea, uuid, text, jsonb) from public, anon, authenticated, service_role;
