-- 026: keep the CW records in step with the warehouse list.
-- A new or renamed warehouse gets: its entry in meta/warehouses, its settings (issuing warehouse name),
-- and its numbering (from the new system's series if set, otherwise PS-/RR-/ADJ-/MDR-/TS-<SHORT CODE>-00001).
create or replace function public.fs_sync_warehouses()
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.fs_docs (path, col, id, data)
  select 'meta/warehouses', 'meta', 'warehouses', jsonb_build_object('list',
    coalesce((select jsonb_agg(jsonb_build_object('code', code, 'name', name, 'type', type) order by sort nulls last, code)
       from public.warehouses where is_active), '[]'::jsonb))
  on conflict (path) do update set data = excluded.data, version = public.fs_docs.version + 1, updated_at = now()
  where public.fs_docs.data is distinct from excluded.data;

  insert into public.fs_docs (path, col, id, data)
  select 'wh/' || code || '/settings/app', 'wh/' || code || '/settings', 'app', jsonb_build_object('issuingWarehouses', jsonb_build_array(name))
  from public.warehouses where is_active
  on conflict (path) do nothing;

  insert into public.fs_docs (path, col, id, data)
  select 'wh/' || code || '/meta/seed', 'wh/' || code || '/meta', 'seed',
         jsonb_build_object('status', 'done', 'by', jsonb_build_object('uid', 'setup', 'name', 'Setup'), 'at', public._fs_now(), 'source', 'IMS item master')
  from public.warehouses where is_active
  on conflict (path) do nothing;

  insert into public.fs_docs (path, col, id, data)
  select 'wh/' || w.code || '/counters/' || m.cw, 'wh/' || w.code || '/counters', m.cw,
         coalesce((select jsonb_build_object('prefix', s.prefix, 'pad', s.pad, 'next', s.next_no)
                     from public.document_series s where s.warehouse_id = w.id and s.doc_type::text = m.dt),
                  jsonb_build_object('prefix', case when m.cw = 'withdrawal' and coalesce(w.ws_prefix, '') <> '' then w.ws_prefix
                                                    else m.pre || '-' || upper(regexp_replace(w.code, '^[A-Za-z]{3}-', '')) || '-' end,
                                     'pad', 5, 'next', 1))
  from public.warehouses w
  cross join (values ('WS', 'withdrawal', 'PS'), ('RR', 'receiving', 'RR'), ('ADJ', 'adjustment', 'ADJ'), ('MDR', 'mdr', 'MDR'), ('TS', 'ts', 'TS')) m(dt, cw, pre)
  where w.is_active
  on conflict (path) do nothing;
end $$;
revoke all on function public.fs_sync_warehouses() from public, anon, authenticated;

create or replace function public._fs_wh_trigger()
returns trigger language plpgsql security definer set search_path = '' as $$
begin perform public.fs_sync_warehouses(); return null; end $$;
drop trigger if exists fs_wh_sync on public.warehouses;
create trigger fs_wh_sync after insert or update or delete on public.warehouses
for each statement execute function public._fs_wh_trigger();

-- IM Head adds a warehouse from the CW screens (Warehouse access > Add warehouse)
create or replace function public.fs_add_warehouse(p_code text, p_name text, p_type text)
returns void language plpgsql security definer set search_path = '' as $$
declare c text := trim(p_code); n text := trim(p_name);
begin
  if not public.fs_main_admin() then raise exception 'permission denied: only the IM Head can add warehouses' using errcode = '42501'; end if;
  if c !~ '^[A-Za-z0-9][A-Za-z0-9-]{1,23}$' then raise exception 'Use 2-24 letters, numbers or dashes for the code.' using errcode = '22023'; end if;
  if coalesce(n, '') = '' then raise exception 'Enter the warehouse name.' using errcode = '22023'; end if;
  if p_type not in ('central', 'plant', 'project_site') then raise exception 'Pick the warehouse type.' using errcode = '22023'; end if;
  if exists (select 1 from public.warehouses where lower(code) = lower(c)) then raise exception 'Code % is already used.', c using errcode = '23505'; end if;
  insert into public.warehouses (code, name, type, is_active, ws_prefix, sort)
  values (c, n, p_type::public.warehouse_type, true,
          case when p_type = 'central' then upper(regexp_replace(c, '^[A-Za-z]{3}-', '')) || '-'
               else 'PS-' || upper(regexp_replace(c, '^[A-Za-z]{3}-', '')) || '-' end,
          (select coalesce(max(sort), 0) + 1 from public.warehouses));
end $$;
revoke all on function public.fs_add_warehouse(text, text, text) from public, anon;
grant execute on function public.fs_add_warehouse(text, text, text) to authenticated;

-- withdrawal numbering that was set before this fix: use the warehouse's WS prefix while nothing was issued yet
update public.fs_docs d set data = jsonb_set(d.data, '{prefix}', to_jsonb(w.ws_prefix)), version = d.version + 1
from public.warehouses w
where d.path = 'wh/' || w.code || '/counters/withdrawal' and coalesce(w.ws_prefix, '') <> ''
  and d.data->>'prefix' <> w.ws_prefix and (d.data->>'next')::int = 1
  and not exists (select 1 from public.fs_docs x where x.col = 'wh/' || w.code || '/issuances')
  and not exists (select 1 from public.document_series s where s.warehouse_id = w.id and s.doc_type::text = 'WS');

select public.fs_sync_warehouses();
