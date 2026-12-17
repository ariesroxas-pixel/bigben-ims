-- 025: one-time move of the item master and numbering into the CW records (per warehouse).
-- Items start at zero stock, as they were in the new system (no beginning balance loaded yet);
-- the documents already encoded are re-entered through the CW screens afterwards.
with src as (
  select w.code wh, i.code, i.description, i.uom, coalesce(c.name, '') category, coalesce(iw.location, '') location,
         coalesce(iw.min_stock, 0) min_stock, coalesce(i.unit_cost, 0) unit_cost, coalesce(i.notes, '') notes
  from public.item_warehouse iw
  join public.items i on i.id = iw.item_id
  join public.warehouses w on w.id = iw.warehouse_id
  left join public.categories c on c.id = i.category_id
  where i.status = 'active'
)
insert into public.fs_docs (path, col, id, data)
select 'wh/' || wh || '/items/' || code, 'wh/' || wh || '/items', code,
  jsonb_build_object('code', code, 'description', description, 'uom', uom, 'category', category, 'location', location,
    'minStock', min_stock, 'unitCost', unit_cost, 'notes', notes, 'qty', 0, 'layers', '[]'::jsonb, 'mseq', 0,
    'createdAt', public._fs_now(), 'updatedAt', public._fs_now(), 'updatedBy', 'Aries Roxas')
from src
on conflict (path) do nothing;

-- the workbook import is not needed any more (it would bring the old single-warehouse list)
insert into public.fs_docs (path, col, id, data)
select 'wh/' || code || '/meta/seed', 'wh/' || code || '/meta', 'seed',
       jsonb_build_object('status', 'done', 'by', jsonb_build_object('uid', 'setup', 'name', 'Setup'), 'at', public._fs_now(), 'source', 'IMS item master')
from public.warehouses where is_active
on conflict (path) do nothing;

-- numbering: each warehouse keeps the prefixes set up in the new system
insert into public.fs_docs (path, col, id, data)
select 'wh/' || w.code || '/counters/' || m.cw, 'wh/' || w.code || '/counters', m.cw,
       jsonb_build_object('prefix', s.prefix, 'pad', s.pad, 'next', s.next_no)
from public.document_series s
join public.warehouses w on w.id = s.warehouse_id
join (values ('WS', 'withdrawal'), ('RR', 'receiving'), ('ADJ', 'adjustment'), ('MDR', 'mdr'), ('TS', 'ts')) m(dt, cw) on m.dt = s.doc_type::text
on conflict (path) do nothing;
