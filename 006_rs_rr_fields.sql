-- 006_rs_rr_fields.sql: RS and Receive-delivery fields as in the current Central Warehouse app (16 Dec 2026).
-- RS: WS / work order ref, delivery location, date needed, priority, picked up by, encoded by,
--     and per line the WS#, qty served and date issued for items issued before the RS was encoded.
-- Receiving: requestor, approver, inspected by, plate no.; per line qty delivered, status
--     (Accepted / Partially Accepted / Rejected) and qty accepted. Only the accepted qty goes into stock,
--     and the unit price becomes the item's latest cost.
-- Run after 005.

alter table public.requisitions
  add column ws_ref            text,
  add column delivery_location text,
  add column date_needed       date,
  add column priority          text not null default 'Medium' check (priority in ('Low', 'Medium', 'High', 'Urgent')),
  add column picked_up_by      text,
  add column encoded_by        text;

alter table public.rs_lines
  add column prior_ws_no text,
  add column prior_qty   numeric(14,3) not null default 0 check (prior_qty >= 0),
  add column prior_date  date;

alter table public.documents
  add column requestor    text,
  add column approver     text,
  add column inspected_by text,
  add column plate_no     text;

alter table public.document_lines
  add column qty_delivered  numeric(14,3),
  add column receive_status text check (receive_status in ('Accepted', 'Partially Accepted', 'Rejected'));
-- a rejected line is kept on the RR with 0 accepted
alter table public.document_lines drop constraint document_lines_qty_check;
alter table public.document_lines add constraint document_lines_qty_check check (qty >= 0);

-- views list the new columns
drop view public.rs_summary;
create view public.rs_summary with (security_invoker = true) as
  select r.*, coalesce(t.lines, 0) as lines, coalesce(t.qty, 0) as qty, coalesce(t.served, 0) as served,
    case when r.is_cancelled then 'cancelled'
         when coalesce(t.served, 0) = 0 then 'pending'
         when t.open_lines = 0 then 'served'
         else 'partial' end as status
  from public.requisitions r
  left join (select rs_id, count(*) lines, sum(qty) qty, sum(least(qty_served, qty)) served,
                    count(*) filter (where qty_served < qty) open_lines
             from public.rs_lines group by rs_id) t on t.rs_id = r.id;
grant select on public.rs_summary to authenticated;

-- ---------- Requisition Slip ----------------------------------------------------
-- p: {id?, warehouse_id, rs_no, rs_date, ws_ref, delivery_location, project_id, date_needed, priority,
--     requested_by, picked_up_by, encoded_by, purpose, remarks,
--     lines:[{item_id, qty, remarks, prior_ws_no, prior_qty, prior_date}]}
create or replace function public.save_rs(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare rid uuid := nullif(p ->> 'id', '')::uuid; wh uuid := (p ->> 'warehouse_id')::uuid; r public.requisitions;
        ln jsonb; i int := 0; pq numeric;
begin
  if not public.can_work(wh) then raise exception 'You can''t encode RS for this warehouse.' using errcode = '42501'; end if;
  if coalesce(trim(p ->> 'rs_no'), '') = '' then raise exception 'Enter the RS number.'; end if;
  if coalesce(trim(p ->> 'delivery_location'), '') = '' then raise exception 'Enter the delivery location.'; end if;
  if nullif(p ->> 'date_needed', '') is null then raise exception 'Enter the date needed.'; end if;
  if coalesce(trim(p ->> 'encoded_by'), '') = '' then raise exception 'Enter who encoded the RS.'; end if;
  if jsonb_array_length(coalesce(p -> 'lines', '[]')) = 0 then raise exception 'Add at least one item.'; end if;
  if rid is null then
    insert into public.requisitions (rs_no, warehouse_id, project_id, rs_date, requested_by, purpose, remarks,
                                     ws_ref, delivery_location, date_needed, priority, picked_up_by, encoded_by)
    values (upper(trim(p ->> 'rs_no')), wh, nullif(p ->> 'project_id', '')::uuid, coalesce(nullif(p ->> 'rs_date', '')::date, current_date),
            nullif(trim(p ->> 'requested_by'), ''), nullif(trim(p ->> 'purpose'), ''), nullif(trim(p ->> 'remarks'), ''),
            nullif(upper(trim(p ->> 'ws_ref')), ''), trim(p ->> 'delivery_location'), (p ->> 'date_needed')::date,
            coalesce(nullif(p ->> 'priority', ''), 'Medium'), nullif(trim(p ->> 'picked_up_by'), ''), trim(p ->> 'encoded_by'))
    returning * into r;
    perform public._notify(array['warehouseman', 'staff']::public.app_role[], wh,
      'New RS ' || r.rs_no || case when r.priority in ('High', 'Urgent') then ' (' || r.priority || ')' else '' end,
      (select count(*) from jsonb_array_elements(p -> 'lines'))::text || ' item(s) for ' || r.delivery_location
      || ', needed ' || to_char(r.date_needed, 'Mon DD'), '#/rs/' || r.id);
  else
    select * into r from public.requisitions where id = rid for update;
    if not found or r.warehouse_id <> wh then raise exception 'RS not found.'; end if;
    if r.is_cancelled then raise exception 'This RS is cancelled.'; end if;
    if exists (select 1 from public.rs_lines where rs_id = rid and qty_served > prior_qty) then
      raise exception 'Items were already released on this RS, so it can no longer be edited.';
    end if;
    if exists (select 1 from public.po_lines pl join public.rs_lines rl on rl.id = pl.rs_line_id where rl.rs_id = rid) then
      raise exception 'A PO was already made from this RS, so its items can no longer be changed.';
    end if;
    update public.requisitions set rs_no = upper(trim(p ->> 'rs_no')), project_id = nullif(p ->> 'project_id', '')::uuid,
      rs_date = coalesce(nullif(p ->> 'rs_date', '')::date, rs_date), requested_by = nullif(trim(p ->> 'requested_by'), ''),
      purpose = nullif(trim(p ->> 'purpose'), ''), remarks = nullif(trim(p ->> 'remarks'), ''),
      ws_ref = nullif(upper(trim(p ->> 'ws_ref')), ''), delivery_location = trim(p ->> 'delivery_location'),
      date_needed = (p ->> 'date_needed')::date, priority = coalesce(nullif(p ->> 'priority', ''), 'Medium'),
      picked_up_by = nullif(trim(p ->> 'picked_up_by'), ''), encoded_by = trim(p ->> 'encoded_by')
    where id = rid;
    delete from public.rs_lines where rs_id = rid;
  end if;
  for ln in select * from jsonb_array_elements(p -> 'lines') loop
    i := i + 1;
    if not exists (select 1 from public.items where id = (ln ->> 'item_id')::uuid and status = 'active') then
      raise exception 'Line %: pick an item from the item list.', i;
    end if;
    pq := coalesce(nullif(ln ->> 'prior_qty', '')::numeric, 0);
    if pq > (ln ->> 'qty')::numeric then raise exception 'Line %: qty served can''t be more than the qty requested.', i; end if;
    insert into public.rs_lines (rs_id, item_id, qty, qty_served, remarks, sort, prior_ws_no, prior_qty, prior_date)
    values (r.id, (ln ->> 'item_id')::uuid, (ln ->> 'qty')::numeric, pq, nullif(trim(ln ->> 'remarks'), ''), i,
            nullif(upper(trim(ln ->> 'prior_ws_no')), ''), pq, nullif(ln ->> 'prior_date', '')::date);
  end loop;
  return r.id;
end $$;

create or replace function public.cancel_rs(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.requisitions;
begin
  select * into r from public.requisitions where id = p_id for update;
  if not found or not public.can_work(r.warehouse_id) then raise exception 'You can''t cancel this RS.' using errcode = '42501'; end if;
  if exists (select 1 from public.rs_lines where rs_id = p_id and qty_served > prior_qty) then
    raise exception 'Items were already released on this RS. It can''t be cancelled.';
  end if;
  update public.requisitions set is_cancelled = true where id = p_id;
end $$;

-- ---------- Receive delivery (RR) ---------------------------------------------------
-- p: {po_id, doc_date, dr_no, received_by, inspected_by, requestor, approver, plate_no, remarks,
--     lines:[{po_line_id, qty_delivered, status, qty_accepted, unit_cost, remarks}]}
create or replace function public.receive_po(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare o public.purchase_orders; d public.documents; ln jsonb; pl public.po_lines; dq numeric; aq numeric; uc numeric;
        st text; n int := 0; acc int := 0; dt date;
begin
  select * into o from public.purchase_orders where id = (p ->> 'po_id')::uuid for update;
  if not found then raise exception 'PO not found.'; end if;
  if not public.can_work(o.warehouse_id) then raise exception 'You can''t receive for this warehouse.' using errcode = '42501'; end if;
  if o.is_cancelled then raise exception 'This PO is cancelled.'; end if;
  if coalesce(trim(p ->> 'dr_no'), '') = '' and coalesce(trim(p ->> 'si_no'), '') = '' then
    raise exception 'Every delivery needs a DR, SI, CI or invoice number.';
  end if;
  dt := coalesce(nullif(p ->> 'doc_date', '')::date, current_date);
  insert into public.documents (doc_type, doc_no, warehouse_id, project_id, rs_id, po_id, doc_date, status, supplier,
                                dr_no, si_no, received_by, delivered_by, inspected_by, requestor, approver, plate_no,
                                remarks, posted_by, posted_at)
  values ('RR', public._next_doc_no(o.warehouse_id, 'RR'), o.warehouse_id, o.project_id, o.rs_id, o.id, dt, 'posted',
          coalesce(nullif(trim(p ->> 'supplier'), ''), o.supplier),
          nullif(upper(trim(p ->> 'dr_no')), ''), nullif(upper(trim(p ->> 'si_no')), ''), nullif(trim(p ->> 'received_by'), ''),
          nullif(trim(p ->> 'delivered_by'), ''), nullif(trim(p ->> 'inspected_by'), ''), nullif(trim(p ->> 'requestor'), ''),
          nullif(trim(p ->> 'approver'), ''), nullif(upper(trim(p ->> 'plate_no')), ''), nullif(trim(p ->> 'remarks'), ''),
          auth.uid(), now())
  returning * into d;
  for ln in select * from jsonb_array_elements(coalesce(p -> 'lines', '[]')) loop
    dq := coalesce(nullif(ln ->> 'qty_delivered', '')::numeric, coalesce(nullif(ln ->> 'qty', '')::numeric, 0));
    continue when dq <= 0;
    st := coalesce(nullif(ln ->> 'status', ''), 'Accepted');
    if st not in ('Accepted', 'Partially Accepted', 'Rejected') then raise exception 'Unknown status %.', st; end if;
    aq := case st when 'Accepted' then dq when 'Rejected' then 0 else coalesce(nullif(ln ->> 'qty_accepted', '')::numeric, 0) end;
    select * into pl from public.po_lines where id = (ln ->> 'po_line_id')::uuid and po_id = o.id for update;
    if not found then raise exception 'A delivery line doesn''t belong to this PO.'; end if;
    if st = 'Partially Accepted' and (aq <= 0 or aq >= dq) then
      raise exception '% : for Partially Accepted, the qty accepted must be more than 0 and less than the qty delivered.',
        (select code from public.items where id = pl.item_id);
    end if;
    if pl.qty_received + aq > pl.qty then
      raise exception '% : only % left to receive on this PO (ordered %, received %).',
        (select code from public.items where id = pl.item_id), pl.qty - pl.qty_received, pl.qty, pl.qty_received;
    end if;
    uc := coalesce(nullif(ln ->> 'unit_cost', '')::numeric, pl.unit_cost);
    if uc < 0 then raise exception 'Unit price can''t be negative.'; end if;
    n := n + 1;
    insert into public.document_lines (doc_id, item_id, qty, qty_delivered, receive_status, unit_cost, amount,
                                       po_line_id, rs_line_id, remarks, sort)
    values (d.id, pl.item_id, aq, dq, st, uc, round(aq * uc, 2), pl.id, pl.rs_line_id, nullif(trim(ln ->> 'remarks'), ''), n);
    if aq > 0 then
      acc := acc + 1;
      update public.po_lines set qty_received = qty_received + aq where id = pl.id;
      perform public._stock_in(pl.item_id, o.warehouse_id, aq, uc, dt, d.id, 'RR', d.doc_no);
      update public.items set unit_cost = uc where id = pl.item_id;   -- latest cost
    end if;
  end loop;
  if n = 0 then raise exception 'Enter the quantity delivered for at least one item.'; end if;
  perform public._notify(array['admin']::public.app_role[], o.warehouse_id,
    'Delivery received: PO ' || o.po_no, d.doc_no || ' at ' || (select code from public.warehouses where id = o.warehouse_id)
    || ', DR/SI ' || coalesce(d.dr_no, d.si_no, '-') || case when acc < n then ' (with rejected items)' else '' end
    || '. Please check and verify.', '#/receiving/' || d.id);
  return d.id;
end $$;

-- next RR number to show on the form (does not use it up)
create or replace function public.peek_doc_no(p_wh uuid, p_type text) returns text
language sql stable security definer set search_path = '' as $$
  select prefix || lpad(next_no::text, pad, '0') from public.document_series where warehouse_id = p_wh and doc_type = p_type
$$;
revoke all on function public.peek_doc_no(uuid, text) from public, anon;
grant execute on function public.peek_doc_no(uuid, text) to authenticated;
