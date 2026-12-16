-- 014: Reports (CW parity batch 2, D53): balance of every item of a warehouse at the start of a date,
-- used by the MUR and Stock status reports (beginning quantity and value).
create or replace function public.stock_as_of(p_wh uuid, p_date date)
returns table (item_id uuid, qty numeric, value numeric)
language sql stable security invoker set search_path = '' as $$
  select m.item_id, sum(m.qty), round(sum(m.amount), 2)
  from public.stock_moves m
  where m.warehouse_id = p_wh and m.doc_date < p_date
  group by m.item_id
$$;
revoke all on function public.stock_as_of(uuid, date) from public, anon;
grant execute on function public.stock_as_of(uuid, date) to authenticated;
