-- 011 (Phase 2b): Issuing (WS / MDR / TS) with approval, site receiving with discrepancies,
-- local purchase, and not-yet-received alerts.
-- Flow (D19): prepare (for approval) -> IM Head / Project Engineer / Plant GM approves -> warehouseman releases
-- (stock goes out, FIFO) -> print. Sent to another warehouse = in transit until that warehouse receives it (D3, D14).
-- Run after 010. Safe to run once.

-- ---------- separate series for the Maintenance main warehouse ----------
update public.document_series s set prefix = v.prefix
from (values ('WS', 'CWM-'), ('MDR', 'MDR-CWM-'), ('TS', 'TS-CWM-')) v(t, prefix), public.warehouses w
where w.id = s.warehouse_id and w.code = 'BBC-CWMaint' and s.doc_type::text = v.t and s.next_no = 1;

-- ---------- document fields ----------
alter table public.documents
  add column if not exists issued_to       text,          -- department / person (when not sent to a warehouse)
  add column if not exists ref_type        text,          -- RS or JO
  add column if not exists ref_no          text,
  add column if not exists released_by     text,
  add column if not exists reject_reason   text,
  add column if not exists submitted_at    timestamptz,
  add column if not exists receive_date    date,          -- receiving warehouse
  add column if not exists received_at     timestamptz,
  add column if not exists received_user   uuid references public.profiles (id),
  add column if not exists receive_remarks text,
  add column if not exists alert1_at       timestamptz,   -- not-yet-received reminder sent (1 day)
  add column if not exists alert3_at       timestamptz,   -- overdue alert sent (3 days)
  add column if not exists purchased_by    text;          -- local purchase: Site Engineer
alter table public.document_lines
  add column if not exists receive_remarks text;

-- discrepancies found when a warehouse receives a WS / MDR / TS (D7)
create table if not exists public.discrepancies (
  id            uuid primary key default gen_random_uuid(),
  doc_id        uuid not null references public.documents (id),
  line_id       uuid not null references public.document_lines (id),
  item_id       uuid not null references public.items (id),
  qty_sent      numeric(14,3) not null,
  qty_received  numeric(14,3) not null,
  diff          numeric(14,3) not null,            -- sent - received: positive = short, negative = over
  note          text,                              -- from the receiving warehouse
  status        text not null default 'open' check (status in ('open', 'resolved')),
  resolution    text check (resolution in ('return_to_stock', 'write_off', 'deduct_from_stock', 'noted')),
  resolve_note  text,
  resolved_by   uuid references public.profiles (id),
  resolved_at   timestamptz,
  created_at    timestamptz not null default now()
);
create index if not exists discrepancies_doc_idx on public.discrepancies (doc_id);
alter table public.discrepancies enable row level security;
drop policy if exists disc_read on public.discrepancies;
create policy disc_read on public.discrepancies for select to authenticated using (true);
grant select on public.discrepancies to authenticated;
drop trigger if exists audit_discrepancies on public.discrepancies;
create trigger audit_discrepancies after insert or update or delete on public.discrepancies for each row execute function public.audit_trigger();

-- who can send / receive (helpers)
create or replace function public._wh_code(w uuid) returns text language sql stable security definer set search_path = '' as $$
  select code from public.warehouses where id = w $$;
revoke all on function public._wh_code(uuid) from public, anon, authenticated;
create or replace function public._name() returns text language sql stable security definer set search_path = '' as $$
  select coalesce(full_name, username) from public.profiles where id = auth.uid() $$;
revoke all on function public._name() from public, anon, authenticated;
-- notify the approvers of a warehouse (IM Head everywhere, approver role assigned there)
create or replace function public._notify_approvers(p_wh uuid, p_title text, p_body text, p_link text) returns void
language sql security definer set search_path = '' as $$
  select public._notify(array['admin', 'approver']::public.app_role[], p_wh, p_title, p_body, p_link) $$;
revoke all on function public._notify_approvers(uuid, text, text, text) from public, anon, authenticated;

-- ---------- prepare / edit an issue slip ----------
-- p: {id?, doc_type: WS|MDR|TS, warehouse_id, doc_date, to_warehouse_id?, issued_to?, project_id?, ref_type, ref_no,
--     plate_no, released_by, delivered_by, received_by, remarks, lines:[{item_id, qty, rs_line_id?, remarks}]}
create or replace function public.save_issue(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare did uuid := nullif(p ->> 'id', '')::uuid; wh uuid := (p ->> 'warehouse_id')::uuid; d public.documents;
        t public.doc_type := (p ->> 'doc_type')::public.doc_type; ln jsonb; i int := 0; rs public.requisitions; to_wh uuid := nullif(p ->> 'to_warehouse_id', '')::uuid;
        have numeric; rl public.rs_lines;
begin
  if t not in ('WS', 'MDR', 'TS') then raise exception 'Unknown slip type.'; end if;
  if not public.can_work(wh) then raise exception 'You can''t prepare slips for this warehouse.' using errcode = '42501'; end if;
  if to_wh = wh then raise exception 'A warehouse can''t send to itself.'; end if;
  if to_wh is null and coalesce(trim(p ->> 'issued_to'), '') = '' then raise exception 'Choose the receiving warehouse, or type the department / person it is issued to.'; end if;
  if jsonb_array_length(coalesce(p -> 'lines', '[]')) = 0 then raise exception 'Add at least one item.'; end if;
  if upper(coalesce(p ->> 'ref_type', 'RS')) = 'RS' and coalesce(trim(p ->> 'ref_no'), '') <> '' then
    select * into rs from public.requisitions where warehouse_id = wh and upper(rs_no) = upper(trim(p ->> 'ref_no')) and not is_cancelled;
    if not found then raise exception 'RS % is not encoded in %.', trim(p ->> 'ref_no'), public._wh_code(wh); end if;
  end if;
  if did is null then
    insert into public.documents (doc_type, doc_no, warehouse_id, to_warehouse_id, issued_to, project_id, rs_id, doc_date, status,
                                  ref_type, ref_no, plate_no, released_by, delivered_by, received_by, remarks, submitted_at)
    values (t, public._next_doc_no(wh, t::text), wh, to_wh, nullif(trim(p ->> 'issued_to'), ''),
            coalesce(nullif(p ->> 'project_id', '')::uuid, rs.project_id), rs.id,
            coalesce(nullif(p ->> 'doc_date', '')::date, current_date), 'for_approval',
            upper(coalesce(nullif(p ->> 'ref_type', ''), 'RS')), nullif(upper(trim(p ->> 'ref_no')), ''), nullif(upper(trim(p ->> 'plate_no')), ''),
            coalesce(nullif(trim(p ->> 'released_by'), ''), public._name()), nullif(trim(p ->> 'delivered_by'), ''),
            nullif(trim(p ->> 'received_by'), ''), nullif(trim(p ->> 'remarks'), ''), now())
    returning * into d;
  else
    select * into d from public.documents where id = did for update;
    if not found or d.warehouse_id <> wh or d.doc_type not in ('WS', 'MDR', 'TS') then raise exception 'Slip not found.'; end if;
    if d.status not in ('for_approval', 'rejected') then raise exception 'Only a slip waiting for approval (or rejected) can be edited.'; end if;
    update public.documents set to_warehouse_id = to_wh, issued_to = nullif(trim(p ->> 'issued_to'), ''),
      project_id = coalesce(nullif(p ->> 'project_id', '')::uuid, rs.project_id), rs_id = rs.id,
      doc_date = coalesce(nullif(p ->> 'doc_date', '')::date, doc_date), status = 'for_approval', reject_reason = null,
      ref_type = upper(coalesce(nullif(p ->> 'ref_type', ''), 'RS')), ref_no = nullif(upper(trim(p ->> 'ref_no')), ''),
      plate_no = nullif(upper(trim(p ->> 'plate_no')), ''), released_by = nullif(trim(p ->> 'released_by'), ''),
      delivered_by = nullif(trim(p ->> 'delivered_by'), ''), received_by = nullif(trim(p ->> 'received_by'), ''),
      remarks = nullif(trim(p ->> 'remarks'), ''), submitted_at = now(), approved_by = null, approved_at = null
    where id = did returning * into d;
    delete from public.document_lines where doc_id = d.id;
  end if;
  for ln in select * from jsonb_array_elements(p -> 'lines') loop
    i := i + 1;
    if coalesce((ln ->> 'qty')::numeric, 0) <= 0 then raise exception 'Line %: enter a quantity.', i; end if;
    select coalesce(sum(qty_left), 0) into have from public.fifo_layers where item_id = (ln ->> 'item_id')::uuid and warehouse_id = wh;
    if have < (ln ->> 'qty')::numeric then
      raise exception '% : only % on hand in %.', (select code from public.items where id = (ln ->> 'item_id')::uuid), have, public._wh_code(wh);
    end if;
    if nullif(ln ->> 'rs_line_id', '') is not null then
      select * into rl from public.rs_lines where id = (ln ->> 'rs_line_id')::uuid;
      if rs.id is null or rl.rs_id <> rs.id then raise exception 'Line %: not an item of RS %.', i, rs.rs_no; end if;
      if (ln ->> 'qty')::numeric > rl.qty - rl.qty_served then
        raise exception '% : only % left to serve on RS %.', (select code from public.items where id = rl.item_id), rl.qty - rl.qty_served, rs.rs_no;
      end if;
    end if;
    insert into public.document_lines (doc_id, item_id, qty, rs_line_id, remarks, sort)
    values (d.id, (ln ->> 'item_id')::uuid, (ln ->> 'qty')::numeric, nullif(ln ->> 'rs_line_id', '')::uuid, nullif(trim(ln ->> 'remarks'), ''), i);
  end loop;
  perform public._notify_approvers(wh, d.doc_type || ' ' || d.doc_no || ' needs approval',
    public._wh_code(wh) || ' → ' || coalesce(public._wh_code(to_wh), d.issued_to) || ', ' || i || ' item(s). Prepared by ' || public._name() || '.',
    '#/issue/' || d.id);
  return d.id;
end $$;

-- approve or reject (IM Head anywhere; Project Engineer / Plant GM in their warehouse)
create or replace function public.decide_issue(p_id uuid, p_approve boolean, p_reason text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.documents;
begin
  select * into d from public.documents where id = p_id for update;
  if not found or d.doc_type not in ('WS', 'MDR', 'TS') then raise exception 'Slip not found.'; end if;
  if not public.can_approve(d.warehouse_id) then raise exception 'Only the IM Head, or the Project Engineer / Plant GM of %, can approve.', public._wh_code(d.warehouse_id) using errcode = '42501'; end if;
  if d.status <> 'for_approval' then raise exception 'This slip is not waiting for approval.'; end if;
  if p_approve then
    update public.documents set status = 'approved', approved_by = auth.uid(), approved_at = now() where id = p_id;
    perform public._notify(array['admin', 'staff', 'warehouseman']::public.app_role[], d.warehouse_id, d.doc_type || ' ' || d.doc_no || ' approved',
      'Approved by ' || public._name() || '. Ready to release.', '#/issue/' || d.id);
  else
    if coalesce(trim(p_reason), '') = '' then raise exception 'Give the reason for rejecting.'; end if;
    update public.documents set status = 'rejected', reject_reason = trim(p_reason), approved_by = auth.uid(), approved_at = now() where id = p_id;
    perform public._notify(array['admin', 'staff', 'warehouseman']::public.app_role[], d.warehouse_id, d.doc_type || ' ' || d.doc_no || ' rejected',
      'Rejected by ' || public._name() || ': ' || trim(p_reason), '#/issue/' || d.id);
  end if;
end $$;

-- release: stock goes out (FIFO) from the issuing warehouse; RS lines are served
create or replace function public.release_issue(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.documents; l public.document_lines; amt numeric;
begin
  select * into d from public.documents where id = p_id for update;
  if not found or d.doc_type not in ('WS', 'MDR', 'TS') then raise exception 'Slip not found.'; end if;
  if not public.can_work(d.warehouse_id) then raise exception 'Only the warehouse staff of % can release.', public._wh_code(d.warehouse_id) using errcode = '42501'; end if;
  if d.status <> 'approved' then raise exception 'Only an approved slip can be released.'; end if;
  for l in select * from public.document_lines where doc_id = d.id order by sort for update loop
    amt := public._stock_out(l.item_id, d.warehouse_id, l.qty, d.doc_date, d.id, d.doc_type, d.doc_no);
    update public.document_lines set amount = amt, unit_cost = case when l.qty > 0 then round(amt / l.qty, 4) else 0 end where id = l.id;
    if l.rs_line_id is not null then
      update public.rs_lines set qty_served = qty_served + l.qty where id = l.rs_line_id;
    end if;
  end loop;
  update public.documents set status = case when d.to_warehouse_id is null then 'posted' else 'in_transit' end::public.doc_status,
    posted_by = auth.uid(), posted_at = now() where id = d.id;
  if d.to_warehouse_id is not null then
    perform public._notify(array['admin', 'staff', 'warehouseman']::public.app_role[], d.to_warehouse_id,
      d.doc_type || ' ' || d.doc_no || ' is on the way to ' || public._wh_code(d.to_warehouse_id),
      'Released by ' || public._wh_code(d.warehouse_id) || '. When it arrives, receive it under Receive from Central with the ' || d.doc_type || '#.',
      '#/sitercv/new/' || d.id);
  end if;
end $$;

-- cancel a slip that was not released yet
create or replace function public.cancel_issue(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.documents;
begin
  select * into d from public.documents where id = p_id for update;
  if not found or d.doc_type not in ('WS', 'MDR', 'TS') then raise exception 'Slip not found.'; end if;
  if not public.can_work(d.warehouse_id) then raise exception 'You can''t cancel slips of this warehouse.' using errcode = '42501'; end if;
  if d.status not in ('for_approval', 'approved', 'rejected') then raise exception 'A released slip can''t be cancelled.'; end if;
  update public.documents set status = 'cancelled' where id = p_id;
end $$;

-- ---------- receiving warehouse: receive by WS# / MDR# / TS# ----------
-- p: {doc_id, receive_date, received_by, remarks, lines:[{line_id, qty_received, remarks}]}
create or replace function public.receive_transfer(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.documents; l public.document_lines; ln jsonb; q numeric; dt date; n_disc int := 0; to_cats int[]; cat int;
begin
  select * into d from public.documents where id = (p ->> 'doc_id')::uuid for update;
  if not found or d.doc_type not in ('WS', 'MDR', 'TS') or d.to_warehouse_id is null then raise exception 'Slip not found.'; end if;
  if not public.can_work(d.to_warehouse_id) then raise exception 'Only the staff of % can receive this.', public._wh_code(d.to_warehouse_id) using errcode = '42501'; end if;
  if d.status <> 'in_transit' then raise exception '% % was already received.', d.doc_type, d.doc_no; end if;
  dt := coalesce(nullif(p ->> 'receive_date', '')::date, current_date);
  if dt < d.doc_date then raise exception 'The date received can''t be before the slip date (%).', d.doc_date; end if;
  for l in select * from public.document_lines where doc_id = d.id order by sort for update loop
    ln := null;
    select x into ln from jsonb_array_elements(coalesce(p -> 'lines', '[]')) x where x ->> 'line_id' = l.id::text;
    q := coalesce(nullif(ln ->> 'qty_received', '')::numeric, 0);
    if q < 0 then raise exception 'Quantity received can''t be negative.'; end if;
    update public.document_lines set qty_received = q, receive_remarks = nullif(trim(ln ->> 'remarks'), '') where id = l.id;
    if q > 0 then
      -- what Central sends goes on the receiving warehouse's item list
      insert into public.item_warehouse (item_id, warehouse_id) values (l.item_id, d.to_warehouse_id) on conflict do nothing;
      perform public._stock_in(l.item_id, d.to_warehouse_id, q, l.unit_cost, dt, d.id, d.doc_type, d.doc_no);
    end if;
    if q <> l.qty then
      insert into public.discrepancies (doc_id, line_id, item_id, qty_sent, qty_received, diff, note)
      values (d.id, l.id, l.item_id, l.qty, q, l.qty - q, nullif(trim(ln ->> 'remarks'), ''));
      n_disc := n_disc + 1;
    end if;
  end loop;
  update public.documents set status = 'received', receive_date = dt, received_at = now(), received_user = auth.uid(),
    received_by = coalesce(nullif(trim(p ->> 'received_by'), ''), received_by), receive_remarks = nullif(trim(p ->> 'remarks'), '')
  where id = d.id;
  perform public._notify(array['admin', 'staff', 'warehouseman']::public.app_role[], d.warehouse_id,
    d.doc_type || ' ' || d.doc_no || ' received by ' || public._wh_code(d.to_warehouse_id)
      || case when n_disc > 0 then ' with ' || n_disc || ' discrepanc' || case when n_disc = 1 then 'y' else 'ies' end else '' end,
    case when n_disc > 0 then 'Check and resolve under Receiving discrepancies.' else 'All quantities matched.' end,
    case when n_disc > 0 then '#/discrepancies' else '#/issue/' || d.id end);
end $$;

-- resolve a discrepancy (Central staff and officers, D7)
create or replace function public.resolve_discrepancy(p_id uuid, p_resolution text, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare x public.discrepancies; d public.documents; l public.document_lines;
begin
  select * into x from public.discrepancies where id = p_id for update;
  if not found then raise exception 'Discrepancy not found.'; end if;
  select * into d from public.documents where id = x.doc_id;
  select * into l from public.document_lines where id = x.line_id;
  if not (public.is_admin() or (public.me_role() = 'staff' and public.can_access_warehouse(d.warehouse_id))) then
    raise exception 'Only Central Warehouse staff and officers can resolve discrepancies.' using errcode = '42501';
  end if;
  if x.status <> 'open' then raise exception 'Already resolved.'; end if;
  if coalesce(trim(p_note), '') = '' then raise exception 'Write a note on how it was resolved.'; end if;
  if p_resolution = 'return_to_stock' then
    if x.diff <= 0 then raise exception 'Return to stock is for short deliveries only.'; end if;
    perform public._stock_in(x.item_id, d.warehouse_id, x.diff, l.unit_cost, current_date, d.id, 'ADJ', d.doc_no || ' short');
  elsif p_resolution = 'deduct_from_stock' then
    if x.diff >= 0 then raise exception 'Deduct from stock is for over deliveries only.'; end if;
    perform public._stock_out(x.item_id, d.warehouse_id, -x.diff, current_date, d.id, 'ADJ', d.doc_no || ' over');
  elsif p_resolution not in ('write_off', 'noted') then
    raise exception 'Unknown resolution.';
  end if;
  update public.discrepancies set status = 'resolved', resolution = p_resolution, resolve_note = trim(p_note),
    resolved_by = auth.uid(), resolved_at = now() where id = p_id;
end $$;

-- ---------- local purchase (D4, D8, D22) ----------
-- p: {warehouse_id, doc_date, supplier, si_no (OR/SI#), purchased_by, project_id, remarks, lines:[{item_id, qty, unit_cost, remarks}]}
create or replace function public.save_lp(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare wh uuid := (p ->> 'warehouse_id')::uuid; d public.documents; ln jsonb; i int := 0; q numeric; c numeric; tot numeric := 0;
begin
  if not public.can_work(wh) then raise exception 'You can''t record local purchases for this warehouse.' using errcode = '42501'; end if;
  if coalesce(trim(p ->> 'supplier'), '') = '' then raise exception 'Enter the supplier.'; end if;
  if coalesce(trim(p ->> 'si_no'), '') = '' then raise exception 'Enter the OR / SI number.'; end if;
  if coalesce(trim(p ->> 'purchased_by'), '') = '' then raise exception 'Enter who purchased it (Site Engineer).'; end if;
  if jsonb_array_length(coalesce(p -> 'lines', '[]')) = 0 then raise exception 'Add at least one item.'; end if;
  insert into public.documents (doc_type, doc_no, warehouse_id, project_id, doc_date, status, supplier, si_no, purchased_by, remarks, posted_by, posted_at)
  values ('LP', public._next_doc_no(wh, 'LP'), wh, nullif(p ->> 'project_id', '')::uuid, coalesce(nullif(p ->> 'doc_date', '')::date, current_date),
          'posted', trim(p ->> 'supplier'), upper(trim(p ->> 'si_no')), trim(p ->> 'purchased_by'), nullif(trim(p ->> 'remarks'), ''), auth.uid(), now())
  returning * into d;
  for ln in select * from jsonb_array_elements(p -> 'lines') loop
    i := i + 1; q := (ln ->> 'qty')::numeric; c := coalesce(nullif(ln ->> 'unit_cost', '')::numeric, 0);
    if coalesce(q, 0) <= 0 then raise exception 'Line %: enter a quantity.', i; end if;
    if c < 0 then raise exception 'Line %: unit cost can''t be negative.', i; end if;
    -- a purchased master-list item goes on this warehouse's item list
    insert into public.item_warehouse (item_id, warehouse_id) values ((ln ->> 'item_id')::uuid, wh) on conflict do nothing;
    insert into public.document_lines (doc_id, item_id, qty, unit_cost, amount, remarks, sort)
    values (d.id, (ln ->> 'item_id')::uuid, q, c, round(q * c, 2), nullif(trim(ln ->> 'remarks'), ''), i);
    perform public._stock_in((ln ->> 'item_id')::uuid, wh, q, c, d.doc_date, d.id, 'LP', d.doc_no);
    tot := tot + round(q * c, 2);
  end loop;
  perform public._notify(array['admin']::public.app_role[], wh, 'Local purchase at ' || public._wh_code(wh) || ': ' || d.doc_no,
    'PHP ' || to_char(tot, 'FM999,999,999,990.00') || ' from ' || d.supplier || ' (OR/SI ' || d.si_no || '), purchased by ' || d.purchased_by
    || coalesce(', for ' || (select name from public.projects where id = d.project_id), '') || '.', '#/lp/' || d.id);
  return d.id;
end $$;

-- ---------- not-yet-received alerts (D21, D39): 1 day reminder, 3 days overdue ----------
create or replace function public.transit_alerts() returns int
language plpgsql security definer set search_path = '' as $$
declare d record; n int := 0; days int; t0 timestamptz := now();  -- notifications made in this run have created_at = now()
begin
  for d in select * from public.documents where status = 'in_transit' and posted_at is not null loop
    days := (current_date - (d.posted_at at time zone 'Asia/Manila')::date);
    if days >= 3 and d.alert3_at is null then
      -- receiving warehouse, officers and the sender
      perform public._notify(array['admin', 'staff', 'warehouseman']::public.app_role[], d.to_warehouse_id,
        'OVERDUE: ' || d.doc_type || ' ' || d.doc_no || ' not yet received', 'Released by ' || public._wh_code(d.warehouse_id) || ' ' || days
        || ' days ago and still not received by ' || public._wh_code(d.to_warehouse_id) || '.', '#/sitercv/new/' || d.id);
      perform public._notify(array['warehouseman', 'staff']::public.app_role[], d.warehouse_id,
        'OVERDUE: ' || d.doc_type || ' ' || d.doc_no || ' not yet received', public._wh_code(d.to_warehouse_id) || ' has not received it after ' || days || ' days.', '#/issue/' || d.id);
      update public.documents set alert3_at = now(), alert1_at = coalesce(alert1_at, now()) where id = d.id;
      n := n + 1;
    elsif days >= 1 and d.alert1_at is null then
      perform public._notify(array['warehouseman', 'staff']::public.app_role[], d.to_warehouse_id,
        'Reminder: ' || d.doc_type || ' ' || d.doc_no || ' not yet received', 'Released by ' || public._wh_code(d.warehouse_id)
        || ' ' || days || ' day(s) ago. Receive it when it arrives.', '#/sitercv/new/' || d.id);
      update public.documents set alert1_at = now() where id = d.id;
      n := n + 1;
    end if;
  end loop;
  -- someone who is both an officer of the receiving side and staff of the sender gets one copy
  delete from public.notifications x where x.created_at >= t0 and exists (
    select 1 from public.notifications y where y.user_id = x.user_id and y.title = x.title and y.created_at >= t0 and y.ctid < x.ctid);
  return n;
end $$;
revoke all on function public.transit_alerts() from public, anon;
grant execute on function public.transit_alerts() to authenticated;   -- the app also runs it when someone opens it

-- the issuing / receiving notifications use _notify, which skips the person acting; that is fine for alerts
-- run the alert check every day at 8:00 AM Manila (00:00 UTC) when pg_cron is available
do $$
begin
  create extension if not exists pg_cron;
  perform cron.unschedule(jobid) from cron.job where jobname = 'bbims-transit-alerts';
  perform cron.schedule('bbims-transit-alerts', '0 0 * * *', 'select public.transit_alerts()');
exception when others then
  raise notice 'pg_cron not available (%). Alerts run when users open the app.', sqlerrm;
end $$;

revoke all on function public.save_issue(jsonb), public.decide_issue(uuid, boolean, text), public.release_issue(uuid),
  public.cancel_issue(uuid), public.receive_transfer(jsonb), public.resolve_discrepancy(uuid, text, text), public.save_lp(jsonb) from public, anon;
grant execute on function public.save_issue(jsonb), public.decide_issue(uuid, boolean, text), public.release_issue(uuid),
  public.cancel_issue(uuid), public.receive_transfer(jsonb), public.resolve_discrepancy(uuid, text, text), public.save_lp(jsonb) to authenticated;
