-- 016 (CW batch 4a, D56): Special PO items are held, not stocked, and released on MDR / TS (as in the CW app).
-- Receive a Special PO delivery -> its accepted items wait in the warehouse (not stock) -> MDR / TS releases them,
-- in part or in full, to the project / business unit -> IM Head approves -> released. A project warehouse receives
-- the MDR / TS under Receive from Central; that is when the items go on its books.
-- Run after 015. Safe to run more than once.

-- purchase_orders already has business_unit and category (007)
alter table public.purchase_orders drop column if exists category_id;
alter table public.documents
  add column if not exists special       boolean not null default false,   -- RR of a Special PO, or MDR / TS releasing Special PO items
  add column if not exists business_unit text,
  add column if not exists category_id   int references public.categories (id),
  add column if not exists doc_time      time,
  add column if not exists approved_name text,                             -- "Approved by" written on the slip
  add column if not exists from_text     text;                             -- "Issuing warehouse / From" written on the slip
alter table public.document_lines
  add column if not exists src_line_id  uuid references public.document_lines (id),   -- MDR / TS line -> held RR line
  add column if not exists qty_released numeric(14,3) not null default 0;              -- held RR line: quantity released so far
create index if not exists document_lines_src_idx on public.document_lines (src_line_id) where src_line_id is not null;

-- Quantity of a held line already on MDR / TS not yet released (for approval / approved), except one slip.
create or replace function public._held_pending(p_line uuid, p_except uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(dl.qty), 0) from public.document_lines dl join public.documents d on d.id = dl.doc_id
  where dl.src_line_id = p_line and d.status in ('for_approval', 'approved') and d.id is distinct from p_except;
$$;
revoke all on function public._held_pending(uuid, uuid) from public, anon, authenticated;

-- Every Special PO delivery line, with what is released and what is left (PO monitoring, release form).
create or replace view public.special_lines with (security_invoker = true) as
  select l.id, l.doc_id, d.doc_no as rr_no, d.doc_date, d.warehouse_id, d.supplier, d.dr_no, d.si_no, d.plate_no,
         d.received_by, d.inspected_by, d.requestor, d.approver, d.remarks as doc_remarks, d.project_id, d.business_unit,
         d.category_id, o.po_no, o.id as po_id, r.rs_no, d.status as doc_status,
         l.item_id, l.qty_delivered, l.receive_status, l.qty as qty_accepted, coalesce(l.qty_delivered, l.qty) - l.qty as qty_rejected,
         l.unit_cost, l.amount, l.remarks, l.qty_released, l.qty - l.qty_released as balance,
         (select coalesce(sum(x.qty), 0) from public.document_lines x join public.documents xd on xd.id = x.doc_id
          where x.src_line_id = l.id and xd.status in ('for_approval', 'approved')) as pending,
         case when d.status = 'cancelled' then 'Voided' when l.qty <= 0 then 'Rejected' when l.qty - l.qty_released <= 0 then 'Released'
              when l.qty_released > 0 then 'Partially released' else 'Pending release' end as status
  from public.document_lines l
  join public.documents d on d.id = l.doc_id and d.doc_type = 'RR' and d.special
  left join public.purchase_orders o on o.id = d.po_id
  left join public.requisitions r on r.id = d.rs_id;
grant select on public.special_lines to authenticated;

-- ---------- receive a delivery (RR): a Special PO's accepted items are held, not stocked ----------
create or replace function public.receive_po(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare o public.purchase_orders; d public.documents; ln jsonb; pl public.po_lines; dq numeric; aq numeric; uc numeric;
        st text; n int := 0; acc int := 0; dt date; sp boolean;
begin
  select * into o from public.purchase_orders where id = (p ->> 'po_id')::uuid for update;
  if not found then raise exception 'PO not found.'; end if;
  if not public.can_work(o.warehouse_id) then raise exception 'You can''t receive for this warehouse.' using errcode = '42501'; end if;
  if o.is_cancelled then raise exception 'This PO is cancelled.'; end if;
  if coalesce(trim(p ->> 'dr_no'), '') = '' and coalesce(trim(p ->> 'si_no'), '') = '' then
    raise exception 'Every delivery needs a DR, SI, CI or invoice number.';
  end if;
  sp := o.kind = 'special';
  if sp and o.project_id is null then raise exception 'A Special PO needs the project it is for.'; end if;
  dt := coalesce(nullif(p ->> 'doc_date', '')::date, current_date);
  if dt > current_date then raise exception 'The date received can''t be in the future.'; end if;
  insert into public.documents (doc_type, doc_no, warehouse_id, project_id, rs_id, po_id, doc_date, status, supplier,
                                dr_no, si_no, received_by, delivered_by, inspected_by, requestor, approver, plate_no,
                                remarks, posted_by, posted_at, special, business_unit, category_id)
  values ('RR', public._next_doc_no(o.warehouse_id, 'RR'), o.warehouse_id, o.project_id, o.rs_id, o.id, dt, 'posted',
          coalesce(nullif(trim(p ->> 'supplier'), ''), o.supplier),
          nullif(upper(trim(p ->> 'dr_no')), ''), nullif(upper(trim(p ->> 'si_no')), ''), nullif(trim(p ->> 'received_by'), ''),
          nullif(trim(p ->> 'delivered_by'), ''), nullif(trim(p ->> 'inspected_by'), ''), nullif(trim(p ->> 'requestor'), ''),
          nullif(trim(p ->> 'approver'), ''), nullif(upper(trim(p ->> 'plate_no')), ''), nullif(trim(p ->> 'remarks'), ''),
          auth.uid(), now(), sp, case when sp then o.business_unit end, case when sp then (select id from public.categories where name = o.category) end)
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
      if not sp then
        perform public._stock_in(pl.item_id, o.warehouse_id, aq, uc, dt, d.id, 'RR', d.doc_no);
      end if;
      update public.items set unit_cost = uc where id = pl.item_id;   -- latest cost
    end if;
  end loop;
  if n = 0 then raise exception 'Enter the quantity delivered for at least one item.'; end if;
  perform public._notify(array['admin']::public.app_role[], o.warehouse_id,
    case when sp then 'Special PO delivery received: PO ' else 'Delivery received: PO ' end || o.po_no,
    d.doc_no || ' at ' || public._wh_code(o.warehouse_id) || ', DR/SI ' || coalesce(d.dr_no, d.si_no, '-')
    || case when sp then ', for ' || coalesce((select name from public.projects where id = o.project_id), '') || ' (held for release on MDR / TS)' else '' end
    || case when acc < n then ' (with rejected items)' else '' end || '. Please check and verify.', '#/receiving/' || d.id);
  return d.id;
end $$;

-- A delivery whose PO is not encoded yet: the PO is recorded from it. p.kind = 'special' records a Special PO
-- (p.project_id, p.business_unit and p.category_id needed, as in the CW app's Receive PO delivery).
create or replace function public.receive_delivery(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare wh uuid := (p ->> 'warehouse_id')::uuid; r public.requisitions; poid uuid; ln jsonb; lines jsonb := '[]'; rl uuid;
        rlines jsonb := '[]'; plid uuid; i int := 0; sp boolean := coalesce(p ->> 'kind', 'stock') = 'special';
        bus jsonb := coalesce((select data -> 'businessUnits' from public.app_settings where id = 1), '[]');
begin
  if not public.can_work(wh) then raise exception 'You can''t receive for this warehouse.' using errcode = '42501'; end if;
  if coalesce(trim(p ->> 'po_no'), '') = '' then raise exception 'Enter the PO number.'; end if;
  if exists (select 1 from public.purchase_orders where warehouse_id = wh and po_no = upper(trim(p ->> 'po_no'))) then
    raise exception 'PO % is already encoded. Type the PO number again to load its items.', upper(trim(p ->> 'po_no'));
  end if;
  if coalesce(trim(p ->> 'rs_no'), '') <> '' then
    select * into r from public.requisitions where warehouse_id = wh and upper(rs_no) = upper(trim(p ->> 'rs_no')) and not is_cancelled;
    if not found then raise exception 'RS % is not encoded in this warehouse. Encode the RS first, or leave the RS no. blank.', trim(p ->> 'rs_no'); end if;
  end if;
  if sp then
    if coalesce(nullif(p ->> 'project_id', '')::uuid, r.project_id) is null then raise exception 'Pick the project the Special PO is for.'; end if;
    if coalesce(trim(p ->> 'business_unit'), '') = '' or not bus ? upper(trim(p ->> 'business_unit')) then
      raise exception 'Pick the business unit: %.', (select string_agg(x, ' or ') from jsonb_array_elements_text(bus) x);
    end if;
    if nullif(p ->> 'category_id', '') is null then raise exception 'Pick the category the PO is for.'; end if;
  end if;
  for ln in select * from jsonb_array_elements(coalesce(p -> 'lines', '[]')) loop
    continue when coalesce(nullif(ln ->> 'qty_delivered', '')::numeric, 0) <= 0;
    rl := null;
    if r.id is not null then
      select id into rl from public.rs_lines where rs_id = r.id and item_id = (ln ->> 'item_id')::uuid order by sort limit 1;
    end if;
    lines := lines || jsonb_build_object('item_id', ln ->> 'item_id', 'qty', ln ->> 'qty_delivered', 'unit_cost', ln ->> 'unit_cost',
                                         'rs_line_id', rl, 'remarks', ln ->> 'remarks');
  end loop;
  if jsonb_array_length(lines) = 0 then raise exception 'Enter the quantity delivered for at least one item.'; end if;
  poid := public.save_po(jsonb_build_object('warehouse_id', wh, 'po_no', p ->> 'po_no', 'kind', case when sp then 'special' else 'stock' end,
            'supplier', p ->> 'supplier', 'po_date', p ->> 'doc_date', 'rs_id', r.id,
            'project_id', coalesce(nullif(p ->> 'project_id', '')::uuid, r.project_id),
            'remarks', 'Encoded from delivery', 'lines', lines));
  if sp then
    update public.purchase_orders set business_unit = upper(trim(p ->> 'business_unit')),
      category = (select name from public.categories where id = (p ->> 'category_id')::int) where id = poid;
  end if;
  for ln in select * from jsonb_array_elements(coalesce(p -> 'lines', '[]')) loop
    continue when coalesce(nullif(ln ->> 'qty_delivered', '')::numeric, 0) <= 0;
    i := i + 1;
    select id into plid from public.po_lines where po_id = poid and sort = i;
    rlines := rlines || (ln || jsonb_build_object('po_line_id', plid));
  end loop;
  return public.receive_po((p - 'lines') || jsonb_build_object('po_id', poid, 'lines', rlines));
end $$;
revoke all on function public.receive_delivery(jsonb), public.receive_po(jsonb) from public, anon;
grant execute on function public.receive_delivery(jsonb), public.receive_po(jsonb) to authenticated;

-- Business unit / category of an encoded Special PO (PO form).
create or replace function public.set_po_bu(p_po uuid, p_bu text, p_cat int) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.purchase_orders;
begin
  select * into o from public.purchase_orders where id = p_po;
  if not found then raise exception 'PO not found.'; end if;
  if not public.can_work(o.warehouse_id) then raise exception 'You can''t edit POs of this warehouse.' using errcode = '42501'; end if;
  update public.purchase_orders set business_unit = nullif(upper(trim(p_bu)), ''), category = (select name from public.categories where id = p_cat) where id = p_po;
end $$;
revoke all on function public.set_po_bu(uuid, text, int) from public, anon;
grant execute on function public.set_po_bu(uuid, text, int) to authenticated;

-- ---------- prepare / edit a WS / MDR / TS ----------
-- p.special = true: an MDR / TS releasing held Special PO items. lines:[{src_line_id, qty, remarks}]; p.business_unit;
-- p.doc_time, p.from_text, p.approved_name. Otherwise as before (stock lines).
create or replace function public.save_issue(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare did uuid := nullif(p ->> 'id', '')::uuid; wh uuid := (p ->> 'warehouse_id')::uuid; d public.documents;
        t public.doc_type := (p ->> 'doc_type')::public.doc_type; ln jsonb; i int := 0; rs public.requisitions; to_wh uuid := nullif(p ->> 'to_warehouse_id', '')::uuid;
        have numeric; rl public.rs_lines; sp boolean := coalesce((p ->> 'special')::boolean, false); src record; proj uuid; item uuid;
begin
  if t not in ('WS', 'MDR', 'TS') then raise exception 'Unknown slip type.'; end if;
  if sp and t = 'WS' then raise exception 'Special PO items are released on an MDR or a TS.'; end if;
  if not public.can_work(wh) then raise exception 'You can''t prepare slips for this warehouse.' using errcode = '42501'; end if;
  if to_wh = wh then raise exception 'A warehouse can''t send to itself.'; end if;
  if to_wh is null and coalesce(trim(p ->> 'issued_to'), '') = '' and not (sp and coalesce(trim(p ->> 'business_unit'), '') <> '') then
    raise exception 'Choose the receiving warehouse, or type the department / person it is issued to.';
  end if;
  if sp and coalesce(trim(p ->> 'business_unit'), '') = '' and nullif(p ->> 'project_id', '') is null then
    raise exception 'Pick the project / business unit it is released to.';
  end if;
  if jsonb_array_length(coalesce(p -> 'lines', '[]')) = 0 then raise exception 'Add at least one item.'; end if;
  if upper(coalesce(p ->> 'ref_type', 'RS')) = 'RS' and coalesce(trim(p ->> 'ref_no'), '') <> '' and not sp then
    select * into rs from public.requisitions where warehouse_id = wh and upper(rs_no) = upper(trim(p ->> 'ref_no')) and not is_cancelled;
    if not found then raise exception 'RS % is not encoded in %.', trim(p ->> 'ref_no'), public._wh_code(wh); end if;
  end if;
  if did is null then
    insert into public.documents (doc_type, doc_no, warehouse_id, to_warehouse_id, issued_to, project_id, rs_id, doc_date, status,
                                  ref_type, ref_no, plate_no, released_by, delivered_by, received_by, remarks, submitted_at,
                                  special, business_unit, doc_time, approved_name, from_text)
    values (t, public._next_doc_no(wh, t::text), wh, to_wh, nullif(trim(p ->> 'issued_to'), ''),
            coalesce(nullif(p ->> 'project_id', '')::uuid, rs.project_id), rs.id,
            coalesce(nullif(p ->> 'doc_date', '')::date, current_date), 'for_approval',
            upper(coalesce(nullif(p ->> 'ref_type', ''), 'RS')), nullif(upper(trim(p ->> 'ref_no')), ''), nullif(upper(trim(p ->> 'plate_no')), ''),
            coalesce(nullif(trim(p ->> 'released_by'), ''), public._name()), nullif(trim(p ->> 'delivered_by'), ''),
            nullif(trim(p ->> 'received_by'), ''), nullif(trim(p ->> 'remarks'), ''), now(),
            sp, nullif(upper(trim(p ->> 'business_unit')), ''), nullif(p ->> 'doc_time', '')::time,
            nullif(trim(p ->> 'approved_name'), ''), nullif(trim(p ->> 'from_text'), ''))
    returning * into d;
  else
    select * into d from public.documents where id = did for update;
    if not found or d.warehouse_id <> wh or d.doc_type not in ('WS', 'MDR', 'TS') then raise exception 'Slip not found.'; end if;
    if d.status not in ('for_approval', 'rejected') then raise exception 'Only a slip waiting for approval (or rejected) can be edited.'; end if;
    if d.special <> sp then raise exception 'A Special PO release stays a Special PO release.'; end if;
    update public.documents set to_warehouse_id = to_wh, issued_to = nullif(trim(p ->> 'issued_to'), ''),
      project_id = coalesce(nullif(p ->> 'project_id', '')::uuid, rs.project_id), rs_id = rs.id,
      doc_date = coalesce(nullif(p ->> 'doc_date', '')::date, doc_date), status = 'for_approval', reject_reason = null,
      ref_type = upper(coalesce(nullif(p ->> 'ref_type', ''), 'RS')), ref_no = nullif(upper(trim(p ->> 'ref_no')), ''),
      plate_no = nullif(upper(trim(p ->> 'plate_no')), ''), released_by = nullif(trim(p ->> 'released_by'), ''),
      delivered_by = nullif(trim(p ->> 'delivered_by'), ''), received_by = nullif(trim(p ->> 'received_by'), ''),
      remarks = nullif(trim(p ->> 'remarks'), ''), submitted_at = now(), approved_by = null, approved_at = null,
      business_unit = nullif(upper(trim(p ->> 'business_unit')), ''), doc_time = nullif(p ->> 'doc_time', '')::time,
      approved_name = nullif(trim(p ->> 'approved_name'), ''), from_text = nullif(trim(p ->> 'from_text'), '')
    where id = did returning * into d;
    delete from public.document_lines where doc_id = d.id;
  end if;
  for ln in select * from jsonb_array_elements(p -> 'lines') loop
    i := i + 1;
    if coalesce((ln ->> 'qty')::numeric, 0) <= 0 then raise exception 'Line %: enter a quantity.', i; end if;
    if sp then
      select * into src from public.special_lines where id = (ln ->> 'src_line_id')::uuid;
      if not found or src.warehouse_id <> wh then raise exception 'Line %: not a Special PO item waiting in %.', i, public._wh_code(wh); end if;
      if src.doc_status = 'cancelled' then raise exception 'PO % delivery % was voided.', src.po_no, src.rr_no; end if;
      have := src.balance - public._held_pending(src.id, d.id);
      if (ln ->> 'qty')::numeric > have then
        raise exception '% (PO %): only % left to release (the rest is released or on other MDR / TS waiting for approval or release).',
          (select code from public.items where id = src.item_id), src.po_no, greatest(have, 0);
      end if;
      proj := coalesce(proj, src.project_id);
      insert into public.document_lines (doc_id, item_id, qty, unit_cost, amount, src_line_id, remarks, sort)
      values (d.id, src.item_id, (ln ->> 'qty')::numeric, src.unit_cost, round((ln ->> 'qty')::numeric * src.unit_cost, 2), src.id,
              nullif(trim(ln ->> 'remarks'), ''), i);
    else
      select coalesce(sum(qty_left), 0) into have from public.fifo_layers where item_id = (ln ->> 'item_id')::uuid and warehouse_id = wh;
      if have < (ln ->> 'qty')::numeric then
        raise exception '% : only % on hand in %.', (select code from public.items where id = (ln ->> 'item_id')::uuid), have, public._wh_code(wh);
      end if;
      if nullif(ln ->> 'rs_line_id', '') is not null then
        select * into rl from public.rs_lines where id = (ln ->> 'rs_line_id')::uuid;
        if rs.id is null or rl.rs_id <> rs.id then raise exception 'Line %: not an item of RS %.', i, rs.rs_no; end if;
        have := rl.qty - rl.qty_served - public._rs_line_pending(rl.id, did);
        if (ln ->> 'qty')::numeric > have then
          raise exception '% : only % left to serve on RS % (the rest is already on slips waiting for approval or release).', (select code from public.items where id = rl.item_id), greatest(have, 0), rs.rs_no;
        end if;
      end if;
      insert into public.document_lines (doc_id, item_id, qty, rs_line_id, remarks, sort)
      values (d.id, (ln ->> 'item_id')::uuid, (ln ->> 'qty')::numeric, nullif(ln ->> 'rs_line_id', '')::uuid, nullif(trim(ln ->> 'remarks'), ''), i);
    end if;
  end loop;
  if sp and d.project_id is null and proj is not null then update public.documents set project_id = proj where id = d.id; end if;
  perform public._notify_approvers(wh, d.doc_type || ' ' || d.doc_no || ' needs approval',
    public._wh_code(wh) || ' → ' || coalesce(public._wh_code(to_wh), d.issued_to, d.business_unit) || ', ' || i || ' item(s)'
    || case when sp then ' (Special PO items)' else '' end || '. Prepared by ' || public._name() || '.',
    '#/issue/' || d.id);
  return d.id;
end $$;
revoke all on function public.save_issue(jsonb) from public, anon;
grant execute on function public.save_issue(jsonb) to authenticated;

-- release: stock goes out (FIFO); a Special PO release takes the items off the held lines instead
create or replace function public.release_issue(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.documents; l public.document_lines; amt numeric; s public.document_lines;
begin
  select * into d from public.documents where id = p_id for update;
  if not found or d.doc_type not in ('WS', 'MDR', 'TS') then raise exception 'Slip not found.'; end if;
  if not public.can_work(d.warehouse_id) then raise exception 'Only the warehouse staff of % can release.', public._wh_code(d.warehouse_id) using errcode = '42501'; end if;
  if d.status <> 'approved' then raise exception 'Only an approved slip can be released.'; end if;
  for l in select * from public.document_lines where doc_id = d.id order by sort for update loop
    if d.special then
      select * into s from public.document_lines where id = l.src_line_id for update;
      if s.qty - s.qty_released < l.qty then
        raise exception '% : only % left to release.', (select code from public.items where id = l.item_id), s.qty - s.qty_released;
      end if;
      update public.document_lines set qty_released = qty_released + l.qty where id = s.id;
    else
      amt := public._stock_out(l.item_id, d.warehouse_id, l.qty, d.doc_date, d.id, d.doc_type, d.doc_no);
      update public.document_lines set amount = amt, unit_cost = case when l.qty > 0 then round(amt / l.qty, 4) else 0 end where id = l.id;
    end if;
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
revoke all on function public.release_issue(uuid) from public, anon;
grant execute on function public.release_issue(uuid) to authenticated;
