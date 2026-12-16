-- 017 (CW batch 4b, D57): void and correct posted slips with a reason (as in the CW app), WS fields,
-- RS close line / cancel with reason, destinations list.
-- Void (admin): the slip stays on record, marked VOIDED with the reason; its stock is taken back exactly
-- (FIFO layers restored), RS served / PO received / Special PO released are put back.
-- Correct (warehouse staff and admin): details, and for RR / WS the lines; stock and FIFO costs are redone,
-- the number stays, and each correction is kept in the edit history with the reason.
-- Run after 016. Before it, once: alter type public.doc_status add value if not exists 'voided';
-- Safe to run more than once.

alter type public.doc_status add value if not exists 'voided';

alter table public.documents
  add column if not exists void_reason text,
  add column if not exists voided_by   uuid references public.profiles (id),
  add column if not exists voided_at   timestamptz,
  add column if not exists edit_count  int not null default 0;
alter table public.requisitions
  add column if not exists cancel_reason text,
  add column if not exists cancelled_by  uuid references public.profiles (id),
  add column if not exists cancelled_at  timestamptz;
alter table public.rs_lines
  add column if not exists closed     boolean not null default false,
  add column if not exists close_note text,
  add column if not exists closed_by  uuid references public.profiles (id),
  add column if not exists closed_at  timestamptz;

-- edit history (corrections and voids) of posted slips
create table if not exists public.doc_edits (
  id       bigserial primary key,
  doc_id   uuid not null references public.documents (id),
  at       timestamptz not null default now(),
  by_user  uuid references public.profiles (id) default auth.uid(),
  by_name  text,
  kind     text not null check (kind in ('edit', 'void')),
  reason   text not null,
  changes  jsonb not null default '[]'
);
create index if not exists doc_edits_doc_idx on public.doc_edits (doc_id);
alter table public.doc_edits enable row level security;
drop policy if exists doc_edits_read on public.doc_edits;
create policy doc_edits_read on public.doc_edits for select to authenticated
  using (exists (select 1 from public.documents d where d.id = doc_id and (public.can_access_warehouse(d.warehouse_id) or public.can_access_warehouse(d.to_warehouse_id))));
grant select on public.doc_edits to authenticated;

-- Special PO lines: a voided delivery shows as Voided
create or replace view public.special_lines with (security_invoker = true) as
  select l.id, l.doc_id, d.doc_no as rr_no, d.doc_date, d.warehouse_id, d.supplier, d.dr_no, d.si_no, d.plate_no,
         d.received_by, d.inspected_by, d.requestor, d.approver, d.remarks as doc_remarks, d.project_id, d.business_unit,
         d.category_id, o.po_no, o.id as po_id, r.rs_no, d.status as doc_status,
         l.item_id, l.qty_delivered, l.receive_status, l.qty as qty_accepted, coalesce(l.qty_delivered, l.qty) - l.qty as qty_rejected,
         l.unit_cost, l.amount, l.remarks, l.qty_released, l.qty - l.qty_released as balance,
         (select coalesce(sum(x.qty), 0) from public.document_lines x join public.documents xd on xd.id = x.doc_id
          where x.src_line_id = l.id and xd.status in ('for_approval', 'approved')) as pending,
         case when d.status in ('cancelled', 'voided') then 'Voided' when l.qty <= 0 then 'Rejected' when l.qty - l.qty_released <= 0 then 'Released'
              when l.qty_released > 0 then 'Partially released' else 'Pending release' end as status
  from public.document_lines l
  join public.documents d on d.id = l.doc_id and d.doc_type = 'RR' and d.special
  left join public.purchase_orders o on o.id = d.po_id
  left join public.requisitions r on r.id = d.rs_id;
grant select on public.special_lines to authenticated;

-- RS status: a closed line counts as done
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

-- open RS for the WS form: closed lines are left out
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
                 'pending', pd.q, 'available', case when rl.closed then 0 else greatest(rl.qty - rl.qty_served - pd.q, 0) end) order by rl.sort) lines,
               sum(case when rl.closed then 0 else greatest(rl.qty - rl.qty_served - pd.q, 0) end) avail
        from public.rs_lines rl, lateral (select public._rs_line_pending(rl.id, p_doc) q) pd
        where rl.rs_id = r.id) l on true
      where r.warehouse_id = p_wh and not r.is_cancelled and l.avail > 0) s), '[]'::jsonb);
end $$;

-- ---------- take back the stock of a slip (void / correction) ----------
-- Every stock move of the slip is undone: stock that went out goes back to the same FIFO layer;
-- stock that came in is removed, which needs its layer untouched (nothing issued from it yet).
create or replace function public._unpost(p_doc uuid, p_what text) returns void
language plpgsql security definer set search_path = '' as $$
declare m record; ly public.fifo_layers;
begin
  -- what came in first: refuse if any of it was already issued
  for m in select * from public.stock_moves where doc_id = p_doc and qty > 0 order by id loop
    select * into ly from public.fifo_layers where id = m.layer_id for update;
    if ly.qty_left < ly.qty_in or exists (select 1 from public.stock_moves x where x.layer_id = ly.id and x.id <> m.id) then
      raise exception '% %: % of the % % from % were already issued from %. Void those slips first, or correct the difference with an adjustment.',
        (select code from public.items where id = m.item_id), (select description from public.items where id = m.item_id),
        trim_scale(ly.qty_in - ly.qty_left), trim_scale(ly.qty_in), (select uom from public.items where id = m.item_id), m.doc_no, public._wh_code(m.warehouse_id);
    end if;
  end loop;
  for m in select * from public.stock_moves where doc_id = p_doc order by id desc loop
    if m.qty < 0 then
      update public.fifo_layers set qty_left = qty_left - m.qty where id = m.layer_id;
      delete from public.stock_moves where id = m.id;
    else
      delete from public.stock_moves where id = m.id;
      delete from public.fifo_layers where id = m.layer_id;
    end if;
  end loop;
end $$;
revoke all on function public._unpost(uuid, text) from public, anon, authenticated;

create or replace function public._edit_log(p_doc uuid, p_kind text, p_reason text, p_changes jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.doc_edits (doc_id, by_user, by_name, kind, reason, changes) values (p_doc, auth.uid(), public._name(), p_kind, p_reason, p_changes);
  update public.documents set edit_count = edit_count + case when p_kind = 'edit' then 1 else 0 end where id = p_doc;
$$;
revoke all on function public._edit_log(uuid, text, text, jsonb) from public, anon, authenticated;

-- ---------- void (admin, with reason) ----------
create or replace function public.void_document(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.documents; l public.document_lines;
begin
  if not public.is_admin() then raise exception 'Only an admin can void a slip.' using errcode = '42501'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Enter the reason for voiding.'; end if;
  select * into d from public.documents where id = p_id for update;
  if not found then raise exception 'Slip not found.'; end if;
  if d.status = 'voided' then raise exception '% % is already voided.', d.doc_type, d.doc_no; end if;
  if d.doc_type not in ('RR', 'WS', 'MDR', 'TS', 'LP') then raise exception 'This kind of document can''t be voided here.'; end if;
  if d.status not in ('posted', 'in_transit', 'received') then
    raise exception '% % is not released yet: cancel it instead.', d.doc_type, d.doc_no;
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
  else
    perform public._unpost(d.id, 'void');
    for l in select * from public.document_lines where doc_id = d.id loop
      if l.rs_line_id is not null then update public.rs_lines set qty_served = greatest(qty_served - l.qty, 0) where id = l.rs_line_id; end if;
      if l.src_line_id is not null then update public.document_lines set qty_released = greatest(qty_released - l.qty, 0) where id = l.src_line_id; end if;
    end loop;
    delete from public.discrepancies where doc_id = d.id;
  end if;
  update public.documents set status = 'voided', void_reason = trim(p_reason), voided_by = auth.uid(), voided_at = now() where id = d.id;
  perform public._edit_log(d.id, 'void', trim(p_reason), jsonb_build_array('Voided (was ' || d.status || ')'));
  perform public._notify(array['admin']::public.app_role[], d.warehouse_id, d.doc_type || ' ' || d.doc_no || ' voided',
    'Voided by ' || public._name() || ': ' || trim(p_reason), '#/' || case when d.doc_type = 'RR' then 'receiving/' when d.doc_type = 'LP' then 'lp/' else 'issue/' end || d.id);
end $$;
revoke all on function public.void_document(uuid, text) from public, anon;
grant execute on function public.void_document(uuid, text) to authenticated;

-- ---------- correct a posted slip (with reason) ----------
-- p: {doc_id, reason, header:{field: value, ...}, lines?: [...]}
--   RR lines:  [{line_id, qty_delivered, status, qty_accepted, unit_cost, remarks}]   (every line of the RR)
--   WS / MDR / TS (stock) lines: [{line_id?, item_id, qty, remarks}]                  (the new list; not after it was received)
--   MDR / TS (Special PO) lines: [{line_id, remarks}]                                 (details only)
create or replace function public.correct_document(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d public.documents; nd public.documents; f text; ov text; nv text; changes jsonb := '[]'; ln jsonb; l public.document_lines;
        pl public.po_lines; rl public.rs_lines; dq numeric; aq numeric; uc numeric; st text; amt numeric; i int := 0; have numeric;
        reason text := trim(coalesce(p ->> 'reason', '')); hdr jsonb := coalesce(p -> 'header', '{}'); dt date; old_lines jsonb;
        allowed text[]; old_rs jsonb;
begin
  select * into d from public.documents where id = (p ->> 'doc_id')::uuid for update;
  if not found then raise exception 'Slip not found.'; end if;
  if not (public.is_admin() or public.can_work(d.warehouse_id)) then raise exception 'You can''t correct slips of %.', public._wh_code(d.warehouse_id) using errcode = '42501'; end if;
  if reason = '' then raise exception 'Enter the reason for the correction.'; end if;
  if d.status = 'voided' then raise exception '% % is voided and can''t be corrected.', d.doc_type, d.doc_no; end if;
  if d.doc_type not in ('RR', 'WS', 'MDR', 'TS', 'LP') or d.status not in ('posted', 'in_transit', 'received') then
    raise exception 'Only a posted / released slip is corrected here.';
  end if;
  allowed := case d.doc_type
    when 'RR' then array['doc_date', 'supplier', 'dr_no', 'si_no', 'plate_no', 'requestor', 'approver', 'received_by', 'inspected_by', 'delivered_by', 'remarks', 'business_unit']
    when 'LP' then array['doc_date', 'supplier', 'si_no', 'purchased_by', 'remarks', 'project_id']
    else array['doc_date', 'doc_time', 'issued_to', 'business_unit', 'ref_type', 'ref_no', 'plate_no', 'released_by', 'delivered_by', 'received_by', 'approved_name', 'from_text', 'remarks', 'project_id'] end;
  -- header fields
  for f in select jsonb_object_keys(hdr) loop
    if not f = any(allowed) then raise exception 'The field % can''t be corrected on a %.', f, d.doc_type; end if;
    execute format('select ($1).%I::text', f) using d into ov;
    nv := nullif(trim(hdr ->> f), '');
    if f in ('dr_no', 'si_no', 'plate_no', 'ref_no', 'business_unit', 'ref_type') then nv := upper(nv); end if;
    if coalesce(ov, '') is distinct from coalesce(nv, '') and not (f = 'doc_time' and left(coalesce(ov, ''), 5) = left(coalesce(nv, ''), 5)) then
      if f = 'doc_date' then
        if nv is null then raise exception 'The date is needed.'; end if;
        if nv::date > current_date then raise exception 'The date can''t be in the future.'; end if;
      end if;
      execute format('update public.documents set %I = cast($1 as %s) where id = $2', f,
        (select format_type(a.atttypid, a.atttypmod) from pg_catalog.pg_attribute a where a.attrelid = 'public.documents'::regclass and a.attname = f))
        using nv, d.id;
      changes := changes || to_jsonb(f || ': “' || coalesce(case when f = 'project_id' then (select name from public.projects where id = ov::uuid) else ov end, '') || '” → “'
                 || coalesce(case when f = 'project_id' then (select name from public.projects where id = nv::uuid) else nv end, '') || '”');
    end if;
  end loop;
  select * into nd from public.documents where id = d.id;
  dt := nd.doc_date;
  -- a new date moves the stock moves (and the cost layers made by this slip) to it
  if dt <> d.doc_date then
    update public.stock_moves set doc_date = dt where doc_id = d.id and warehouse_id = d.warehouse_id;
    update public.fifo_layers set layer_date = dt where doc_id = d.id and warehouse_id = d.warehouse_id;
  end if;

  -- lines
  if p -> 'lines' is not null then
    select jsonb_agg(jsonb_build_object('code', it.code, 'qty', x.qty, 'unit_cost', x.unit_cost, 'remarks', x.remarks) order by x.sort) into old_lines
    from public.document_lines x join public.items it on it.id = x.item_id where x.doc_id = d.id;
    if d.doc_type = 'RR' then
      if d.special then
        null;  -- checked per line below (can't go under what was released)
      else
        perform public._unpost(d.id, 'edit');
      end if;
      for l in select * from public.document_lines where doc_id = d.id order by sort for update loop
        select x into ln from jsonb_array_elements(p -> 'lines') x where x ->> 'line_id' = l.id::text;
        if ln is null then raise exception 'Every line of the RR is needed in a correction (set a line to Rejected instead of removing it).'; end if;
        dq := coalesce(nullif(ln ->> 'qty_delivered', '')::numeric, 0);
        if dq <= 0 then raise exception 'Enter the qty delivered for every line.'; end if;
        st := coalesce(nullif(ln ->> 'status', ''), 'Accepted');
        if st not in ('Accepted', 'Partially Accepted', 'Rejected') then raise exception 'Unknown status %.', st; end if;
        aq := case st when 'Accepted' then dq when 'Rejected' then 0 else coalesce(nullif(ln ->> 'qty_accepted', '')::numeric, 0) end;
        if st = 'Partially Accepted' and (aq <= 0 or aq >= dq) then
          raise exception '% : for Partially Accepted, the qty accepted must be more than 0 and less than the qty delivered.', (select code from public.items where id = l.item_id);
        end if;
        uc := coalesce(nullif(ln ->> 'unit_cost', '')::numeric, l.unit_cost);
        if uc < 0 then raise exception 'Unit price can''t be negative.'; end if;
        if d.special then
          have := l.qty_released + (select coalesce(sum(y.qty), 0) from public.document_lines y join public.documents yd on yd.id = y.doc_id
                                     where y.src_line_id = l.id and yd.status in ('for_approval', 'approved'));
          if aq < have then raise exception '% : % already released or on MDR / TS; the qty accepted can''t go below it.', (select code from public.items where id = l.item_id), trim_scale(have); end if;
          if uc <> l.unit_cost and l.qty_released > 0 then raise exception '% : items were already released at % ; the price can''t change now.', (select code from public.items where id = l.item_id), l.unit_cost; end if;
        end if;
        if l.po_line_id is not null then
          select * into pl from public.po_lines where id = l.po_line_id for update;
          if pl.qty_received - l.qty + aq > pl.qty then
            raise exception '% : the PO has only % (ordered %, received elsewhere %).', (select code from public.items where id = l.item_id), trim_scale(pl.qty - (pl.qty_received - l.qty)), trim_scale(pl.qty), trim_scale(pl.qty_received - l.qty);
          end if;
          update public.po_lines set qty_received = qty_received - l.qty + aq where id = pl.id;
        end if;
        update public.document_lines set qty = aq, qty_delivered = dq, receive_status = st, unit_cost = uc, amount = round(aq * uc, 2),
          remarks = nullif(trim(ln ->> 'remarks'), '') where id = l.id;
        if not d.special and aq > 0 then
          perform public._stock_in(l.item_id, d.warehouse_id, aq, uc, dt, d.id, 'RR', d.doc_no);
        end if;
      end loop;
    elsif d.special then
      for ln in select * from jsonb_array_elements(p -> 'lines') loop
        update public.document_lines set remarks = nullif(trim(ln ->> 'remarks'), '') where id = (ln ->> 'line_id')::uuid and doc_id = d.id;
      end loop;
    elsif d.doc_type = 'LP' then
      raise exception 'Local purchase lines can''t be corrected; void it and record it again.';
    else
      if d.status = 'received' then raise exception '% % was already received by %. Correct the details only, or void it.', d.doc_type, d.doc_no, public._wh_code(d.to_warehouse_id); end if;
      if jsonb_array_length(p -> 'lines') = 0 then raise exception 'Keep at least one item, or void the slip.'; end if;
      perform public._unpost(d.id, 'edit');
      for l in select * from public.document_lines where doc_id = d.id loop
        if l.rs_line_id is not null then update public.rs_lines set qty_served = greatest(qty_served - l.qty, 0) where id = l.rs_line_id; end if;
      end loop;
      select jsonb_agg(jsonb_build_object('id', id, 'rs_line_id', rs_line_id, 'item_id', item_id)) into old_rs
        from public.document_lines where doc_id = d.id;
      delete from public.document_lines where doc_id = d.id;
      for ln in select * from jsonb_array_elements(p -> 'lines') loop
        i := i + 1;
        if coalesce(nullif(ln ->> 'qty', '')::numeric, 0) <= 0 then raise exception 'Line %: enter a quantity.', i; end if;
        rl := null;
        select r.* into rl from jsonb_array_elements(old_rs) o join public.rs_lines r on r.id = (o ->> 'rs_line_id')::uuid
         where o ->> 'id' = ln ->> 'line_id' and o ->> 'item_id' = ln ->> 'item_id';
        if rl.id is not null then
          if rl.closed then raise exception '% : that RS line is closed.', (select code from public.items where id = rl.item_id); end if;
          have := rl.qty - rl.qty_served - public._rs_line_pending(rl.id, d.id);
          if (ln ->> 'qty')::numeric > have then
            raise exception '% : only % left to serve on the RS.', (select code from public.items where id = rl.item_id), trim_scale(greatest(have, 0));
          end if;
        end if;
        amt := public._stock_out((ln ->> 'item_id')::uuid, d.warehouse_id, (ln ->> 'qty')::numeric, dt, d.id, d.doc_type, d.doc_no);
        insert into public.document_lines (doc_id, item_id, qty, unit_cost, amount, rs_line_id, remarks, sort)
        values (d.id, (ln ->> 'item_id')::uuid, (ln ->> 'qty')::numeric, round(amt / (ln ->> 'qty')::numeric, 4), amt, rl.id, nullif(trim(ln ->> 'remarks'), ''), i);
        if rl.id is not null then update public.rs_lines set qty_served = qty_served + (ln ->> 'qty')::numeric where id = rl.id; end if;
      end loop;
    end if;
    if old_lines is distinct from (select jsonb_agg(jsonb_build_object('code', it.code, 'qty', x.qty, 'unit_cost', x.unit_cost, 'remarks', x.remarks) order by x.sort)
                                   from public.document_lines x join public.items it on it.id = x.item_id where x.doc_id = d.id) then
      if (select string_agg(it.code || ' ' || trim_scale(x.qty)::text, ', ' order by x.sort) from public.document_lines x join public.items it on it.id = x.item_id where x.doc_id = d.id)
         = (select string_agg((e ->> 'code') || ' ' || trim_scale((e ->> 'qty')::numeric)::text, ', ') from jsonb_array_elements(old_lines) e) then
        changes := changes || to_jsonb('Item remarks: ' || coalesce((select string_agg(it.code || ' “' || coalesce(x.remarks, '') || '”', ', ' order by x.sort)
                   from public.document_lines x join public.items it on it.id = x.item_id where x.doc_id = d.id), ''));
      else
      changes := changes || to_jsonb('Items: ' || (select string_agg(it.code || ' ' || trim_scale(x.qty)::text, ', ' order by x.sort)
                   from public.document_lines x join public.items it on it.id = x.item_id where x.doc_id = d.id)
                 || ' (was ' || (select string_agg((e ->> 'code') || ' ' || trim_scale((e ->> 'qty')::numeric)::text, ', ') from jsonb_array_elements(old_lines) e) || ')');
      end if;
    end if;
  end if;
  if jsonb_array_length(changes) = 0 then raise exception 'Nothing was changed.'; end if;
  perform public._edit_log(d.id, 'edit', reason, changes);
  return changes;
end $$;
revoke all on function public.correct_document(jsonb) from public, anon;
grant execute on function public.correct_document(jsonb) to authenticated;

-- ---------- RS: close a line (admin, with note), cancel the RS (admin, with reason) ----------
create or replace function public.close_rs_line(p_line uuid, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare rl public.rs_lines; r public.requisitions;
begin
  if not public.is_admin() then raise exception 'Only an admin can close a requisition line.' using errcode = '42501'; end if;
  select * into rl from public.rs_lines where id = p_line for update;
  if not found then raise exception 'RS line not found.'; end if;
  select * into r from public.requisitions where id = rl.rs_id;
  if r.is_cancelled then raise exception 'RS % is cancelled.', r.rs_no; end if;
  if rl.closed then raise exception 'That line is already closed.'; end if;
  if rl.qty_served >= rl.qty then raise exception 'That line is fully served.'; end if;
  if public._rs_line_pending(rl.id, null) > 0 then raise exception 'That line is on a slip waiting for approval or release. Cancel or release the slip first.'; end if;
  update public.rs_lines set closed = true, close_note = nullif(trim(p_note), ''), closed_by = auth.uid(), closed_at = now() where id = p_line;
end $$;
create or replace function public.reopen_rs_line(p_line uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Only an admin can reopen a requisition line.' using errcode = '42501'; end if;
  update public.rs_lines set closed = false, close_note = null, closed_by = null, closed_at = null where id = p_line;
end $$;
drop function if exists public.cancel_rs(uuid);
create or replace function public.cancel_rs(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.requisitions;
begin
  select * into r from public.requisitions where id = p_id for update;
  if not found then raise exception 'RS not found.'; end if;
  if not public.is_admin() then raise exception 'Only an admin can cancel a requisition slip.' using errcode = '42501'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Enter the reason for cancelling.'; end if;
  if r.is_cancelled then raise exception 'RS % is already cancelled.', r.rs_no; end if;
  if exists (select 1 from public.rs_lines where rs_id = p_id and qty_served > coalesce(prior_qty, 0)) then
    raise exception 'Items were already released on this RS. Close its open lines instead.';
  end if;
  if exists (select 1 from public.rs_lines l where l.rs_id = p_id and public._rs_line_pending(l.id, null) > 0) then
    raise exception 'This RS is on a slip waiting for approval or release. Cancel that slip first.';
  end if;
  update public.requisitions set is_cancelled = true, cancel_reason = trim(p_reason), cancelled_by = auth.uid(), cancelled_at = now() where id = p_id;
end $$;
revoke all on function public.close_rs_line(uuid, text), public.reopen_rs_line(uuid), public.cancel_rs(uuid, text) from public, anon;
grant execute on function public.close_rs_line(uuid, text), public.reopen_rs_line(uuid), public.cancel_rs(uuid, text) to authenticated;

-- ---------- receiving warehouses / departments list (WS "Receiving warehouse / department", + add new) ----------
create or replace function public.add_destination(p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare n text := upper(regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g')); cur jsonb;
begin
  if public.me_role() not in ('admin', 'staff', 'warehouseman') then raise exception 'You can''t add to the list.' using errcode = '42501'; end if;
  if n = '' then raise exception 'Type the name.'; end if;
  select coalesce(data -> 'destinations', '[]') into cur from public.app_settings where id = 1;
  if not cur ? n then
    update public.app_settings set data = jsonb_set(data, '{destinations}', cur || to_jsonb(n)), updated_at = now() where id = 1;
    cur := cur || to_jsonb(n);
  end if;
  return cur;
end $$;
revoke all on function public.add_destination(text) from public, anon;
grant execute on function public.add_destination(text) to authenticated;

-- a closed RS line can't be put on a new slip
create or replace function public._rs_line_open_chk() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.rs_line_id is not null and exists (select 1 from public.rs_lines where id = new.rs_line_id and closed) then
    raise exception '% : that RS line was closed by the admin.', (select code from public.items where id = new.item_id);
  end if;
  return new;
end $$;
drop trigger if exists document_lines_rs_open on public.document_lines;
create trigger document_lines_rs_open before insert on public.document_lines for each row execute function public._rs_line_open_chk();
