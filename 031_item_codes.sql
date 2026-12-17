-- 031: item codes for every item (Inventory = warehouse stock, M series; Non-inventory = Special PO, N series),
-- given by the server so two people never get the same code; MDR / TS to another warehouse found by its project / BU field.
-- Run after 030. Safe to run again.

create extension if not exists pg_trgm with schema extensions;

create table if not exists public.code_series (
  prefix    text primary key,
  category  text not null,
  type      text not null check (type in ('inventory', 'non-inventory')),
  last_no   integer not null default 10000,
  sort      integer not null default 0,
  unique (type, category)
);
create table if not exists public.item_codes (
  code        text primary key,
  type        text not null check (type in ('inventory', 'non-inventory')),
  category    text not null,
  description text not null,
  uom         text not null default '',
  norm        text not null,
  reviewed    boolean not null default false,
  created_by  text,
  created_wh  text,
  created_at  timestamptz not null default now(),
  updated_by  text,
  updated_at  timestamptz
);
create index if not exists item_codes_norm on public.item_codes (type, norm);
create index if not exists item_codes_trgm on public.item_codes using gin (norm extensions.gin_trgm_ops);
alter table public.code_series enable row level security;
alter table public.item_codes enable row level security;
drop policy if exists code_series_read on public.code_series;
create policy code_series_read on public.code_series for select to authenticated using (true);
drop policy if exists item_codes_read on public.item_codes;
create policy item_codes_read on public.item_codes for select to authenticated using (true);
revoke insert, update, delete on public.code_series, public.item_codes from anon, authenticated;

insert into public.code_series (prefix, category, type, sort) values
  ('NPL', 'Plumbing', 'non-inventory', 1), ('NEL', 'Electrical', 'non-inventory', 2), ('NPA', 'Painting', 'non-inventory', 3),
  ('NCO', 'Construction', 'non-inventory', 4), ('NPE', 'PPE and Safety', 'non-inventory', 5),
  ('NFL', 'Fuel/Oils and Lubricant', 'non-inventory', 6), ('NBS', 'Bar/Pipe and Steel', 'non-inventory', 7),
  ('NSP', 'Spare Parts', 'non-inventory', 8), ('NCH', 'Chemicals', 'non-inventory', 9), ('NPP', 'Plant Parts', 'non-inventory', 10),
  ('NTL', 'Tools', 'non-inventory', 11), ('NOT', 'Others', 'non-inventory', 12)
on conflict (prefix) do nothing;

-- same item typed differently gives the same key: case, spaces, punctuation, 2" / 2 in / 2inch / 2in
create or replace function public.ic_norm(p text)
returns text language plpgsql immutable set search_path = '' as $$
declare s text := lower(coalesce(p, ''));
begin
  s := replace(replace(replace(replace(s, '”', '"'), '“', '"'), '''''', '"'), '″', '"');
  s := regexp_replace(s, '\s*"', 'in ', 'g');
  s := regexp_replace(s, '(inches|inch)\M', 'in', 'g');
  s := regexp_replace(s, '[^a-z0-9/.]+', ' ', 'g');
  s := regexp_replace(s, '\.(\s|$)', '\1', 'g');
  s := regexp_replace(s, '(^|\s)\.', '\1', 'g');
  s := regexp_replace(s, '(\d)\s+(in|mm|cm|m|ft|kg|g|l|ml|hp|amp|amps|a|v|w|kw|pcs|pc)\M', '\1\2', 'g');
  return btrim(regexp_replace(s, '\s+', ' ', 'g'));
end $$;

create or replace function public._ic_row(i public.item_codes)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('code', i.code, 'type', i.type, 'category', i.category, 'description', i.description, 'uom', i.uom,
                            'reviewed', i.reviewed, 'createdBy', i.created_by, 'createdWh', i.created_wh, 'createdAt', i.created_at)
$$;

create or replace function public._ic_can_add()
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and coalesce((public.fs_me()->>'active')::boolean, true)
     and coalesce(public.fs_me()->>'role', '') in ('admin', 'warehouseman')
$$;

-- exact match and look-alikes while typing
create or replace function public.fs_ic_find(p_type text, p_q text, p_limit integer default 8)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare n text := public.ic_norm(p_q); ex jsonb;
begin
  if auth.uid() is null then raise exception 'permission denied' using errcode = '42501'; end if;
  if length(n) < 2 then return jsonb_build_object('exact', null, 'similar', '[]'::jsonb); end if;
  select public._ic_row(i) into ex from public.item_codes i
  where i.type = p_type and (i.norm = n or i.code = upper(btrim(p_q))) limit 1;
  return jsonb_build_object('exact', ex, 'similar', coalesce((
    select jsonb_agg(r order by s desc) from (
      select public._ic_row(i) r, greatest(extensions.similarity(i.norm, n), case when i.norm like '%' || n || '%' then 0.6 else 0 end) s
      from public.item_codes i
      where i.type = p_type and i.norm <> n and (extensions.similarity(i.norm, n) > 0.3 or i.norm like '%' || n || '%' or i.code like upper(btrim(p_q)) || '%')
      order by s desc limit greatest(1, least(p_limit, 20))) z), '[]'::jsonb));
end $$;

create or replace function public.fs_ic_series(p_type text default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('prefix', s.prefix, 'category', s.category, 'type', s.type, 'lastNo', s.last_no,
           'next', s.prefix || lpad((s.last_no + 1)::text, 5, '0')) order by s.type, s.sort, s.category), '[]'::jsonb)
  from public.code_series s where auth.uid() is not null and (p_type is null or s.type = p_type)
$$;

-- add an item: the same description gives back the code it already has; otherwise the next code of the category
create or replace function public.fs_ic_add(p_type text, p_category text, p_description text, p_uom text default '', p_wh text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare n text := public.ic_norm(p_description); ex public.item_codes%rowtype; s public.code_series%rowtype; c text;
begin
  if not public._ic_can_add() then raise exception 'permission denied: your access can''t add items' using errcode = '42501'; end if;
  if length(n) < 2 then raise exception 'Enter the item description.' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtext('ic:' || p_type || ':' || n));
  select * into ex from public.item_codes where type = p_type and norm = n limit 1;
  if ex.code is not null then return public._ic_row(ex) || jsonb_build_object('existing', true); end if;
  update public.code_series set last_no = last_no + 1 where type = p_type and category = p_category returning * into s;
  if s.prefix is null then raise exception 'Pick the category.' using errcode = '22023'; end if;
  c := s.prefix || lpad(s.last_no::text, 5, '0');
  while exists (select 1 from public.item_codes where code = c) loop
    update public.code_series set last_no = last_no + 1 where prefix = s.prefix returning * into s;
    c := s.prefix || lpad(s.last_no::text, 5, '0');
  end loop;
  insert into public.item_codes (code, type, category, description, uom, norm, created_by, created_wh)
  values (c, p_type, s.category, btrim(regexp_replace(p_description, '\s+', ' ', 'g')), btrim(coalesce(p_uom, '')), n,
          coalesce(public.fs_me()->>'name', ''), p_wh)
  returning * into ex;
  return public._ic_row(ex) || jsonb_build_object('existing', false);
end $$;

-- the unit of an item made before its unit was typed
create or replace function public.fs_ic_set_uom(p_code text, p_uom text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public._ic_can_add() then raise exception 'permission denied' using errcode = '42501'; end if;
  update public.item_codes set uom = btrim(p_uom) where code = p_code and uom = '' and btrim(coalesce(p_uom, '')) <> '';
end $$;

-- the IM Head reviews new items: fix the description / unit, mark reviewed
create or replace function public.fs_ic_review(p_code text, p_description text, p_uom text, p_reviewed boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare ex public.item_codes%rowtype; n text := public.ic_norm(p_description);
begin
  if not public.fs_main_admin() then raise exception 'permission denied: only the IM Head reviews item codes' using errcode = '42501'; end if;
  select * into ex from public.item_codes where code = p_code for update;
  if ex.code is null then raise exception 'Item % not found.', p_code using errcode = 'P0002'; end if;
  if exists (select 1 from public.item_codes where type = ex.type and norm = n and code <> p_code) then
    raise exception 'Another item already has this description: %', (select code from public.item_codes where type = ex.type and norm = n and code <> p_code limit 1) using errcode = '23505';
  end if;
  update public.item_codes set description = btrim(regexp_replace(p_description, '\s+', ' ', 'g')), uom = btrim(coalesce(p_uom, '')), norm = n,
         reviewed = coalesce(p_reviewed, reviewed), updated_by = coalesce(public.fs_me()->>'name', ''), updated_at = now()
  where code = p_code returning * into ex;
  return public._ic_row(ex);
end $$;

create or replace function public.fs_ic_list(p_type text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(public._ic_row(i) order by i.code), '[]'::jsonb) from public.item_codes i
  where auth.uid() is not null and i.type = p_type
$$;

create or replace function public.fs_ic_get(p_codes text[])
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(i.code, public._ic_row(i)), '{}'::jsonb) from public.item_codes i
  where auth.uid() is not null and i.code = any(p_codes)
$$;

-- where a slip goes: the receiving warehouse, or (MDR / TS of Special PO) the project / business unit picked, or issued to
create or replace function public.fs_slip_dest(p jsonb)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce(public.fs_dest_code(p->>'receivingWarehouse'), public.fs_dest_code(p->>'businessUnit'), public.fs_dest_code(p->>'issuedTo'))
$$;

create or replace function public.fs_incoming(p_code text, p_from date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.fs_has_wh(p_code) then raise exception 'permission denied' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('path', d.path, 'src', public.fs_wh_of(d.path),
             'kind', case when d.col like '%/issuances' then 'WS' else coalesce(d.data->>'docType', 'MDR') end,
             'data', d.data,
             'srcName', (select w.name from public.warehouses w where w.code = public.fs_wh_of(d.path)),
             'cats', case when d.col like '%/poReleases' then (select jsonb_object_agg(p.id, p.data->>'category') from public.fs_docs p
                       where p.col = 'wh/' || public.fs_wh_of(d.path) || '/poDeliveries'
                         and p.id in (select l->>'deliveryId' from jsonb_array_elements(coalesce(d.data->'lines', '[]'::jsonb)) l)) end,
             'items', (select jsonb_object_agg(i.id, jsonb_build_object('category', i.data->>'category', 'uom', i.data->>'uom', 'description', i.data->>'description'))
                       from public.fs_docs i
                       where i.col = 'wh/' || public.fs_wh_of(d.path) || '/items'
                         and i.id in (select l->>'code' from jsonb_array_elements(coalesce(d.data->'lines', '[]'::jsonb)) l))
           ) order by d.data->>'date' desc, d.path)
    from public.fs_docs d
    where (d.col like 'wh/%/issuances' or d.col like 'wh/%/poReleases')
      and public.fs_wh_of(d.path) <> p_code
      and public.fs_slip_dest(d.data) = p_code
      and (p_from is null or d.data->>'date' >= p_from::text)
  ), '[]'::jsonb);
end $$;

create or replace function public.fs_outgoing(p_code text, p_from date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.fs_has_wh(p_code) then raise exception 'permission denied' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('path', d.path,
             'kind', case when d.col like '%/issuances' then 'WS' else coalesce(d.data->>'docType', 'MDR') end,
             'dest', public.fs_slip_dest(d.data),
             'data', d.data) order by d.data->>'date' desc, d.path)
    from public.fs_docs d
    where d.path like 'wh/' || p_code || '/%' and (d.col = 'wh/' || p_code || '/issuances' or d.col = 'wh/' || p_code || '/poReleases')
      and public.fs_slip_dest(d.data) is not null
      and public.fs_slip_dest(d.data) <> p_code
      and (p_from is null or d.data->>'date' >= p_from::text)
  ), '[]'::jsonb);
end $$;

create or replace function public.fs_mark_received(p_code text, p_path text, p_info jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare cur public.fs_docs%rowtype; diff boolean; rec jsonb;
begin
  if not public.fs_has_wh(p_code) or coalesce(public.fs_me()->>'role', '') in ('viewer', 'auditor') then
    raise exception 'permission denied: you can''t receive for %', p_code using errcode = '42501';
  end if;
  select * into cur from public.fs_docs where path = p_path for update;
  if cur.path is null or not (cur.col like 'wh/%/issuances' or cur.col like 'wh/%/poReleases') then
    raise exception 'Slip not found.' using errcode = 'P0002';
  end if;
  if public.fs_slip_dest(cur.data) is distinct from p_code then
    raise exception 'This slip is not addressed to %.', p_code using errcode = '22023';
  end if;
  if coalesce((cur.data->>'voided')::boolean, false) then raise exception 'This slip was voided.' using errcode = '22023'; end if;
  if cur.data ? 'received' then
    raise exception 'Already received on % (%).', cur.data->'received'->>'rrNo', cur.data->'received'->>'date' using errcode = '23505';
  end if;
  diff := exists (select 1 from jsonb_array_elements(coalesce(p_info->'lines', '[]'::jsonb)) l
                  where coalesce((l->>'received')::numeric, 0) <> coalesce((l->>'sent')::numeric, 0));
  rec := jsonb_build_object('warehouse', p_code, 'rrNo', p_info->>'rrNo', 'rrId', p_info->>'rrId', 'date', p_info->>'date',
                            'by', coalesce(p_info->>'by', public.fs_me()->>'name'), 'at', public._fs_now(),
                            'lines', coalesce(p_info->'lines', '[]'::jsonb), 'discrepancy', diff);
  update public.fs_docs set data = data || jsonb_build_object('received', rec), version = version + 1, updated_at = now(), updated_by = auth.uid()
  where path = p_path;
  return rec;
end $$;

do $$
declare f text;
begin
  foreach f in array array['fs_ic_find(text, text, integer)', 'fs_ic_series(text)', 'fs_ic_add(text, text, text, text, text)',
                           'fs_ic_review(text, text, text, boolean)', 'fs_ic_set_uom(text, text)', 'fs_ic_list(text)', 'fs_ic_get(text[])', 'fs_slip_dest(jsonb)',
                           'fs_incoming(text, date)', 'fs_outgoing(text, date)', 'fs_mark_received(text, text, jsonb)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
