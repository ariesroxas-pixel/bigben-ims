-- 021: one item of a slip can be returned on two lines (part Good, part Damaged) as long as the total is within what was issued (D60).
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
      -- the slip's line for this item that still has something to return (an item can be split into Good and Damaged lines)
      select * into ol from public.document_lines x where x.doc_id = o.id and x.item_id = (ln ->> 'item_id')::uuid
        order by (x.qty - public._returned(x.id, did) - (select coalesce(sum(y.qty), 0) from public.document_lines y where y.doc_id = did and y.orig_line_id = x.id)) <= 0, x.sort limit 1;
      if ol.id is null then raise exception '% was not issued on % %.', (select code from public.items where id = (ln ->> 'item_id')::uuid), o.doc_type, o.doc_no; end if;
      left_ := ol.qty - public._returned(ol.id, did) - (select coalesce(sum(y.qty), 0) from public.document_lines y where y.doc_id = did and y.orig_line_id = ol.id);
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
      if l.orig_line_id is not null and public._returned(l.orig_line_id, d.id) + (select sum(y.qty) from public.document_lines y where y.doc_id = d.id and y.orig_line_id = l.orig_line_id) > (select qty from public.document_lines where id = l.orig_line_id) then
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
