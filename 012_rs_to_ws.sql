-- 012: RS -> WS. Every open RS of the warehouse is listed on the WS / MDR / TS form; picking one loads its
-- items (remaining quantity) and its project. Quantities already on slips that are waiting for approval or release
-- are reserved, so the same RS balance can't be put on two slips.

-- Quantity of an RS line on other slips not yet released (for approval / approved).
create or replace function public._rs_line_pending(p_line uuid, p_except uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(dl.qty), 0) from public.document_lines dl join public.documents d on d.id = dl.doc_id
  where dl.rs_line_id = p_line and d.status in ('for_approval', 'approved') and d.id is distinct from p_except;
$$;
revoke all on function public._rs_line_pending(uuid, uuid) from public, anon, authenticated;

-- Open RS of a warehouse with what can still be put on a slip.
-- Returns [{id, rs_no, rs_date, project_id, delivery_location, picked_up_by, lines:[{id, item_id, qty, served, pending, available}]}]
create or replace function public.rs_open_for_issue(p_wh uuid, p_doc uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.can_access_warehouse(p_wh) then raise exception 'No access to this warehouse.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(x order by x ->> 'rs_date' desc, x ->> 'rs_no' desc) from (
      select jsonb_build_object('id', r.id, 'rs_no', r.rs_no, 'rs_date', r.rs_date, 'project_id', r.project_id,
               'delivery_location', r.delivery_location, 'picked_up_by', r.picked_up_by, 'lines', l.lines) x
      from public.requisitions r
      join lateral (
        select jsonb_agg(jsonb_build_object('id', rl.id, 'item_id', rl.item_id, 'qty', rl.qty, 'served', rl.qty_served,
                 'pending', pd.q, 'available', greatest(rl.qty - rl.qty_served - pd.q, 0)) order by rl.sort) lines,
               sum(greatest(rl.qty - rl.qty_served - pd.q, 0)) avail
        from public.rs_lines rl, lateral (select public._rs_line_pending(rl.id, p_doc) q) pd
        where rl.rs_id = r.id) l on true
      where r.warehouse_id = p_wh and not r.is_cancelled and l.avail > 0) s), '[]'::jsonb);
end $$;
revoke all on function public.rs_open_for_issue(uuid, uuid) from public, anon;
grant execute on function public.rs_open_for_issue(uuid, uuid) to authenticated;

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
      have := rl.qty - rl.qty_served - public._rs_line_pending(rl.id, did);
      if (ln ->> 'qty')::numeric > have then
        raise exception '% : only % left to serve on RS % (the rest is already on slips waiting for approval or release).', (select code from public.items where id = rl.item_id), greatest(have, 0), rs.rs_no;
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
