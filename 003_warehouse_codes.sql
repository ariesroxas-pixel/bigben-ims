-- 003_warehouse_codes.sql: official warehouse codes (process-flow review v0.4)
-- * Codes may contain letters, numbers and dashes, e.g. BBC-CWCons. Typing is not case-sensitive.
-- * Two main warehouses: BBC-CWCons (Construction) and BBC-CWMaint (Maintenance).
-- * Admins can open every warehouse.
-- Run once, after 001 and 002.

alter table public.warehouses drop constraint if exists warehouses_code_check;
alter table public.warehouses add constraint warehouses_code_check
  check (code ~ '^[A-Za-z0-9][A-Za-z0-9-]{1,19}$');
create unique index if not exists warehouses_code_ci_idx on public.warehouses (upper(code));

-- rename the placeholder codes (keeps ids, so assignments and rack settings stay)
update public.warehouses set code='BBC-CWCons', name='BBC Central Warehouse – Construction', ws_prefix='CW-', sort=1  where code='CW';
update public.warehouses set code='BBB-RMCWHSE', name='Batching Plant (RMC) – Warehouse', ws_prefix='PS-RMCWHSE-', sort=11 where code='BP';
update public.warehouses set code='BBB-RMPWHSE', name='Raw Material Plant (RMP) – Warehouse', ws_prefix='PS-RMPWHSE-', sort=13 where code='RMP';
update public.warehouses set code='BBB-RMAWHSE', name='Asphalt Plant (RMA) – Warehouse', ws_prefix='PS-RMAWHSE-', sort=15 where code='AP';
update public.warehouses set code='BBB-CPSOPN', name='Concrete Product Solution – Operations', ws_prefix='PS-CPSOPN-', sort=16 where code='CPS';
update public.warehouses set code='BBC-RM', name='Robinsons Malolos Park Mall', ws_prefix='PS-RM-', sort=20 where code='RMPM';
update public.warehouses set code='BBC-DTB', name='Daiichi Tanauan Batangas', ws_prefix='PS-DTB-', sort=21 where code='DTN';
update public.warehouses set code='BBC-HV', name='Herco Valenzuela', ws_prefix='PS-HV-', sort=22 where code='HCV';
update public.warehouses set code='BBC-CLMB3B', name='Calamba 3B', ws_prefix='PS-CLMB3B-', sort=23 where code='C3B';
-- not in the official list (yet); nothing is stored for them
delete from public.warehouses where code in ('MBT', 'URC');

insert into public.warehouses (code, name, type, ws_prefix, address, sort) values
  ('BBC-CWMaint', 'BBC Central Warehouse – Maintenance', 'central', 'CW-', 'Dampol 1st, Pulilan, Bulacan', 2),
  ('BBB-RMCOPN', 'Batching Plant (RMC) – Operations', 'plant', 'PS-RMCOPN-', null, 10),
  ('BBB-RMPOPN', 'Raw Material Plant (RMP) – Operations', 'plant', 'PS-RMPOPN-', null, 12),
  ('BBB-RMAOPN', 'Asphalt Plant (RMA) – Operations', 'plant', 'PS-RMAOPN-', null, 14)
on conflict (code) do nothing;

-- Maintenance items are kept at the Maintenance main warehouse
update public.item_warehouse iw
   set warehouse_id = (select id from public.warehouses where code = 'BBC-CWMaint')
  from public.items i, public.categories c
 where iw.item_id = i.id and i.category_id = c.id and c.name = 'Maintenance'
   and iw.warehouse_id = (select id from public.warehouses where code = 'BBC-CWCons');

-- admins work in every warehouse
create or replace function public.has_all_warehouses() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select all_warehouses or role = 'admin' from public.profiles where id = auth.uid() and is_active), false)
$$;

-- warehouse codes are matched without regard to letter case
create or replace function public.select_warehouse(p_code text) returns public.warehouses
language plpgsql stable security definer set search_path = '' as $$
declare w public.warehouses;
begin
  if auth.uid() is null or public.me_role() is null then
    raise exception 'Your account is not active. Ask the IM Head.' using errcode = '42501';
  end if;
  select * into w from public.warehouses where upper(code) = upper(trim(p_code)) and is_active;
  if not found then
    raise exception 'There is no warehouse with code %.', upper(trim(p_code)) using errcode = 'P0002';
  end if;
  if not public.can_access_warehouse(w.id) then
    raise exception 'You are not assigned to warehouse %.', w.code using errcode = '42501';
  end if;
  return w;
end $$;
