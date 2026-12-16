-- 013: Central Warehouse parity, batch 1 (D51)
-- Company and report details (as in the CW app's Settings), reorder point / reorder qty per warehouse,
-- stock status (In stock / Need to purchase / Out of stock) and a movement view for item tracing.

-- ---------- company and report details --------------------------------------------
create table if not exists public.app_settings (
  id          int primary key default 1 check (id = 1),
  data        jsonb not null default '{}'::jsonb,
  updated_by  uuid references public.profiles (id),
  updated_at  timestamptz not null default now()
);
alter table public.app_settings enable row level security;
drop policy if exists app_settings_read on public.app_settings;
create policy app_settings_read on public.app_settings for select to authenticated using (true);
grant select on public.app_settings to authenticated;
drop trigger if exists audit_app_settings on public.app_settings;
create trigger audit_app_settings after update on public.app_settings for each row execute function public.audit_trigger();

insert into public.app_settings (id, data) values (1, jsonb_build_object(
  'company', 'Big Ben Construction',
  'address', '#5 Dampol 1st Pulilan Bulacan',
  'formCode', 'F-IM-1.2b  Rev. 0 01/29/2024',
  'wsFormCode', 'F-IM-2.1a', 'wsFormRev', 'Rev. 1 11/04/2024',
  'rrFormCode', 'F-IM-1.1', 'rrFormRev', 'Rev. 0 01/29/2024',
  'mdrFormCode', 'F-IM-2.8', 'mdrFormRev', 'Rev.0 08/03/2026',
  'tsFormCode', 'F-IM-2.2', 'tsFormRev', 'Rev. 0 01/29/2024',
  'preparedBy', 'Kenneth Dela Cruz', 'preparedTitle', 'Warehouseman',
  'checkedBy', 'Rosemarie Peralta', 'checkedTitle', 'In-Charge',
  'notedBy', 'Aries Roxas', 'notedTitle', 'IM Head',
  'siteLocation', 'Pulilan, Bulacan',
  'receivers', '[]'::jsonb,
  'inspectors', jsonb_build_array('Kenneth Dela Cruz', 'Luisa Sta. Maria', 'John Louie Bernardo'),
  'destinations', '[]'::jsonb,
  'businessUnits', jsonb_build_array('BUILDERS', 'CONSTRUCTION')
)) on conflict (id) do nothing;

create or replace function public.save_settings(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Only admins can change the company and report details.' using errcode = '42501'; end if;
  if coalesce(trim(p ->> 'company'), '') = '' then raise exception 'Enter the company name.'; end if;
  update public.app_settings set data = data || p, updated_by = auth.uid(), updated_at = now() where id = 1;
end $$;
revoke all on function public.save_settings(jsonb) from public, anon;
grant execute on function public.save_settings(jsonb) to authenticated;

-- ---------- reorder point / reorder qty --------------------------------------------
alter table public.item_warehouse
  add column if not exists reorder_point numeric(14,3) not null default 0 check (reorder_point >= 0),
  add column if not exists reorder_qty   numeric(14,3) not null default 0 check (reorder_qty >= 0);

-- Stock status per item on a warehouse's list (CW rule):
--   reorder point (ROP) = reorder_point if > 0, else minimum stock
--   Out of stock: qty <= 0 · Need to purchase: ROP > 0 and qty <= ROP · else In stock
--   Suggested order = reorder_qty if > 0, else enough to reach 2 x ROP
create or replace view public.item_stock with (security_invoker = true) as
  select iw.item_id, iw.warehouse_id, iw.location, iw.min_stock, iw.reorder_point, iw.reorder_qty,
         coalesce(f.qty, 0) as qty, coalesce(f.value, 0) as value, f.next_cost, coalesce(f.layers, 0) as layers,
         r.rop,
         case when coalesce(f.qty, 0) <= 0 then 'out' when r.rop > 0 and f.qty <= r.rop then 'buy' else 'ok' end as stock_status,
         case when r.rop > 0 and coalesce(f.qty, 0) <= r.rop
              then case when iw.reorder_qty > 0 then iw.reorder_qty else greatest(0, ceil(2 * r.rop - coalesce(f.qty, 0))) end
              else 0 end as suggested
  from public.item_warehouse iw
  cross join lateral (select case when iw.reorder_point > 0 then iw.reorder_point else iw.min_stock end as rop) r
  left join lateral (
    select sum(l.qty_left) qty, round(sum(l.qty_left * l.unit_cost), 2) value, count(*) layers,
           (array_agg(l.unit_cost order by l.layer_date, l.id))[1] next_cost
    from public.fifo_layers l where l.item_id = iw.item_id and l.warehouse_id = iw.warehouse_id and l.qty_left > 0) f on true;
grant select on public.item_stock to authenticated;

-- ---------- movements with their document (item tracing, dashboard) ----------------
create or replace view public.move_detail with (security_invoker = true) as
  select m.id, m.at, m.doc_date, m.item_id, m.warehouse_id, m.doc_id, m.doc_type, m.doc_no, m.qty, m.unit_cost, m.amount,
         case when m.qty > 0 then coalesce(d.supplier, fw.code, case when m.doc_type = 'OB' then 'Opening balance' end)
              else coalesce(tw.code, d.issued_to) end as party,
         d.remarks, d.ref_type, d.ref_no, d.project_id, d.received_by, d.status as doc_status,
         coalesce(pp.full_name, pc.full_name) as by_name
  from public.stock_moves m
  left join public.documents d on d.id = m.doc_id
  left join public.warehouses tw on tw.id = d.to_warehouse_id and m.qty < 0
  left join public.warehouses fw on fw.id = d.warehouse_id and m.qty > 0 and d.warehouse_id <> m.warehouse_id
  left join public.profiles pp on pp.id = d.posted_by
  left join public.profiles pc on pc.id = d.created_by;
grant select on public.move_detail to authenticated;
