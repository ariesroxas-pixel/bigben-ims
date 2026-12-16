-- 018 (CW batch 5, D58): Archive old data, as in the CW app.
-- The admin archives records dated before a month (the last 3 months always stay live). Archived slips, RS, PO,
-- adjustments and daily counts leave the working lists and are looked up under Archive; nobody can add, edit or void
-- records dated before that month afterwards. A backup file of what was archived downloads when it finishes.
-- Unlike the CW app, stock movements stay in the database, so stock on hand, the stock card and every report
-- (MUR, stock status at a date) keep their full history.
-- Kept live even if older: slips still waiting for approval / release / receipt, pending adjustments, open RS,
-- PO with items still to deliver, Special PO deliveries with items still to release, opening balances.
-- Run after 017. Safe to run more than once.

alter table public.documents       add column if not exists archived_at timestamptz;
alter table public.requisitions    add column if not exists archived_at timestamptz;
alter table public.purchase_orders add column if not exists archived_at timestamptz;
alter table public.adjustments     add column if not exists archived_at timestamptz;
alter table public.daily_counts    add column if not exists archived_at timestamptz;
create index if not exists documents_archived_idx on public.documents (archived_at) where archived_at is not null;

create table if not exists public.archive_runs (
  id              bigserial primary key,
  archived_before date not null,
  at              timestamptz not null default now(),
  by_user         uuid references public.profiles (id) default auth.uid(),
  by_name         text,
  counts          jsonb not null default '{}'
);
alter table public.archive_runs enable row level security;
drop policy if exists archive_runs_read on public.archive_runs;
create policy archive_runs_read on public.archive_runs for select to authenticated using (true);
grant select on public.archive_runs to authenticated;

-- the archive date ("records before"), or null
create or replace function public.archived_before() returns date
language sql stable security definer set search_path = '' as $$
  select nullif(data ->> 'archivedBefore', '')::date from public.app_settings where id = 1;
$$;
grant execute on function public.archived_before() to authenticated;

create or replace function public._chk_open_date(p_date date) returns void
language plpgsql stable security definer set search_path = '' as $$
declare c date := public.archived_before();
begin
  if c is not null and p_date is not null and p_date < c then
    raise exception 'Records before % are archived. Pick a date from % onward, or look them up under Archive.',
      to_char(c, 'FMMon DD, YYYY'), to_char(c, 'FMMon DD, YYYY');
  end if;
end $$;
revoke all on function public._chk_open_date(date) from public, anon, authenticated;

-- one guard for every dated record: new records and changed dates can't fall in the archived period,
-- archived rows can't change, and a slip dated in the archived period can't be voided or corrected
create or replace function public._archive_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare nd date; od date; lbl text;
begin
  if coalesce(current_setting('bbims.archiving', true), '') = 'on' then return new; end if;
  nd := (to_jsonb(new) ->> tg_argv[0])::date;
  if tg_op = 'INSERT' then
    perform public._chk_open_date(nd);
    return new;
  end if;
  od := (to_jsonb(old) ->> tg_argv[0])::date;
  lbl := coalesce(to_jsonb(old) ->> 'doc_no', to_jsonb(old) ->> 'rs_no', to_jsonb(old) ->> 'po_no', to_jsonb(old) ->> 'adj_no', 'This record');
  if old.archived_at is not null then
    raise exception '% is archived and can''t be changed.', lbl;
  end if;
  if nd is distinct from od then perform public._chk_open_date(nd); end if;
  if tg_table_name = 'documents' and ((new.status = 'voided' and old.status <> 'voided') or new.edit_count <> old.edit_count) then
    perform public._chk_open_date(od);
  end if;
  return new;
end $$;

drop trigger if exists archive_guard on public.documents;
create trigger archive_guard before insert or update on public.documents for each row execute function public._archive_guard('doc_date');
drop trigger if exists archive_guard on public.requisitions;
create trigger archive_guard before insert or update on public.requisitions for each row execute function public._archive_guard('rs_date');
drop trigger if exists archive_guard on public.purchase_orders;
create trigger archive_guard before insert or update on public.purchase_orders for each row execute function public._archive_guard('po_date');
drop trigger if exists archive_guard on public.adjustments;
create trigger archive_guard before insert or update on public.adjustments for each row execute function public._archive_guard('adj_date');
drop trigger if exists archive_guard on public.daily_counts;
create trigger archive_guard before insert or update on public.daily_counts for each row execute function public._archive_guard('count_date');

-- no stock movement can be dated in the archived period
create or replace function public._archive_move_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public._chk_open_date(new.doc_date);
  return new;
end $$;
drop trigger if exists archive_guard on public.stock_moves;
create trigger archive_guard before insert on public.stock_moves for each row execute function public._archive_move_guard();

-- RS views read r.*: rebuild so they show archived_at
drop view if exists public.rs_summary;
create view public.rs_summary with (security_invoker = true) as
  select r.*, coalesce(t.lines, 0) as lines, coalesce(t.qty, 0) as qty, coalesce(t.served, 0) as served,
    case when r.is_cancelled then 'cancelled'
         when coalesce(t.served, 0) = 0 and coalesce(t.open_lines, 0) > 0 then 'pending'
         when coalesce(t.open_lines, 0) = 0 then 'served'
         else 'partial' end as status,
    coalesce(t.closed_lines, 0) as closed_lines
  from public.requisitions r
  left join (select rs_id, count(*) lines, sum(qty) qty, sum(least(qty_served, qty)) served,
                    count(*) filter (where qty_served < qty and not closed) open_lines,
                    count(*) filter (where closed) closed_lines
             from public.rs_lines group by rs_id) t on t.rs_id = r.id;
grant select on public.rs_summary to authenticated;

-- PO and Special PO views: show archived_at too
create or replace view public.po_summary with (security_invoker = true) as
  select p.id, p.po_no, p.kind, p.warehouse_id, p.project_id, p.rs_id, p.supplier, p.po_date, p.remarks, p.is_cancelled, p.created_by, p.created_at,
    p.business_unit, p.category, p.terms, coalesce(t.lines, 0::bigint) as lines, coalesce(t.amount, 0::numeric) as amount,
    case when p.is_cancelled then 'cancelled' when coalesce(t.received, 0::numeric) = 0::numeric then 'pending'
         when t.open_lines = 0 then 'served' else 'partial' end as status,
    p.archived_at
  from public.purchase_orders p
  left join (select po_id, count(*) as lines, round(sum(qty * unit_cost), 2) as amount, sum(qty_received) as received,
                    count(*) filter (where qty_received < qty) as open_lines
             from public.po_lines group by po_id) t on t.po_id = p.id;
grant select on public.po_summary to authenticated;
create or replace view public.special_lines with (security_invoker = true) as
  select l.id, l.doc_id, d.doc_no as rr_no, d.doc_date, d.warehouse_id, d.supplier, d.dr_no, d.si_no, d.plate_no,
         d.received_by, d.inspected_by, d.requestor, d.approver, d.remarks as doc_remarks, d.project_id, d.business_unit,
         d.category_id, o.po_no, o.id as po_id, r.rs_no, d.status as doc_status,
         l.item_id, l.qty_delivered, l.receive_status, l.qty as qty_accepted, coalesce(l.qty_delivered, l.qty) - l.qty as qty_rejected,
         l.unit_cost, l.amount, l.remarks, l.qty_released, l.qty - l.qty_released as balance,
         (select coalesce(sum(x.qty), 0) from public.document_lines x join public.documents xd on xd.id = x.doc_id
          where x.src_line_id = l.id and xd.status in ('for_approval', 'approved')) as pending,
         case when d.status in ('cancelled', 'voided') then 'Voided' when l.qty <= 0 then 'Rejected' when l.qty - l.qty_released <= 0 then 'Released'
              when l.qty_released > 0 then 'Partially released' else 'Pending release' end as status,
         d.archived_at
  from public.document_lines l
  join public.documents d on d.id = l.doc_id and d.doc_type = 'RR' and d.special
  left join public.purchase_orders o on o.id = d.po_id
  left join public.requisitions r on r.id = d.rs_id;
grant select on public.special_lines to authenticated;

-- ---------- archive (admin) ----------
-- Returns the backup: {archived_before, at, by, counts, data:{documents, requisitions, purchase_orders, adjustments, daily_counts, stock_moves}}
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
     and not (d.special and d.doc_type = 'RR' and d.status <> 'voided' and exists (select 1 from public.document_lines l where l.doc_id = d.id and l.qty - l.qty_released > 0));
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
revoke all on function public.archive_records(date) from public, anon;
grant execute on function public.archive_records(date) to authenticated;
