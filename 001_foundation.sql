-- =====================================================================
-- IM Big Ben Inventory Management System
-- 001_foundation.sql: warehouses, users and roles, items, audit log
-- Run once in Supabase > SQL Editor (or through the Management API).
-- =====================================================================

-- ---------- types ----------------------------------------------------
create type public.warehouse_type as enum ('central', 'plant', 'project_site');
-- admin       = IM Head, Supervisor, Controller (full access)
-- staff       = Central Warehouse staff (specialists, associates)
-- warehouseman= assigned warehouseman / aide of a warehouse
-- approver    = Project Engineer, Plant General Manager (approve for their warehouse)
-- auditor     = sees everything, submits counts
-- viewer      = read only
create type public.app_role as enum ('admin', 'staff', 'warehouseman', 'approver', 'auditor', 'viewer');
create type public.item_type as enum ('consumable', 'tool');
create type public.item_status as enum ('active', 'pending', 'rejected', 'inactive');

-- ---------- tables ---------------------------------------------------
create table public.warehouses (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique check (code ~ '^[A-Z0-9]{2,10}$'),
  name        text not null,
  type        public.warehouse_type not null,
  ws_prefix   text not null,                  -- e.g. CW-  or  PS-URC-
  address     text,
  is_active   boolean not null default true,
  sort        int not null default 100,
  created_at  timestamptz not null default now()
);

create table public.profiles (
  id                    uuid primary key references auth.users (id) on delete cascade,
  username              text not null unique check (username ~ '^[a-z0-9._-]{3,30}$'),
  full_name             text not null,
  position              text,
  role                  public.app_role not null default 'viewer',
  all_warehouses        boolean not null default false,
  is_active             boolean not null default true,
  must_change_password  boolean not null default true,
  created_at            timestamptz not null default now()
);

create table public.user_warehouses (
  user_id       uuid not null references public.profiles (id) on delete cascade,
  warehouse_id  uuid not null references public.warehouses (id) on delete cascade,
  primary key (user_id, warehouse_id)
);

create table public.categories (
  id    serial primary key,
  name  text not null unique,
  sort  int not null default 100
);

create table public.units (
  code  text primary key,
  name  text not null
);

create table public.items (
  id                   uuid primary key default gen_random_uuid(),
  code                 text unique,                 -- empty while a request is pending
  description          text not null,
  category_id          int references public.categories (id),
  uom                  text not null references public.units (code),
  item_type            public.item_type not null default 'consumable',
  unit_cost            numeric(14,4) not null default 0,
  notes                text,
  status               public.item_status not null default 'active',
  requested_by         uuid references public.profiles (id),
  requested_warehouse  uuid references public.warehouses (id),
  request_note         text,
  reviewed_by          uuid references public.profiles (id),
  reviewed_at          timestamptz,
  review_note          text,
  linked_item          uuid references public.items (id),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint active_items_have_code check (status <> 'active' or code is not null)
);
create index items_status_idx on public.items (status);
create index items_desc_idx on public.items using gin (to_tsvector('simple', description));

-- per-warehouse settings: rack / location and minimum stock (reorder point)
create table public.item_warehouse (
  item_id       uuid not null references public.items (id) on delete cascade,
  warehouse_id  uuid not null references public.warehouses (id) on delete cascade,
  location      text,
  min_stock     numeric(14,3) not null default 0 check (min_stock >= 0),
  primary key (item_id, warehouse_id)
);

create table public.audit_log (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  user_id     uuid,
  username    text,
  table_name  text not null,
  record_id   text,
  action      text not null,
  old_data    jsonb,
  new_data    jsonb
);
create index audit_log_at_idx on public.audit_log (at desc);

-- ---------- helper functions (used by the security rules) -----------
create or replace function public.me_role() returns public.app_role
language sql stable security definer set search_path = '' as $$
  select role from public.profiles where id = auth.uid() and is_active
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.me_role() = 'admin', false)
$$;

create or replace function public.can_edit() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.me_role() in ('admin', 'staff', 'warehouseman'), false)
$$;

create or replace function public.has_all_warehouses() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select all_warehouses from public.profiles where id = auth.uid() and is_active), false)
$$;

create or replace function public.can_access_warehouse(w uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.has_all_warehouses()
      or exists (select 1 from public.user_warehouses uw
                 join public.profiles p on p.id = uw.user_id and p.is_active
                 where uw.user_id = auth.uid() and uw.warehouse_id = w)
$$;

-- ---------- audit trail ----------------------------------------------
create or replace function public.audit_trigger() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  rid text;
  uname text;
begin
  select username into uname from public.profiles where id = auth.uid();
  if tg_op = 'DELETE' then
    rid := coalesce(to_jsonb(old) ->> 'id', to_jsonb(old) ->> 'code', to_jsonb(old) ->> 'item_id');
    insert into public.audit_log (user_id, username, table_name, record_id, action, old_data)
    values (auth.uid(), uname, tg_table_name, rid, 'delete', to_jsonb(old));
    return old;
  end if;
  rid := coalesce(to_jsonb(new) ->> 'id', to_jsonb(new) ->> 'code', to_jsonb(new) ->> 'item_id');
  if tg_op = 'UPDATE' then
    if to_jsonb(new) = to_jsonb(old) then return new; end if;
    insert into public.audit_log (user_id, username, table_name, record_id, action, old_data, new_data)
    values (auth.uid(), uname, tg_table_name, rid, 'update', to_jsonb(old), to_jsonb(new));
  else
    insert into public.audit_log (user_id, username, table_name, record_id, action, new_data)
    values (auth.uid(), uname, tg_table_name, rid, 'insert', to_jsonb(new));
  end if;
  return new;
end $$;

create trigger audit_warehouses      after insert or update or delete on public.warehouses      for each row execute function public.audit_trigger();
create trigger audit_profiles        after insert or update or delete on public.profiles        for each row execute function public.audit_trigger();
create trigger audit_user_warehouses after insert or update or delete on public.user_warehouses for each row execute function public.audit_trigger();
create trigger audit_categories      after insert or update or delete on public.categories      for each row execute function public.audit_trigger();
create trigger audit_units           after insert or update or delete on public.units           for each row execute function public.audit_trigger();
create trigger audit_items           after insert or update or delete on public.items           for each row execute function public.audit_trigger();
create trigger audit_item_warehouse  after insert or update or delete on public.item_warehouse  for each row execute function public.audit_trigger();

create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;
create trigger items_touch before update on public.items for each row execute function public.touch_updated_at();

-- ---------- row-level security ---------------------------------------
alter table public.warehouses      enable row level security;
alter table public.profiles        enable row level security;
alter table public.user_warehouses enable row level security;
alter table public.categories      enable row level security;
alter table public.units           enable row level security;
alter table public.items           enable row level security;
alter table public.item_warehouse  enable row level security;
alter table public.audit_log       enable row level security;

-- warehouses: everyone signed in sees the list (needed for transfers); only admins change it
create policy wh_read  on public.warehouses for select to authenticated using (true);
create policy wh_write on public.warehouses for all    to authenticated using (public.is_admin()) with check (public.is_admin());

-- profiles: names are visible to signed-in users (for approvals, slips); only admins change them
create policy pr_read  on public.profiles for select to authenticated using (true);
create policy pr_write on public.profiles for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- warehouse assignments: own rows, or admins
create policy uw_read  on public.user_warehouses for select to authenticated using (user_id = auth.uid() or public.is_admin() or public.me_role() = 'auditor');
create policy uw_write on public.user_warehouses for all    to authenticated using (public.is_admin()) with check (public.is_admin());

-- lookup lists
create policy cat_read  on public.categories for select to authenticated using (true);
create policy cat_write on public.categories for all    to authenticated using (public.is_admin()) with check (public.is_admin());
create policy uom_read  on public.units      for select to authenticated using (true);
create policy uom_write on public.units      for all    to authenticated using (public.is_admin()) with check (public.is_admin());

-- items: the master list is shared by all warehouses
create policy it_read on public.items for select to authenticated using (true);
-- admins add items directly; others (staff, warehousemen) can only send a request (D9)
create policy it_insert on public.items for insert to authenticated with check (
  public.is_admin()
  or (public.can_edit() and status = 'pending' and code is null
      and requested_by = auth.uid()
      and requested_warehouse is not null and public.can_access_warehouse(requested_warehouse))
);
create policy it_update on public.items for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- per-warehouse item settings: admins, or editors working in that warehouse
create policy iw_read  on public.item_warehouse for select to authenticated using (true);
create policy iw_write on public.item_warehouse for all to authenticated
  using (public.is_admin() or (public.can_edit() and public.can_access_warehouse(warehouse_id)))
  with check (public.is_admin() or (public.can_edit() and public.can_access_warehouse(warehouse_id)));

-- audit log: admins and auditors read; rows are only written by the trigger
create policy al_read on public.audit_log for select to authenticated using (public.is_admin() or public.me_role() = 'auditor');

-- ---------- functions the app calls ----------------------------------
-- Enter a warehouse code after signing in. Refused unless the user is assigned to it (D1).
create or replace function public.select_warehouse(p_code text) returns public.warehouses
language plpgsql stable security definer set search_path = '' as $$
declare w public.warehouses;
begin
  if auth.uid() is null or public.me_role() is null then
    raise exception 'Your account is not active. Ask the IM Head.' using errcode = '42501';
  end if;
  select * into w from public.warehouses where code = upper(trim(p_code)) and is_active;
  if not found then
    raise exception 'There is no warehouse with code %.', upper(trim(p_code)) using errcode = 'P0002';
  end if;
  if not public.can_access_warehouse(w.id) then
    raise exception 'You are not assigned to warehouse %.', w.code using errcode = '42501';
  end if;
  return w;
end $$;

-- warehouses the signed-in user may open
create or replace function public.my_warehouses() returns setof public.warehouses
language sql stable security definer set search_path = '' as $$
  select w.* from public.warehouses w
  where w.is_active and public.me_role() is not null and public.can_access_warehouse(w.id)
  order by w.sort, w.code
$$;

-- after the first sign-in the user picks their own password
create or replace function public.password_changed() returns void
language sql security definer set search_path = '' as $$
  update public.profiles set must_change_password = false where id = auth.uid()
$$;

-- internal: create a sign-in account. Not callable from the app directly.
create or replace function public._create_user(
  p_username text, p_full_name text, p_position text, p_role public.app_role,
  p_all boolean, p_warehouses uuid[], p_password text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := gen_random_uuid();
  em  text := lower(trim(p_username)) || '@users.bigben-ims.local';
begin
  if length(coalesce(p_password, '')) < 8 then
    raise exception 'The password must have at least 8 characters.';
  end if;
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                          raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                          confirmation_token, recovery_token, email_change_token_new, email_change)
  values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', em,
          extensions.crypt(p_password, extensions.gen_salt('bf')), now(),
          '{"provider":"email","providers":["email"]}', jsonb_build_object('username', lower(trim(p_username))),
          now(), now(), '', '', '', '');
  insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), uid, uid::text,
          jsonb_build_object('sub', uid::text, 'email', em, 'email_verified', true),
          'email', now(), now(), now());
  insert into public.profiles (id, username, full_name, position, role, all_warehouses, must_change_password)
  values (uid, lower(trim(p_username)), trim(p_full_name), nullif(trim(p_position), ''), p_role, coalesce(p_all, false), true);
  insert into public.user_warehouses (user_id, warehouse_id)
  select uid, unnest(coalesce(p_warehouses, '{}'::uuid[]));
  return uid;
end $$;
revoke all on function public._create_user(text, text, text, public.app_role, boolean, uuid[], text) from public, anon, authenticated;

-- admins add users (temporary password; the user changes it on first sign-in)
create or replace function public.admin_create_user(
  p_username text, p_full_name text, p_position text, p_role public.app_role,
  p_all boolean, p_warehouses uuid[], p_password text
) returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Only admins can add users.' using errcode = '42501'; end if;
  if exists (select 1 from public.profiles where username = lower(trim(p_username))) then
    raise exception 'The username % is already taken.', lower(trim(p_username));
  end if;
  return public._create_user(p_username, p_full_name, p_position, p_role, p_all, p_warehouses, p_password);
end $$;

-- admins reset a password to a new temporary one
create or replace function public.admin_reset_password(p_user uuid, p_password text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Only admins can reset passwords.' using errcode = '42501'; end if;
  if length(coalesce(p_password, '')) < 8 then raise exception 'The password must have at least 8 characters.'; end if;
  update auth.users set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')), updated_at = now()
  where id = p_user;
  update public.profiles set must_change_password = true where id = p_user;
end $$;

-- admins deactivate / reactivate a user (also blocks sign-in)
create or replace function public.admin_set_active(p_user uuid, p_active boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Only admins can do this.' using errcode = '42501'; end if;
  if p_user = auth.uid() then raise exception 'You cannot deactivate your own account.'; end if;
  update public.profiles set is_active = p_active where id = p_user;
  update auth.users set banned_until = case when p_active then null else 'infinity'::timestamptz end where id = p_user;
end $$;

-- sign-in uses a username; this turns it into the internal e-mail address
create or replace function public.login_email(p_username text) returns text
language sql immutable set search_path = '' as $$
  select lower(trim(p_username)) || '@users.bigben-ims.local'
$$;

revoke all on function public.select_warehouse(text)               from public, anon;
revoke all on function public.my_warehouses()                      from public, anon;
revoke all on function public.password_changed()                   from public, anon;
revoke all on function public.admin_create_user(text, text, text, public.app_role, boolean, uuid[], text) from public, anon;
revoke all on function public.admin_reset_password(uuid, text)     from public, anon;
revoke all on function public.admin_set_active(uuid, boolean)      from public, anon;
grant execute on function public.select_warehouse(text)            to authenticated;
grant execute on function public.my_warehouses()                   to authenticated;
grant execute on function public.password_changed()                to authenticated;
grant execute on function public.admin_create_user(text, text, text, public.app_role, boolean, uuid[], text) to authenticated;
grant execute on function public.admin_reset_password(uuid, text)  to authenticated;
grant execute on function public.admin_set_active(uuid, boolean)   to authenticated;
