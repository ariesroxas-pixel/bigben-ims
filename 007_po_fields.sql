-- 007: Purchase order form fields (same as the "Encode purchase order" form of the current CW app)
-- Run after 006. Safe to run once.

alter table public.purchase_orders
  add column if not exists business_unit text,
  add column if not exists category      text,
  add column if not exists terms         text;
alter table public.po_lines add column if not exists remarks text;

-- p.* is fixed when a view is made, so recreate it to pick up the new columns
drop view if exists public.po_summary;
create view public.po_summary with (security_invoker = true) as
  select p.*, coalesce(t.lines, 0) as lines, coalesce(t.amount, 0) as amount,
    case when p.is_cancelled then 'cancelled'
         when coalesce(t.received, 0) = 0 then 'pending'
         when t.open_lines = 0 then 'served'
         else 'partial' end as status
  from public.purchase_orders p
  left join (select po_id, count(*) lines, round(sum(qty * unit_cost), 2) amount, sum(qty_received) received,
                    count(*) filter (where qty_received < qty) open_lines
             from public.po_lines group by po_id) t on t.po_id = p.id;
grant select on public.po_summary to authenticated;

create or replace function public.save_po(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare pid uuid := nullif(p ->> 'id', '')::uuid; wh uuid := (p ->> 'warehouse_id')::uuid; o public.purchase_orders;
        ln jsonb; i int := 0; lid uuid; keep uuid[] := '{}';
begin
  if not public.can_work(wh) then raise exception 'You can''t encode POs for this warehouse.' using errcode = '42501'; end if;
  if coalesce(trim(p ->> 'po_no'), '') = '' then raise exception 'Enter the PO number.'; end if;
  if coalesce(trim(p ->> 'supplier'), '') = '' then raise exception 'Enter the supplier.'; end if;
  if jsonb_array_length(coalesce(p -> 'lines', '[]')) = 0 then raise exception 'Add at least one item.'; end if;
  if p ->> 'kind' = 'special' and nullif(p ->> 'project_id', '') is null then
    raise exception 'A Special PO needs the project it is for.';
  end if;
  if pid is null then
    insert into public.purchase_orders (po_no, kind, warehouse_id, project_id, rs_id, supplier, po_date, remarks, business_unit, category, terms)
    values (upper(trim(p ->> 'po_no')), coalesce(p ->> 'kind', 'stock')::public.po_kind, wh, nullif(p ->> 'project_id', '')::uuid,
            nullif(p ->> 'rs_id', '')::uuid, trim(p ->> 'supplier'), coalesce((p ->> 'po_date')::date, current_date),
            nullif(trim(p ->> 'remarks'), ''), nullif(trim(p ->> 'business_unit'), ''), nullif(trim(p ->> 'category'), ''),
            nullif(trim(p ->> 'terms'), ''))
    returning * into o;
  else
    select * into o from public.purchase_orders where id = pid for update;
    if not found or o.warehouse_id <> wh then raise exception 'PO not found.'; end if;
    if o.is_cancelled then raise exception 'This PO is cancelled.'; end if;
    update public.purchase_orders set po_no = upper(trim(p ->> 'po_no')), kind = coalesce(p ->> 'kind', 'stock')::public.po_kind,
      project_id = nullif(p ->> 'project_id', '')::uuid, rs_id = nullif(p ->> 'rs_id', '')::uuid,
      supplier = trim(p ->> 'supplier'), po_date = coalesce((p ->> 'po_date')::date, po_date),
      remarks = nullif(trim(p ->> 'remarks'), ''), business_unit = nullif(trim(p ->> 'business_unit'), ''),
      category = nullif(trim(p ->> 'category'), ''), terms = nullif(trim(p ->> 'terms'), '')
    where id = pid;
  end if;
  for ln in select * from jsonb_array_elements(p -> 'lines') loop
    i := i + 1;
    if not exists (select 1 from public.items where id = (ln ->> 'item_id')::uuid and status = 'active') then
      raise exception 'Line %: every PO item needs an item code from the item master.', i;
    end if;
    lid := nullif(ln ->> 'id', '')::uuid;
    if lid is not null and exists (select 1 from public.po_lines where id = lid and po_id = o.id) then
      if (select qty_received from public.po_lines where id = lid) > (ln ->> 'qty')::numeric then
        raise exception 'Line %: quantity can''t be less than what was already received.', i;
      end if;
      update public.po_lines set item_id = case when qty_received > 0 then item_id else (ln ->> 'item_id')::uuid end,
        qty = (ln ->> 'qty')::numeric, unit_cost = coalesce((ln ->> 'unit_cost')::numeric, 0),
        rs_line_id = nullif(ln ->> 'rs_line_id', '')::uuid, remarks = nullif(trim(ln ->> 'remarks'), ''), sort = i
      where id = lid;
    else
      insert into public.po_lines (po_id, item_id, rs_line_id, qty, unit_cost, remarks, sort)
      values (o.id, (ln ->> 'item_id')::uuid, nullif(ln ->> 'rs_line_id', '')::uuid, (ln ->> 'qty')::numeric,
              coalesce((ln ->> 'unit_cost')::numeric, 0), nullif(trim(ln ->> 'remarks'), ''), i)
      returning id into lid;
    end if;
    keep := keep || lid;
  end loop;
  if exists (select 1 from public.po_lines where po_id = o.id and not (id = any (keep)) and qty_received > 0) then
    raise exception 'A line that was already received can''t be removed.';
  end if;
  delete from public.po_lines where po_id = o.id and not (id = any (keep));
  return o.id;
end $$;
revoke all on function public.save_po(jsonb) from public, anon;
grant execute on function public.save_po(jsonb) to authenticated;

-- Receive delivery without an encoded PO (same as the current CW app): the PO is created from the delivery itself.
-- p: { warehouse_id, po_no, rs_no, doc_date, supplier, dr_no, received_by, inspected_by, requestor, approver, plate_no, remarks,
--      lines: [{item_id, qty_delivered, status, qty_accepted, unit_cost, remarks}] }
create or replace function public.receive_delivery(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare wh uuid := (p ->> 'warehouse_id')::uuid; r public.requisitions; poid uuid; ln jsonb; lines jsonb := '[]'; rl uuid;
        rlines jsonb := '[]'; plid uuid; i int := 0;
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
  poid := public.save_po(jsonb_build_object('warehouse_id', wh, 'po_no', p ->> 'po_no', 'kind', 'stock', 'supplier', p ->> 'supplier',
            'po_date', p ->> 'doc_date', 'rs_id', r.id, 'project_id', r.project_id,
            'remarks', 'Encoded from delivery', 'lines', lines));
  -- map each delivery line to the PO line just made (same order)
  for ln in select * from jsonb_array_elements(coalesce(p -> 'lines', '[]')) loop
    continue when coalesce(nullif(ln ->> 'qty_delivered', '')::numeric, 0) <= 0;
    i := i + 1;
    select id into plid from public.po_lines where po_id = poid and sort = i;
    rlines := rlines || (ln || jsonb_build_object('po_line_id', plid));
  end loop;
  return public.receive_po((p - 'lines') || jsonb_build_object('po_id', poid, 'lines', rlines));
end $$;
revoke all on function public.receive_delivery(jsonb) from public, anon;
grant execute on function public.receive_delivery(jsonb) to authenticated;
