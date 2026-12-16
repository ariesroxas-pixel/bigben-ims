-- 015: Adjustments, physical count sheet, approvals and daily count (CW parity batch 3, D54)
-- As in the CW app: admins and auditors make adjustments (Physical count = new quantity, Add, Deduct). An admin's adjustment
-- applies at once; an auditor's waits for an admin. Stock added costs the unit cost entered (or the item's cost); stock taken
-- out is costed FIFO. One pending adjustment per item. A count waiting for approval is worked out again against current stock.
-- The daily count only records counts (stock doesn't change); admins / auditors create adjustments from its variances.

create or replace function public.can_adjust(w uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.me_role() in ('admin', 'auditor'), false) and public.can_access_warehouse(w)
$$;
grant execute on function public.can_adjust(uuid) to authenticated;

create table if not exists public.adjustments (
  id            uuid primary key default gen_random_uuid(),
  adj_no        text not null,
  warehouse_id  uuid not null references public.warehouses (id),
  item_id       uuid not null references public.items (id),
  adj_date      date not null,
  mode          text not null check (mode in ('count', 'add', 'deduct')),
  system_qty    numeric(14,3) not null,
  actual_qty    numeric(14,3),
  variance      numeric(14,3) not null,
  unit_cost     numeric(14,4) not null default 0,
  amount        numeric(16,2) not null default 0,
  reason        text not null,
  remarks       text,
  source        text not null default 'single' check (source in ('single', 'count_sheet', 'daily_count')),
  status        text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  requested_by  uuid references public.profiles (id) default auth.uid(),
  requested_at  timestamptz not null default now(),
  decided_by    uuid references public.profiles (id),
  decided_at    timestamptz,
  decision_note text,
  doc_id        uuid references public.documents (id),
  unique (warehouse_id, adj_no)
);
create unique index if not exists adjustments_one_pending on public.adjustments (warehouse_id, item_id) where status = 'pending';
create index if not exists adjustments_wh_idx on public.adjustments (warehouse_id, adj_date desc);
alter table public.adjustments enable row level security;
drop policy if exists adj_read on public.adjustments;
create policy adj_read on public.adjustments for select to authenticated using (public.can_access_warehouse(warehouse_id));
grant select on public.adjustments to authenticated;
drop trigger if exists audit_adjustments on public.adjustments;
create trigger audit_adjustments after insert or update or delete on public.adjustments for each row execute function public.audit_trigger();

create table if not exists public.daily_counts (
  id           uuid primary key default gen_random_uuid(),
  warehouse_id uuid not null references public.warehouses (id),
  count_date   date not null,
  category_id  int references public.categories (id),
  counted_by   uuid references public.profiles (id) default auth.uid(),
  created_at   timestamptz not null default now()
);
create table if not exists public.daily_count_lines (
  id          uuid primary key default gen_random_uuid(),
  count_id    uuid not null references public.daily_counts (id) on delete cascade,
  item_id     uuid not null references public.items (id),
  location    text,
  system_qty  numeric(14,3) not null,
  actual_qty  numeric(14,3) not null,
  variance    numeric(14,3) not null,
  remarks     text,
  adj_id      uuid references public.adjustments (id)
);
alter table public.daily_counts enable row level security;
alter table public.daily_count_lines enable row level security;
drop policy if exists dc_read on public.daily_counts;
create policy dc_read on public.daily_counts for select to authenticated using (public.can_access_warehouse(warehouse_id));
drop policy if exists dcl_read on public.daily_count_lines;
create policy dcl_read on public.daily_count_lines for select to authenticated
  using (exists (select 1 from public.daily_counts c where c.id = count_id and public.can_access_warehouse(c.warehouse_id)));
grant select on public.daily_counts, public.daily_count_lines to authenticated;

-- movements: an adjustment's "From / to" is its reason
create or replace view public.move_detail with (security_invoker = true) as
  select m.id, m.at, m.doc_date, m.item_id, m.warehouse_id, m.doc_id, m.doc_type, m.doc_no, m.qty, m.unit_cost, m.amount,
         case when m.doc_type = 'ADJ' then coalesce(d.purpose, 'Adjustment')
              when m.qty > 0 then coalesce(d.supplier, fw.code, case when m.doc_type = 'OB' then 'Opening balance' end)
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

create or replace function public._on_hand(p_item uuid, p_wh uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(qty_left), 0) from public.fifo_layers where item_id = p_item and warehouse_id = p_wh
$$;
revoke all on function public._on_hand(uuid, uuid) from public, anon, authenticated;

-- Post an adjustment to stock: a posted ADJ document, then stock in (new cost layer) or out (FIFO).
create or replace function public._apply_adjustment(p_id uuid, p_variance numeric) returns void
language plpgsql security definer set search_path = '' as $$
declare a public.adjustments; d uuid; cost numeric; amt numeric;
begin
  select * into a from public.adjustments where id = p_id for update;
  insert into public.documents (doc_type, doc_no, warehouse_id, doc_date, status, purpose, remarks, created_by, posted_by, posted_at, approved_by, approved_at)
  values ('ADJ', a.adj_no, a.warehouse_id, a.adj_date, 'posted', a.reason, a.remarks, a.requested_by, auth.uid(), now(), auth.uid(), now())
  returning id into d;
  if p_variance > 0 then
    cost := a.unit_cost;
    if cost <= 0 then select unit_cost into cost from public.items where id = a.item_id; end if;
    perform public._stock_in(a.item_id, a.warehouse_id, p_variance, coalesce(cost, 0), a.adj_date, d, 'ADJ', a.adj_no);
    amt := round(p_variance * coalesce(cost, 0), 2);
  else
    amt := -public._stock_out(a.item_id, a.warehouse_id, -p_variance, a.adj_date, d, 'ADJ', a.adj_no);
    cost := case when p_variance <> 0 then abs(amt / p_variance) else 0 end;
  end if;
  insert into public.document_lines (doc_id, item_id, qty, unit_cost, amount, remarks)
  values (d, a.item_id, abs(p_variance), coalesce(cost, 0), abs(amt), a.reason);
  update public.adjustments set variance = p_variance, unit_cost = coalesce(cost, 0), amount = amt, doc_id = d, status = 'approved',
    decided_by = auth.uid(), decided_at = now() where id = p_id;
end $$;
revoke all on function public._apply_adjustment(uuid, numeric) from public, anon, authenticated;

-- p: {warehouse_id, item_id, adj_date, mode: count|add|deduct, qty, unit_cost?, reason, remarks, source?}
create or replace function public.save_adjustment(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare wh uuid := (p ->> 'warehouse_id')::uuid; it uuid := (p ->> 'item_id')::uuid; md text := p ->> 'mode';
        q numeric := (p ->> 'qty')::numeric; sys numeric; v numeric; a public.adjustments; pend text; code text;
        dt date := coalesce(nullif(p ->> 'adj_date', '')::date, current_date);
begin
  if not public.can_adjust(wh) then raise exception 'Only admins and auditors can make adjustments.' using errcode = '42501'; end if;
  select i.code into code from public.items i join public.item_warehouse iw on iw.item_id = i.id and iw.warehouse_id = wh where i.id = it;
  if code is null then raise exception 'Pick an item from the item list of %.', public._wh_code(wh); end if;
  if dt > current_date then raise exception 'The date can''t be in the future.'; end if;
  if md not in ('count', 'add', 'deduct') then raise exception 'Choose the type of adjustment.'; end if;
  if q is null or q < 0 or (md <> 'count' and q = 0) then raise exception '% : enter a quantity%.', code, case when md = 'count' then ' of 0 or more' else ' greater than 0' end; end if;
  if coalesce(trim(p ->> 'reason'), '') = '' then raise exception 'Choose the reason.'; end if;
  select adj_no into pend from public.adjustments where warehouse_id = wh and item_id = it and status = 'pending';
  if pend is not null then raise exception '% already has adjustment % waiting for approval. Approve or reject it first.', code, pend; end if;
  sys := public._on_hand(it, wh);
  v := case md when 'count' then q - sys when 'add' then abs(q) else -abs(q) end;
  if v = 0 then raise exception '% : this adjustment changes nothing: the variance is 0.', code; end if;
  if sys + v < 0 then raise exception '% : only % on hand; you can''t deduct %.', code, sys, -v; end if;
  insert into public.adjustments (adj_no, warehouse_id, item_id, adj_date, mode, system_qty, actual_qty, variance, unit_cost, reason, remarks, source)
  values (public._next_doc_no(wh, 'ADJ'), wh, it, dt, md, sys, case when md = 'count' then q end, v,
          coalesce(nullif(p ->> 'unit_cost', '')::numeric, 0), trim(p ->> 'reason'), nullif(trim(p ->> 'remarks'), ''), coalesce(nullif(p ->> 'source', ''), 'single'))
  returning * into a;
  if public.is_admin() then
    perform public._apply_adjustment(a.id, v);
  else
    perform public._notify(array['admin']::public.app_role[], wh, 'Adjustment waiting for approval',
      a.adj_no || ' · ' || code || ' ' || case when v > 0 then '+' else '' end || v || ' · ' || a.reason, '#/adjustments/approval');
  end if;
  select * into a from public.adjustments where id = a.id;
  return jsonb_build_object('id', a.id, 'adj_no', a.adj_no, 'status', a.status, 'variance', a.variance);
end $$;

create or replace function public.decide_adjustment(p_id uuid, p_approve boolean, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare a public.adjustments; cur numeric; v numeric; code text;
begin
  if not public.is_admin() then raise exception 'Only an admin can approve or reject adjustments.' using errcode = '42501'; end if;
  select * into a from public.adjustments where id = p_id for update;
  if a.id is null then raise exception 'Adjustment not found.'; end if;
  if a.status <> 'pending' then raise exception 'Already %.', a.status; end if;
  select i.code into code from public.items i where i.id = a.item_id;
  if not p_approve then
    update public.adjustments set status = 'rejected', decided_by = auth.uid(), decided_at = now(), decision_note = nullif(trim(p_note), '') where id = p_id;
  else
    cur := public._on_hand(a.item_id, a.warehouse_id);
    v := case when a.mode = 'count' then a.actual_qty - cur else a.variance end;
    if v = 0 then raise exception 'Stock of % already equals the counted %. Reject this adjustment instead.', code, a.actual_qty; end if;
    if cur + v < 0 then raise exception '% : only % on hand now; this adjustment would make it negative. Reject it.', code, cur; end if;
    update public.adjustments set decision_note = nullif(trim(p_note), '') where id = p_id;
    perform public._apply_adjustment(p_id, v);
  end if;
  perform public._notify(array['admin', 'auditor']::public.app_role[], a.warehouse_id,
    'Adjustment ' || case when p_approve then 'approved' else 'rejected' end, a.adj_no || ' · ' || code, '#/adjustments/history');
end $$;

-- Physical count sheet: one adjustment (mode count) per row whose count differs from the system.
-- p: {warehouse_id, adj_date, rows:[{item_id, actual}]} -> {saved, errors:[...]}
create or replace function public.save_count_sheet(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare wh uuid := (p ->> 'warehouse_id')::uuid; r jsonb; n int := 0; errs jsonb := '[]'::jsonb;
begin
  if not public.can_adjust(wh) then raise exception 'Only admins and auditors can make adjustments.' using errcode = '42501'; end if;
  for r in select * from jsonb_array_elements(coalesce(p -> 'rows', '[]')) loop
    if (r ->> 'actual') is null or (r ->> 'actual')::numeric = public._on_hand((r ->> 'item_id')::uuid, wh) then continue; end if;
    begin
      perform public.save_adjustment(jsonb_build_object('warehouse_id', wh, 'item_id', r ->> 'item_id', 'adj_date', p ->> 'adj_date', 'mode', 'count',
        'qty', r ->> 'actual', 'reason', 'Physical count variance', 'remarks', 'Count sheet', 'source', 'count_sheet'));
      n := n + 1;
    exception when others then errs := errs || to_jsonb(sqlerrm);
    end;
  end loop;
  if n = 0 and jsonb_array_length(errs) = 0 then raise exception 'Enter at least one actual count that differs from the system quantity.'; end if;
  return jsonb_build_object('saved', n, 'errors', errs);
end $$;

-- Daily count: a record only. p: {warehouse_id, count_date, category_id, lines:[{item_id, actual, remarks}]}
create or replace function public.save_daily_count(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare wh uuid := (p ->> 'warehouse_id')::uuid; cid uuid; r jsonb; sys numeric; n int := 0;
begin
  if not (public.can_work(wh) or public.can_adjust(wh)) then raise exception 'You can''t save counts for this warehouse.' using errcode = '42501'; end if;
  if nullif(p ->> 'count_date', '')::date > current_date then raise exception 'The count date can''t be in the future.'; end if;
  insert into public.daily_counts (warehouse_id, count_date, category_id) values (wh, (p ->> 'count_date')::date, nullif(p ->> 'category_id', '')::int) returning id into cid;
  for r in select * from jsonb_array_elements(coalesce(p -> 'lines', '[]')) loop
    if nullif(r ->> 'actual', '') is null then continue; end if;
    sys := public._on_hand((r ->> 'item_id')::uuid, wh);
    insert into public.daily_count_lines (count_id, item_id, location, system_qty, actual_qty, variance, remarks)
    values (cid, (r ->> 'item_id')::uuid, (select location from public.item_warehouse where item_id = (r ->> 'item_id')::uuid and warehouse_id = wh),
            sys, (r ->> 'actual')::numeric, (r ->> 'actual')::numeric - sys, nullif(trim(r ->> 'remarks'), ''));
    n := n + 1;
  end loop;
  if n = 0 then raise exception 'Enter at least one actual count.'; end if;
  if exists (select 1 from public.daily_count_lines where count_id = cid and variance <> 0) then
    perform public._notify(array['admin', 'auditor']::public.app_role[], wh, 'Daily count with variances',
      public._wh_code(wh) || ' · ' || (p ->> 'count_date') || ' · ' || (select count(*) from public.daily_count_lines where count_id = cid and variance <> 0) || ' variance(s) to review', '#/dailycount/saved');
  end if;
  return cid;
end $$;

-- Create an Add / Deduct adjustment for a daily count line with a variance.
create or replace function public.adjust_daily_line(p_line uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare l public.daily_count_lines; c public.daily_counts; res jsonb;
begin
  select * into l from public.daily_count_lines where id = p_line for update;
  select * into c from public.daily_counts where id = l.count_id;
  if not public.can_adjust(c.warehouse_id) then raise exception 'Only admins and auditors can make adjustments.' using errcode = '42501'; end if;
  if l.adj_id is not null then raise exception 'This line already has an adjustment.'; end if;
  if l.variance = 0 then raise exception 'This line has no variance.'; end if;
  res := public.save_adjustment(jsonb_build_object('warehouse_id', c.warehouse_id, 'item_id', l.item_id, 'adj_date', c.count_date,
    'mode', case when l.variance > 0 then 'add' else 'deduct' end, 'qty', abs(l.variance), 'reason', 'Physical count variance', 'source', 'daily_count',
    'remarks', 'Daily count ' || c.count_date || ' by ' || coalesce((select full_name from public.profiles where id = c.counted_by), '') || coalesce(': ' || l.remarks, '')));
  update public.daily_count_lines set adj_id = (res ->> 'id')::uuid where id = p_line;
  return res;
end $$;

revoke all on function public.save_adjustment(jsonb), public.decide_adjustment(uuid, boolean, text), public.save_count_sheet(jsonb),
  public.save_daily_count(jsonb), public.adjust_daily_line(uuid) from public, anon;
grant execute on function public.save_adjustment(jsonb), public.decide_adjustment(uuid, boolean, text), public.save_count_sheet(jsonb),
  public.save_daily_count(jsonb), public.adjust_daily_line(uuid) to authenticated;
