-- 019 (batch 6, D60): Returns / Backload, Damaged items and Disposal (scope 5.6, D31).
-- Return / Backload (RET): items issued out of a warehouse come back from a project, site or department.
--   Prepared by the warehouse, approved by the IM Head or the warehouse's approver (Site Engineer / Plant GM).
--   On approval, Good items go back into stock at their original cost (the cost on the WS / MDR / TS returned
--   against; without one, the warehouse's latest cost). Damaged items go to the warehouse's Damaged items.
-- Tag damaged (DMG): the warehouse moves damaged / expired / defective stock out of usable stock into Damaged items (FIFO cost).
-- Disposal (DSP): damaged items are disposed (scrap, thrown away, returned to supplier) or put back in stock
--   once repaired. Needs approval by the IM Head or the warehouse's approver.
-- Run after 018. Before it, once, by itself:
--   alter type public.doc_type add value if not exists 'DMG';
--   alter type public.doc_type add value if not exists 'DSP';
-- Safe to run more than once.

alter table public.document_lines
  add column if not exists orig_line_id uuid references public.document_lines (id),
  add column if not exists condition    text,
  add column if not exists dmg_id       bigint;

create table if not exists public.damaged_items (
  id           bigserial primary key,
  warehouse_id uuid not null references public.warehouses (id),
  item_id      uuid not null references public.items (id),
  qty          numeric not null check (qty > 0),
  qty_left     numeric not null check (qty_left >= 0),
  unit_cost    numeric not null default 0,
  doc_id       uuid not null references public.documents (id),
  line_id      uuid references public.document_lines (id),
  source       text not null check (source in ('return', 'stock')),
  reason       text,
  remarks      text,
  created_at   timestamptz not null default now()
);
create index if not exists damaged_items_wh_idx on public.damaged_items (warehouse_id) where qty_left > 0;
alter table public.damaged_items enable row level security;
drop policy if exists damaged_read on public.damaged_items;
create policy damaged_read on public.damaged_items for select to authenticated using (public.can_access_warehouse(warehouse_id));
grant select on public.damaged_items to authenticated;
do $$ begin
  alter table public.document_lines add constraint document_lines_dmg_fk foreign key (dmg_id) references public.damaged_items (id);
exception when duplicate_object then null; end $$;

-- damaged items with what is already on a disposal waiting for approval
create or replace view public.damaged_list with (security_invoker = true) as
  select x.id, x.warehouse_id, x.item_id, x.qty, x.qty_left, x.unit_cost, round(x.qty_left * x.unit_cost, 2) as value,
         x.source, x.reason, x.remarks, x.created_at, d.id as doc_id, d.doc_type, d.doc_no, d.doc_date,
         d.issued_to as returned_from, d.project_id,
         (select coalesce(sum(l.qty), 0) from public.document_lines l join public.documents p on p.id = l.doc_id
           where l.dmg_id = x.id and p.status = 'for_approval') as pending
  from public.damaged_items x join public.documents d on d.id = x.doc_id;
grant select on public.damaged_list to authenticated;

-- returned so far against an issued line (returns waiting for approval count too)
create or replace function public._returned(p_line uuid, p_except uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(l.qty), 0) from public.document_lines l join public.documents d on d.id = l.doc_id
  where l.orig_line_id = p_line and d.doc_type = 'RET' and d.status in ('for_approval', 'posted') and d.id is distinct from p_except;
$$;
revoke all on function public._returned(uuid, uuid) from public, anon, authenticated;

-- an item's latest cost in a warehouse (newest cost layer), else its item cost
create or replace function public._last_cost(p_item uuid, p_wh uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce((select unit_cost from public.fifo_layers where item_id = p_item and warehouse_id = p_wh order by layer_date desc, id desc limit 1),
                  (select unit_cost from public.items where id = p_item), 0);
$$;
revoke all on function public._last_cost(uuid, uuid) from public, anon, authenticated;

-- the slip a return is made against (released from this warehouse), or null
create or replace function public._return_ref(p_wh uuid, p_type text, p_no text) returns public.documents
language plpgsql stable security definer set search_path = '' as $$
declare o public.documents;
begin
  if coalesce(trim(p_no), '') = '' then return null; end if;
  if p_type not in ('WS', 'MDR', 'TS') then raise exception 'Returns are made against a WS, MDR or TS.'; end if;
  select * into o from public.documents where warehouse_id = p_wh and doc_type = p_type::public.doc_type and upper(doc_no) = upper(trim(p_no));
  if not found then raise exception '% % was not issued by %.', p_type, trim(p_no), public._wh_code(p_wh); end if;
  if o.status not in ('posted', 'in_transit', 'received') then raise exception '% % is not released (%).', p_type, o.doc_no, o.status; end if;
  return o;
end $$;
revoke all on function public._return_ref(uuid, text, text) from public, anon, authenticated;

-- ---------- Return / Backload: prepare (or edit while waiting / rejected) ----------
-- p: {id?, warehouse_id, doc_date, returned_from, project_id, ref_type, ref_no, delivered_by (returned by), received_by,
--     plate_no, remarks, lines:[{item_id, qty, condition: Good|Damaged, remarks}]}
create or replace function public.save_return(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare wh uuid := (p ->> 'warehouse_id')::uuid; d public.documents; o public.documents; ln jsonb; i int := 0;
        q numeric; cond text; ol public.document_lines; uc numeric; left_ numeric; did uuid := nullif(p ->> 'id', '')::uuid; seen uuid[] := '{}';
begin
  if not public.can_work(wh) then raise exception 'You can''t record returns for %.', public._wh_code(wh) using errcode = '42501'; end if;
  if coalesce(trim(p ->> 'returned_from'), '') = '' then raise exception 'Enter where the items are returned from (project, site or department).'; end if;
  if nullif(p ->> 'doc_date', '') is null then raise exception 'Enter the date.'; end if;
  if (p ->> 'doc_date')::date > current_date then raise exception 'The date can''t be in the future.'; end if;
  if jsonb_array_length(coalesce(p -> 'lines', '[]')) = 0 then raise exception 'Add at least one item.'; end if;
  o := public._return_ref(wh, upper(coalesce(nullif(p ->> 'ref_type', ''), 'WS')), p ->> 'ref_no');
  if did is not null then
    select * into d from public.documents where id = did for update;
    if not found or d.doc_type <> 'RET' or d.warehouse_id <> wh then raise exception 'Return not found.'; end if;
    if d.status not in ('for_approval', 'rejected') then raise exception 'Return % is % and can''t be edited.', d.doc_no, d.status; end if;
    update public.documents set doc_date = (p ->> 'doc_date')::date, issued_to = trim(p ->> 'returned_from'), project_id = coalesce(nullif(p ->> 'project_id', '')::uuid, o.project_id),
      ref_type = case when o.id is null then null else o.doc_type::text end, ref_no = o.doc_no, delivered_by = nullif(trim(p ->> 'delivered_by'), ''),
      received_by = nullif(trim(p ->> 'received_by'), ''), plate_no = upper(nullif(trim(p ->> 'plate_no'), '')), remarks = nullif(trim(p ->> 'remarks'), ''),
      status = 'for_approval', reject_reason = null, submitted_at = now() where id = did;
    delete from public.document_lines where doc_id = did;
  else
    insert into public.documents (doc_type, doc_no, warehouse_id, doc_date, status, issued_to, project_id, ref_type, ref_no, delivered_by, received_by, plate_no, remarks, created_by, submitted_at)
    values ('RET', public._next_doc_no(wh, 'RET'), wh, (p ->> 'doc_date')::date, 'for_approval', trim(p ->> 'returned_from'), coalesce(nullif(p ->> 'project_id', '')::uuid, o.project_id),
      case when o.id is null then null else o.doc_type::text end, o.doc_no, nullif(trim(p ->> 'delivered_by'), ''), nullif(trim(p ->> 'received_by'), ''),
      upper(nullif(trim(p ->> 'plate_no'), '')), nullif(trim(p ->> 'remarks'), ''), auth.uid(), now())
    returning id into did;
  end if;
  select * into d from public.documents where id = did;
  for ln in select * from jsonb_array_elements(p -> 'lines') loop
    i := i + 1;
    q := coalesce(nullif(ln ->> 'qty', '')::numeric, 0);
    if q <= 0 then raise exception 'Line %: enter the quantity returned.', i; end if;
    cond := coalesce(nullif(ln ->> 'condition', ''), 'Good');
    if cond not in ('Good', 'Damaged') then raise exception 'Line %: condition is Good or Damaged.', i; end if;
    perform public._check_item_category((ln ->> 'item_id')::uuid, wh);
    if not exists (select 1 from public.item_warehouse where item_id = (ln ->> 'item_id')::uuid and warehouse_id = wh) then
      raise exception '% is not on the item list of %.', (select code from public.items where id = (ln ->> 'item_id')::uuid), public._wh_code(wh);
    end if;
    ol := null;
    if o.id is not null then
      select * into ol from public.document_lines where doc_id = o.id and item_id = (ln ->> 'item_id')::uuid and not (id = any (seen)) order by sort limit 1;
      if ol.id is null then raise exception '% was not issued on % %.', (select code from public.items where id = (ln ->> 'item_id')::uuid), o.doc_type, o.doc_no; end if;
      seen := seen || ol.id;
      left_ := ol.qty - public._returned(ol.id, did);
      if q > left_ then
        raise exception '% : % % was issued on % %; % can still be returned.', (select code from public.items where id = ol.item_id), trim_scale(ol.qty),
          (select uom from public.items where id = ol.item_id), o.doc_type, o.doc_no, trim_scale(greatest(left_, 0));
      end if;
      uc := ol.unit_cost;
    else
      uc := public._last_cost((ln ->> 'item_id')::uuid, wh);
    end if;
    insert into public.document_lines (doc_id, item_id, qty, unit_cost, amount, orig_line_id, condition, remarks, sort)
    values (did, (ln ->> 'item_id')::uuid, q, uc, round(q * uc, 2), ol.id, cond, nullif(trim(ln ->> 'remarks'), ''), i);
  end loop;
  perform public._notify_approvers(wh, 'Return ' || d.doc_no || ' for approval',
    public._wh_code(wh) || ': items returned from ' || d.issued_to || coalesce(' (' || d.ref_type || ' ' || d.ref_no || ')', '') || '. Prepared by ' || public._name() || '.', '#/returns/' || did);
  return did;
end $$;

-- ---------- Tag damaged stock (DMG): posted at once ----------
-- p: {warehouse_id, doc_date, reason, remarks, lines:[{item_id, qty, remarks}]}
create or replace function public.tag_damaged(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare wh uuid := (p ->> 'warehouse_id')::uuid; did uuid; no text; ln jsonb; i int := 0; q numeric; amt numeric; lid uuid; dt date := (p ->> 'doc_date')::date;
begin
  if not public.can_work(wh) then raise exception 'You can''t tag damaged items in %.', public._wh_code(wh) using errcode = '42501'; end if;
  if dt is null then raise exception 'Enter the date.'; end if;
  if dt > current_date then raise exception 'The date can''t be in the future.'; end if;
  if coalesce(trim(p ->> 'reason'), '') = '' then raise exception 'Pick the reason.'; end if;
  if jsonb_array_length(coalesce(p -> 'lines', '[]')) = 0 then raise exception 'Add at least one item.'; end if;
  no := public._next_doc_no(wh, 'DMG');
  insert into public.documents (doc_type, doc_no, warehouse_id, doc_date, status, purpose, remarks, created_by, posted_by, posted_at)
  values ('DMG', no, wh, dt, 'posted', trim(p ->> 'reason'), nullif(trim(p ->> 'remarks'), ''), auth.uid(), auth.uid(), now()) returning id into did;
  for ln in select * from jsonb_array_elements(p -> 'lines') loop
    i := i + 1;
    q := coalesce(nullif(ln ->> 'qty', '')::numeric, 0);
    if q <= 0 then raise exception 'Line %: enter the quantity.', i; end if;
    amt := public._stock_out((ln ->> 'item_id')::uuid, wh, q, dt, did, 'DMG', no);
    insert into public.document_lines (doc_id, item_id, qty, unit_cost, amount, condition, remarks, sort)
    values (did, (ln ->> 'item_id')::uuid, q, round(amt / q, 4), amt, 'Damaged', nullif(trim(ln ->> 'remarks'), ''), i) returning id into lid;
    insert into public.damaged_items (warehouse_id, item_id, qty, qty_left, unit_cost, doc_id, line_id, source, reason, remarks)
    values (wh, (ln ->> 'item_id')::uuid, q, q, round(amt / q, 4), did, lid, 'stock', trim(p ->> 'reason'), nullif(trim(ln ->> 'remarks'), ''));
  end loop;
  perform public._notify(array['admin', 'approver']::public.app_role[], wh, 'Damaged items tagged in ' || public._wh_code(wh),
    no || ': ' || i || ' item(s) moved to Damaged items by ' || public._name() || ' (' || trim(p ->> 'reason') || ').', '#/damaged');
  return did;
end $$;

-- ---------- Disposal (DSP): prepare (or edit while waiting / rejected) ----------
-- p: {id?, warehouse_id, doc_date, method, remarks, lines:[{dmg_id, qty, remarks}]}
create or replace function public.save_disposal(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare wh uuid := (p ->> 'warehouse_id')::uuid; did uuid := nullif(p ->> 'id', '')::uuid; d public.documents; ln jsonb; i int := 0; q numeric;
        x public.damaged_items; avail numeric; m text := trim(coalesce(p ->> 'method', ''));
begin
  if not public.can_work(wh) then raise exception 'You can''t prepare disposals for %.', public._wh_code(wh) using errcode = '42501'; end if;
  if m not in ('Scrap / sold as scrap', 'Thrown away', 'Returned to supplier', 'Back to stock (repaired)') then raise exception 'Pick what happens to the items.'; end if;
  if nullif(p ->> 'doc_date', '') is null then raise exception 'Enter the date.'; end if;
  if (p ->> 'doc_date')::date > current_date then raise exception 'The date can''t be in the future.'; end if;
  if jsonb_array_length(coalesce(p -> 'lines', '[]')) = 0 then raise exception 'Pick at least one damaged item.'; end if;
  if did is not null then
    select * into d from public.documents where id = did for update;
    if not found or d.doc_type <> 'DSP' or d.warehouse_id <> wh then raise exception 'Disposal not found.'; end if;
    if d.status not in ('for_approval', 'rejected') then raise exception 'Disposal % is % and can''t be edited.', d.doc_no, d.status; end if;
    update public.documents set doc_date = (p ->> 'doc_date')::date, purpose = m, remarks = nullif(trim(p ->> 'remarks'), ''), status = 'for_approval',
      reject_reason = null, submitted_at = now() where id = did;
    delete from public.document_lines where doc_id = did;
  else
    insert into public.documents (doc_type, doc_no, warehouse_id, doc_date, status, purpose, remarks, created_by, submitted_at)
    values ('DSP', public._next_doc_no(wh, 'DSP'), wh, (p ->> 'doc_date')::date, 'for_approval', m, nullif(trim(p ->> 'remarks'), ''), auth.uid(), now())
    returning id into did;
  end if;
  select * into d from public.documents where id = did;
  for ln in select * from jsonb_array_elements(p -> 'lines') loop
    i := i + 1;
    select * into x from public.damaged_items where id = (ln ->> 'dmg_id')::bigint and warehouse_id = wh for update;
    if not found then raise exception 'Line %: damaged item not found in %.', i, public._wh_code(wh); end if;
    q := coalesce(nullif(ln ->> 'qty', '')::numeric, 0);
    avail := x.qty_left - (select coalesce(sum(l.qty), 0) from public.document_lines l join public.documents o on o.id = l.doc_id
                            where l.dmg_id = x.id and o.status = 'for_approval' and o.id <> did);
    if q <= 0 then raise exception 'Line %: enter the quantity.', i; end if;
    if q > avail then raise exception '% : only % left in Damaged items (others are on disposals waiting for approval).', (select code from public.items where id = x.item_id), trim_scale(greatest(avail, 0)); end if;
    insert into public.document_lines (doc_id, item_id, qty, unit_cost, amount, dmg_id, condition, remarks, sort)
    values (did, x.item_id, q, x.unit_cost, round(q * x.unit_cost, 2), x.id, 'Damaged', nullif(trim(ln ->> 'remarks'), ''), i);
  end loop;
  perform public._notify_approvers(wh, 'Disposal ' || d.doc_no || ' for approval',
    public._wh_code(wh) || ': ' || i || ' damaged item(s), ' || m || '. Prepared by ' || public._name() || '.', '#/damaged/dsp/' || did);
  return did;
end $$;

-- ---------- approve / reject a return or a disposal (IM Head or the warehouse's approver) ----------
create or replace function public.decide_return(p_id uuid, p_approve boolean, p_reason text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.documents; l public.document_lines; x public.damaged_items; link text;
begin
  select * into d from public.documents where id = p_id for update;
  if not found or d.doc_type not in ('RET', 'DSP') then raise exception 'Not found.'; end if;
  if not public.can_approve(d.warehouse_id) then raise exception 'Only the IM Head, or the Site Engineer / Plant GM of %, can approve.', public._wh_code(d.warehouse_id) using errcode = '42501'; end if;
  if d.status <> 'for_approval' then raise exception '% % is not waiting for approval.', d.doc_type, d.doc_no; end if;
  link := case when d.doc_type = 'RET' then '#/returns/' else '#/damaged/dsp/' end || d.id;
  if not p_approve then
    if coalesce(trim(p_reason), '') = '' then raise exception 'Give the reason for rejecting.'; end if;
    update public.documents set status = 'rejected', reject_reason = trim(p_reason), approved_by = auth.uid(), approved_at = now() where id = p_id;
    perform public._notify(array['admin', 'staff', 'warehouseman']::public.app_role[], d.warehouse_id, d.doc_type || ' ' || d.doc_no || ' rejected',
      'Rejected by ' || public._name() || ': ' || trim(p_reason), link);
    return;
  end if;
  for l in select * from public.document_lines where doc_id = d.id order by sort loop
    if d.doc_type = 'RET' then
      if l.orig_line_id is not null and public._returned(l.orig_line_id, d.id) + l.qty > (select qty from public.document_lines where id = l.orig_line_id) then
        raise exception '% : more than was issued would be returned. Edit the return.', (select code from public.items where id = l.item_id);
      end if;
      if l.condition = 'Damaged' then
        insert into public.damaged_items (warehouse_id, item_id, qty, qty_left, unit_cost, doc_id, line_id, source, reason, remarks)
        values (d.warehouse_id, l.item_id, l.qty, l.qty, l.unit_cost, d.id, l.id, 'return', 'Returned damaged from ' || d.issued_to, l.remarks);
      else
        perform public._stock_in(l.item_id, d.warehouse_id, l.qty, l.unit_cost, d.doc_date, d.id, 'RET', d.doc_no);
      end if;
    else
      select * into x from public.damaged_items where id = l.dmg_id for update;
      if x.qty_left < l.qty then raise exception '% : only % left in Damaged items. Edit the disposal.', (select code from public.items where id = l.item_id), trim_scale(x.qty_left); end if;
      update public.damaged_items set qty_left = qty_left - l.qty where id = x.id;
      if d.purpose = 'Back to stock (repaired)' then
        perform public._stock_in(l.item_id, d.warehouse_id, l.qty, l.unit_cost, d.doc_date, d.id, 'DSP', d.doc_no);
      end if;
    end if;
  end loop;
  update public.documents set status = 'posted', approved_by = auth.uid(), approved_at = now(), posted_by = auth.uid(), posted_at = now() where id = p_id;
  perform public._notify(array['admin', 'staff', 'warehouseman']::public.app_role[], d.warehouse_id, d.doc_type || ' ' || d.doc_no || ' approved',
    'Approved by ' || public._name() || case when d.doc_type = 'RET' then '. Good items are back in stock.' else '. ' || d.purpose || '.' end, link);
end $$;

create or replace function public.cancel_return(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.documents;
begin
  select * into d from public.documents where id = p_id for update;
  if not found or d.doc_type not in ('RET', 'DSP') then raise exception 'Not found.'; end if;
  if not public.can_work(d.warehouse_id) then raise exception 'You can''t cancel this.' using errcode = '42501'; end if;
  if d.status not in ('for_approval', 'rejected') then raise exception '% % is already approved: an admin can void it.', d.doc_type, d.doc_no; end if;
  update public.documents set status = 'cancelled' where id = p_id;
end $$;

revoke all on function public.save_return(jsonb), public.tag_damaged(jsonb), public.save_disposal(jsonb), public.decide_return(uuid, boolean, text), public.cancel_return(uuid) from public, anon;
grant execute on function public.save_return(jsonb), public.tag_damaged(jsonb), public.save_disposal(jsonb), public.decide_return(uuid, boolean, text), public.cancel_return(uuid) to authenticated;

-- ---------- void (admin) also covers returns, damaged tags and disposals ----------
create or replace function public.void_document(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.documents; l public.document_lines;
begin
  if not public.is_admin() then raise exception 'Only an admin can void a slip.' using errcode = '42501'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Enter the reason for voiding.'; end if;
  select * into d from public.documents where id = p_id for update;
  if not found then raise exception 'Slip not found.'; end if;
  if d.status = 'voided' then raise exception '% % is already voided.', d.doc_type, d.doc_no; end if;
  if d.doc_type not in ('RR', 'WS', 'MDR', 'TS', 'LP', 'RET', 'DMG', 'DSP') then raise exception 'This kind of document can''t be voided here.'; end if;
  if d.status not in ('posted', 'in_transit', 'received') then
    raise exception '% % is not released / approved yet: cancel it instead.', d.doc_type, d.doc_no;
  end if;
  if d.doc_type = 'RR' then
    if d.special and exists (select 1 from public.document_lines x where x.doc_id = d.id and
        (x.qty_released > 0 or exists (select 1 from public.document_lines y join public.documents yd on yd.id = y.doc_id
                                        where y.src_line_id = x.id and yd.status in ('for_approval', 'approved')))) then
      raise exception 'Items of % were already put on an MDR / TS. Void or cancel those first.', d.doc_no;
    end if;
    perform public._unpost(d.id, 'void');
    for l in select * from public.document_lines where doc_id = d.id loop
      if l.po_line_id is not null and l.qty > 0 then
        update public.po_lines set qty_received = greatest(qty_received - l.qty, 0) where id = l.po_line_id;
      end if;
    end loop;
  elsif d.doc_type in ('RET', 'DMG') then
    if exists (select 1 from public.damaged_items x where x.doc_id = d.id and (x.qty_left < x.qty or exists (
        select 1 from public.document_lines y join public.documents yd on yd.id = y.doc_id where y.dmg_id = x.id and yd.status in ('for_approval', 'posted', 'rejected')))) then
      raise exception 'Damaged items of % are on a disposal. Void or cancel the disposal first.', d.doc_no;
    end if;
    perform public._unpost(d.id, 'void');
    delete from public.damaged_items where doc_id = d.id;
  elsif d.doc_type = 'DSP' then
    perform public._unpost(d.id, 'void');
    for l in select * from public.document_lines where doc_id = d.id loop
      update public.damaged_items set qty_left = qty_left + l.qty where id = l.dmg_id;
    end loop;
  else
    perform public._unpost(d.id, 'void');
    if exists (select 1 from public.document_lines y join public.documents yd on yd.id = y.doc_id
               where yd.doc_type = 'RET' and yd.status in ('for_approval', 'posted')
                 and y.orig_line_id in (select id from public.document_lines where doc_id = d.id)) then
      raise exception 'Items of % were returned (Return / Backload). Void or cancel the return first.', d.doc_no;
    end if;
    for l in select * from public.document_lines where doc_id = d.id loop
      if l.rs_line_id is not null then update public.rs_lines set qty_served = greatest(qty_served - l.qty, 0) where id = l.rs_line_id; end if;
      if l.src_line_id is not null then update public.document_lines set qty_released = greatest(qty_released - l.qty, 0) where id = l.src_line_id; end if;
    end loop;
    delete from public.discrepancies where doc_id = d.id;
  end if;
  update public.documents set status = 'voided', void_reason = trim(p_reason), voided_by = auth.uid(), voided_at = now() where id = d.id;
  perform public._edit_log(d.id, 'void', trim(p_reason), jsonb_build_array('Voided (was ' || d.status || ')'));
  perform public._notify(array['admin']::public.app_role[], d.warehouse_id, d.doc_type || ' ' || d.doc_no || ' voided',
    'Voided by ' || public._name() || ': ' || trim(p_reason), '#/' || case d.doc_type when 'RR' then 'receiving/' when 'LP' then 'lp/' when 'RET' then 'returns/'
      when 'DMG' then 'damaged/dmg/' when 'DSP' then 'damaged/dsp/' else 'issue/' end || d.id);
end $$;
revoke all on function public.void_document(uuid, text) from public, anon;
grant execute on function public.void_document(uuid, text) to authenticated;

-- ---------- stock movement view: name returns, damaged tags and repairs ----------
create or replace view public.move_detail with (security_invoker = true) as
  select m.id, m.at, m.doc_date, m.item_id, m.warehouse_id, m.doc_id, m.doc_type, m.doc_no, m.qty, m.unit_cost, m.amount,
    case when m.doc_type = 'ADJ' then coalesce(d.purpose, 'Adjustment')
         when m.doc_type = 'RET' then 'Return from ' || coalesce(d.issued_to, '')
         when m.doc_type = 'DMG' then 'Damaged: ' || coalesce(d.purpose, '')
         when m.doc_type = 'DSP' then 'Repaired, back from damaged'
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
