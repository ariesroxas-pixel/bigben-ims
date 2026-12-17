-- 024: storage for the Central Warehouse (CW) app code, now multi-warehouse.
-- The CW screens save "documents" (path + JSON) through fs_commit(), the same way they did
-- in the old CW project. Each warehouse's records live under  wh/<WAREHOUSE CODE>/...
-- Shared records: users/<uid>, meta/directory (sign-in list), meta/bootstrap, meta/warehouses.
-- Access: a person sees and saves only the warehouses in their users/<uid> record
-- (allWarehouses = every warehouse). Only an admin with allWarehouses manages users and the warehouse list.

create table if not exists public.fs_docs (
  path       text primary key,
  col        text not null,
  id         text not null,
  data       jsonb not null default '{}'::jsonb,
  version    bigint not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
create index if not exists fs_docs_col_idx on public.fs_docs (col);
alter table public.fs_docs enable row level security;

-- ---------- who may do what ----------
create or replace function public.fs_me()
returns jsonb language sql stable security definer set search_path = '' as $$
  select d.data from public.fs_docs d where d.path = 'users/' || auth.uid()::text
$$;

create or replace function public.fs_is_global(p text)
returns boolean language sql immutable set search_path = '' as $$
  select p ~ '^users/[^/]+$' or p in ('meta/directory', 'meta/bootstrap', 'meta/warehouses')
$$;

create or replace function public.fs_wh_of(p text)
returns text language sql immutable set search_path = '' as $$
  select substring(p from '^wh/([^/]+)/.+')
$$;

create or replace function public.fs_main_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((m->>'role') = 'admin' and (m->>'allWarehouses')::boolean and coalesce((m->>'active')::boolean, true), false)
  from (select public.fs_me() m) x
$$;

create or replace function public.fs_has_wh(p_code text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(
    coalesce((m->>'active')::boolean, true)
    and (coalesce((m->>'allWarehouses')::boolean, false) or coalesce(m->'warehouses', '[]'::jsonb) ? p_code)
    and exists (select 1 from public.warehouses w where w.code = p_code and w.is_active),
  false)
  from (select public.fs_me() m) x
$$;

create or replace function public.fs_can_read(p text)
returns boolean language sql stable security definer set search_path = '' as $$
  select case
    when p in ('meta/directory', 'meta/bootstrap', 'meta/warehouses') then true
    when p ~ '^users/[^/]+$' then auth.uid() is not null
    when public.fs_wh_of(p) is not null then auth.uid() is not null and public.fs_has_wh(public.fs_wh_of(p))
    else false end
$$;

create or replace function public.fs_can_write(p text)
returns boolean language sql stable security definer set search_path = '' as $$
  select case
    when auth.uid() is null then false
    when p in ('meta/directory', 'meta/warehouses') then public.fs_main_admin()
    when p ~ '^users/[^/]+$' then public.fs_main_admin() or p = 'users/' || auth.uid()::text
    when public.fs_wh_of(p) is not null then public.fs_has_wh(public.fs_wh_of(p))
      and coalesce(public.fs_me()->>'role', '') <> 'viewer'
    else false end
$$;

drop policy if exists fs_docs_read on public.fs_docs;
create policy fs_docs_read on public.fs_docs for select to anon, authenticated using (public.fs_can_read(path));
-- no insert/update/delete policies: every save goes through fs_commit()

-- ---------- applying field operations ----------
create or replace function public._fs_now()
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('__ts', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
$$;

-- one field operation {"__op": ..., "v": ...} applied to the old value
create or replace function public._fs_op(old jsonb, op jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare k text := op->>'__op'; v jsonb := op->'v'; arr jsonb; x jsonb;
begin
  if k = 'serverTs' then return public._fs_now(); end if;
  if k = 'delete' then return null; end if;
  if k = 'inc' then
    return to_jsonb(coalesce(case when jsonb_typeof(old) = 'number' then old::text::numeric end, 0) + coalesce(v::text::numeric, 0));
  end if;
  if k = 'arrayUnion' then
    arr := case when jsonb_typeof(old) = 'array' then old else '[]'::jsonb end;
    for x in select value from jsonb_array_elements(coalesce(v, '[]'::jsonb)) loop
      if not arr @> jsonb_build_array(x) then arr := arr || jsonb_build_array(x); end if;
    end loop;
    return arr;
  end if;
  if k = 'arrayRemove' then
    arr := case when jsonb_typeof(old) = 'array' then old else '[]'::jsonb end;
    return coalesce((select jsonb_agg(e) from jsonb_array_elements(arr) e
                     where not coalesce(v, '[]'::jsonb) @> jsonb_build_array(e)), '[]'::jsonb);
  end if;
  raise exception 'Unknown field operation %', k using errcode = '22023';
end $$;

create or replace function public._fs_is_op(v jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select jsonb_typeof(v) = 'object' and v ? '__op'
$$;

create or replace function public._fs_is_map(v jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select jsonb_typeof(v) = 'object' and not v ? '__op'
     and not ((v ? '__ts' or v ? '__ref') and (select count(*) from jsonb_object_keys(v)) = 1)
$$;

-- put "nw" onto "old": field operations run against the old value; with deep, maps merge key by key
create or replace function public._fs_apply(old jsonb, nw jsonb, deep boolean)
returns jsonb language plpgsql stable set search_path = '' as $$
declare r jsonb := case when jsonb_typeof(old) = 'object' then old else '{}'::jsonb end;
        k text; v jsonb; res jsonb;
begin
  for k, v in select key, value from jsonb_each(nw) loop
    if public._fs_is_op(v) then
      res := public._fs_op(r->k, v);
    elsif public._fs_is_map(v) then
      res := public._fs_apply(case when deep then r->k else '{}'::jsonb end, v, deep);
    else
      res := v;
    end if;
    if res is null then r := r - k; else r := jsonb_set(r, array[k], res, true); end if;
  end loop;
  return r;
end $$;

-- update(): keys may be dotted field paths ("a.b.c"); each value replaces what is at its path
create or replace function public._fs_update(old jsonb, nw jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare r jsonb := old; k text; v jsonb; p text[]; res jsonb; i int; cur jsonb;
begin
  for k, v in select key, value from jsonb_each(nw) loop
    p := string_to_array(k, '.');
    if public._fs_is_op(v) then res := public._fs_op(r #> p, v);
    elsif public._fs_is_map(v) then res := public._fs_apply('{}'::jsonb, v, true);
    else res := v; end if;
    if res is null then
      r := r #- p;
    else
      -- make sure every parent map exists
      for i in 1 .. array_length(p, 1) - 1 loop
        cur := r #> p[1:i];
        if cur is null or jsonb_typeof(cur) <> 'object' then r := jsonb_set(r, p[1:i], '{}'::jsonb, true); end if;
      end loop;
      r := jsonb_set(r, p, res, true);
    end if;
  end loop;
  return r;
end $$;

-- ---------- the one way to save ----------
-- p_reads:  [{path, version}]  versions read inside a transaction (0 = did not exist); any change aborts (40001)
-- p_writes: [{op: set|merge|update|delete, path, data}]
create or replace function public.fs_commit(p_reads jsonb, p_writes jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare rd jsonb; w jsonb; cur public.fs_docs%rowtype; p text; op text; nd jsonb; vers jsonb := '{}'::jsonb; me jsonb;
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '42501'; end if;

  for rd in select value from jsonb_array_elements(coalesce(p_reads, '[]'::jsonb)) loop
    select * into cur from public.fs_docs where path = rd->>'path' for update;
    if coalesce(cur.version, 0) <> coalesce((rd->>'version')::bigint, 0) then
      raise exception 'Someone else saved % first. Try again.', rd->>'path' using errcode = '40001';
    end if;
  end loop;

  for w in select value from jsonb_array_elements(coalesce(p_writes, '[]'::jsonb)) loop
    p := w->>'path'; op := w->>'op';
    if p is null or p !~ '^[^/]+/[^/]+(/[^/]+/[^/]+)*$' then
      raise exception 'Invalid record path %', p using errcode = '22023';
    end if;
    if not public.fs_can_write(p) then
      raise exception 'permission denied: you can''t save % in this warehouse', p using errcode = '42501';
    end if;
    select * into cur from public.fs_docs where path = p for update;

    if op = 'delete' then
      delete from public.fs_docs where path = p;
      vers := jsonb_set(vers, array[p], '0');
      continue;
    elsif op = 'set' then
      nd := public._fs_apply('{}'::jsonb, coalesce(w->'data', '{}'::jsonb), true);
    elsif op = 'merge' then
      nd := public._fs_apply(coalesce(cur.data, '{}'::jsonb), coalesce(w->'data', '{}'::jsonb), true);
    elsif op = 'update' then
      if cur.path is null then raise exception 'No record to update: %', p using errcode = 'P0002'; end if;
      nd := public._fs_update(cur.data, coalesce(w->'data', '{}'::jsonb));
    else
      raise exception 'Unknown write %', op using errcode = '22023';
    end if;

    -- people who are not the main admin can't change their own role or warehouse access
    if p ~ '^users/' and not public.fs_main_admin() then
      if cur.path is null then
        raise exception 'permission denied: ask the IM Head to add your account' using errcode = '42501';
      end if;
      if coalesce(cur.data->'role', 'null') <> coalesce(nd->'role', 'null')
         or coalesce(cur.data->'allWarehouses', 'null') <> coalesce(nd->'allWarehouses', 'null')
         or coalesce(cur.data->'warehouses', 'null') <> coalesce(nd->'warehouses', 'null')
         or coalesce(cur.data->'active', 'null') <> coalesce(nd->'active', 'null') then
        raise exception 'permission denied: only the IM Head can change roles or warehouse access' using errcode = '42501';
      end if;
    end if;

    insert into public.fs_docs as d (path, col, id, data, version, updated_at, updated_by)
    values (p, regexp_replace(p, '/[^/]+$', ''), regexp_replace(p, '^.*/', ''), nd, 1, now(), auth.uid())
    on conflict (path) do update set data = excluded.data, version = d.version + 1, updated_at = now(), updated_by = auth.uid()
    returning version into cur.version;
    vers := jsonb_set(vers, array[p], to_jsonb(cur.version));
  end loop;
  return jsonb_build_object('ok', true, 'versions', vers);
end $$;

revoke all on function public.fs_commit(jsonb, jsonb) from public, anon;
grant execute on function public.fs_commit(jsonb, jsonb) to authenticated;
grant select on public.fs_docs to anon, authenticated;
revoke insert, update, delete on public.fs_docs from anon, authenticated;

-- live updates
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'fs_docs') then
    alter publication supabase_realtime add table public.fs_docs;
  end if;
end $$;

-- New sign-in accounts. Open sign-up stays off in Supabase; the CW "Add user" screen calls this instead.
create or replace function public.fs_signup(p_email text, p_password text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare uid uuid := gen_random_uuid(); em text := lower(trim(p_email));
begin
  if not public.fs_main_admin() then
    raise exception 'permission denied: only the IM Head can add accounts' using errcode = '42501';
  end if;
  if em !~ '^[^@\s]+@[^@\s]+$' then raise exception 'invalid email' using errcode = '22023'; end if;
  if length(coalesce(p_password, '')) < 8 then
    raise exception 'Password should be at least 8 characters.' using errcode = '22023';
  end if;
  if exists (select 1 from auth.users where email = em) then
    raise exception 'User already registered' using errcode = '23505';
  end if;
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                          raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                          confirmation_token, recovery_token, email_change_token_new, email_change)
  values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', em,
          extensions.crypt(p_password, extensions.gen_salt('bf')), now(),
          '{"provider":"email","providers":["email"]}', '{}'::jsonb, now(), now(), '', '', '', '');
  insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), uid, uid::text,
          jsonb_build_object('sub', uid::text, 'email', em, 'email_verified', true), 'email', now(), now(), now());
  return uid;
end $$;
revoke all on function public.fs_signup(text, text) from public, anon;
grant execute on function public.fs_signup(text, text) to authenticated;

-- shared records: the warehouse list, and the bootstrap marker (so nobody can claim "first admin")
insert into public.fs_docs (path, col, id, data)
select 'meta/warehouses', 'meta', 'warehouses', jsonb_build_object('list',
  (select jsonb_agg(jsonb_build_object('code', code, 'name', name, 'type', type) order by sort nulls last, code)
     from public.warehouses where is_active))
on conflict (path) do update set data = excluded.data, version = public.fs_docs.version + 1, updated_at = now();

insert into public.fs_docs (path, col, id, data)
values ('meta/bootstrap', 'meta', 'bootstrap', jsonb_build_object('by', 'setup', 'at', public._fs_now()))
on conflict (path) do nothing;

-- every existing account gets its CW user record (role/warehouses taken from the old profile)
insert into public.fs_docs (path, col, id, data)
select 'users/' || p.id, 'users', p.id::text, jsonb_build_object(
  'name', p.full_name, 'username', p.username, 'title', coalesce(p.position, ''),
  'role', case when p.role::text = 'admin' then 'admin' when p.role::text in ('viewer') then 'viewer'
               when p.role::text = 'auditor' then 'auditor' else 'warehouseman' end,
  'active', p.is_active, 'authEmail', u.email, 'mustChangePassword', p.must_change_password,
  'allWarehouses', p.all_warehouses,
  'warehouses', coalesce((select jsonb_agg(w.code) from public.user_warehouses uw join public.warehouses w on w.id = uw.warehouse_id where uw.user_id = p.id), '[]'::jsonb),
  'createdAt', jsonb_build_object('__ts', to_char(p.created_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
from public.profiles p join auth.users u on u.id = p.id
on conflict (path) do nothing;

-- the sign-in list (username -> sign-in email) the CW login screen reads
insert into public.fs_docs (path, col, id, data)
select 'meta/directory', 'meta', 'directory', jsonb_build_object('accounts',
  coalesce(jsonb_agg(jsonb_build_object('username', d.data->>'username', 'name', d.data->>'name', 'title', d.data->>'title',
                                        'role', d.data->>'role', 'authEmail', d.data->>'authEmail')), '[]'::jsonb),
  'updatedAt', public._fs_now())
from public.fs_docs d where d.col = 'users' and coalesce((d.data->>'active')::boolean, true)
on conflict (path) do nothing;

-- each warehouse prints its own name as the issuing warehouse
insert into public.fs_docs (path, col, id, data)
select 'wh/' || code || '/settings/app', 'wh/' || code || '/settings', 'app',
       jsonb_build_object('issuingWarehouses', jsonb_build_array(name))
from public.warehouses where is_active
on conflict (path) do nothing;
