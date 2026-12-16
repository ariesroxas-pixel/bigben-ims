-- 020: Archive keeps a Return (RET) or Damaged tag (DMG) live while some of its damaged items are not disposed yet (D60).
create or replace function public.archive_records(p_before date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare cur date := public.archived_before(); latest date := (date_trunc('month', current_date) - interval '3 months')::date;
        n int; msg text; docs uuid[]; rss uuid[]; pos uuid[]; adjs uuid[]; dcs uuid[]; out jsonb; counts jsonb;
begin
  if not public.is_admin() then raise exception 'Only an admin can archive records.' using errcode = '42501'; end if;
  if p_before is null or extract(day from p_before) <> 1 then raise exception 'Pick the month: records before its first day are archived.'; end if;
  if p_before > latest then raise exception 'The last 3 months stay live. Pick % or earlier.', to_char(latest, 'FMMonth YYYY'); end if;
  if cur is not null and p_before <= cur then raise exception 'Records before % are already archived. Pick a later month.', to_char(cur, 'FMMon DD, YYYY'); end if;

  -- what has to be finished first
  select count(*), string_agg(distinct doc_type || ' ' || doc_no, ', ') into n, msg from (
    select doc_type::text, doc_no from public.documents where doc_date < p_before and status in ('draft', 'for_approval', 'approved', 'in_transit', 'partially_received') limit 20) x;
  if n > 0 then raise exception 'Finish these slips dated before % first (approve, release, receive or cancel): %.', to_char(p_before, 'FMMon DD, YYYY'), msg; end if;
  select count(*) into n from public.adjustments where adj_date < p_before and status = 'pending';
  if n > 0 then raise exception 'Approve or reject the % pending adjustment% dated before % first.', n, case when n = 1 then '' else 's' end, to_char(p_before, 'FMMon DD, YYYY'); end if;
  select count(*) into n from public.discrepancies x join public.documents d on d.id = x.doc_id where d.doc_date < p_before and x.status = 'open';
  if n > 0 then raise exception 'Resolve the % open receiving discrepanc% of slips dated before % first.', n, case when n = 1 then 'y' else 'ies' end, to_char(p_before, 'FMMon DD, YYYY'); end if;

  perform set_config('bbims.archiving', 'on', true);
  update public.app_settings set data = jsonb_set(data, '{archivedBefore}', to_jsonb(p_before::text)), updated_at = now() where id = 1;

  select coalesce(array_agg(d.id), '{}') into docs from public.documents d
   where d.doc_date < p_before and d.archived_at is null and d.doc_type <> 'OB'
     and d.status not in ('draft', 'for_approval', 'approved', 'in_transit', 'partially_received')
     and not (d.special and d.doc_type = 'RR' and d.status <> 'voided' and exists (select 1 from public.document_lines l where l.doc_id = d.id and l.qty - l.qty_released > 0))
     and not exists (select 1 from public.damaged_items x where x.doc_id = d.id and x.qty_left > 0);
  select coalesce(array_agg(r.id), '{}') into rss from public.requisitions r
   where r.rs_date < p_before and r.archived_at is null
     and (r.is_cancelled or not exists (select 1 from public.rs_lines l where l.rs_id = r.id and l.qty_served < l.qty and not l.closed));
  select coalesce(array_agg(o.id), '{}') into pos from public.purchase_orders o
   where o.po_date < p_before and o.archived_at is null
     and (o.is_cancelled or not exists (select 1 from public.po_lines l where l.po_id = o.id and l.qty_received < l.qty));
  select coalesce(array_agg(id), '{}') into adjs from public.adjustments where adj_date < p_before and archived_at is null and status <> 'pending';
  select coalesce(array_agg(id), '{}') into dcs from public.daily_counts where count_date < p_before and archived_at is null;

  update public.documents set archived_at = now() where id = any (docs);
  update public.requisitions set archived_at = now() where id = any (rss);
  update public.purchase_orders set archived_at = now() where id = any (pos);
  update public.adjustments set archived_at = now() where id = any (adjs);
  update public.daily_counts set archived_at = now() where id = any (dcs);

  counts := jsonb_build_object('documents', cardinality(docs), 'requisitions', cardinality(rss), 'purchase_orders', cardinality(pos),
    'adjustments', cardinality(adjs), 'daily_counts', cardinality(dcs));
  insert into public.archive_runs (archived_before, by_name, counts) values (p_before, public._name(), counts);

  out := jsonb_build_object('archived_before', p_before, 'at', now(), 'by', public._name(),
    'company', (select data ->> 'company' from public.app_settings where id = 1), 'counts', counts, 'data', jsonb_build_object(
    'documents', coalesce((select jsonb_agg(to_jsonb(d) || jsonb_build_object('warehouse', public._wh_code(d.warehouse_id),
        'lines', (select jsonb_agg(to_jsonb(l) || jsonb_build_object('code', i.code, 'description', i.description, 'uom', i.uom) order by l.sort)
                  from public.document_lines l join public.items i on i.id = l.item_id where l.doc_id = d.id)) order by d.doc_date)
      from public.documents d where d.id = any (docs)), '[]'),
    'requisitions', coalesce((select jsonb_agg(to_jsonb(r) || jsonb_build_object('warehouse', public._wh_code(r.warehouse_id),
        'lines', (select jsonb_agg(to_jsonb(l) || jsonb_build_object('code', i.code, 'description', i.description) order by l.sort)
                  from public.rs_lines l join public.items i on i.id = l.item_id where l.rs_id = r.id)) order by r.rs_date)
      from public.requisitions r where r.id = any (rss)), '[]'),
    'purchase_orders', coalesce((select jsonb_agg(to_jsonb(o) || jsonb_build_object('warehouse', public._wh_code(o.warehouse_id),
        'lines', (select jsonb_agg(to_jsonb(l) || jsonb_build_object('code', i.code, 'description', i.description) order by l.sort)
                  from public.po_lines l join public.items i on i.id = l.item_id where l.po_id = o.id)) order by o.po_date)
      from public.purchase_orders o where o.id = any (pos)), '[]'),
    'adjustments', coalesce((select jsonb_agg(to_jsonb(a) || jsonb_build_object('warehouse', public._wh_code(a.warehouse_id), 'code', i.code) order by a.adj_date)
      from public.adjustments a join public.items i on i.id = a.item_id where a.id = any (adjs)), '[]'),
    'daily_counts', coalesce((select jsonb_agg(to_jsonb(c) || jsonb_build_object('warehouse', public._wh_code(c.warehouse_id)) order by c.count_date)
      from public.daily_counts c where c.id = any (dcs)), '[]'),
    'stock_moves', coalesce((select jsonb_agg(jsonb_build_object('date', m.doc_date, 'warehouse', public._wh_code(m.warehouse_id), 'type', m.doc_type, 'no', m.doc_no,
        'code', i.code, 'qty', m.qty, 'unit_cost', m.unit_cost, 'amount', m.amount) order by m.doc_date, m.id)
      from public.stock_moves m join public.items i on i.id = m.item_id where m.doc_date < p_before and m.doc_date >= coalesce(cur, '1900-01-01')), '[]')));
  return out;
end $$;
