-- 023: approving a WS / MDR / TS also releases it (stock goes out at approval), as asked on 16 Dec 2026:
-- once the IM Head / approver approves, the withdrawal slip is out and can be printed. Special PO slips keep their own release step.
create or replace function public._release_issue(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.documents; l public.document_lines; amt numeric; s public.document_lines;
begin
  select * into d from public.documents where id = p_id for update;
  if not found or d.doc_type not in ('WS', 'MDR', 'TS') then raise exception 'Slip not found.'; end if;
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
revoke all on function public._release_issue(uuid) from public, anon, authenticated;

create or replace function public.release_issue(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.documents;
begin
  select * into d from public.documents where id = p_id;
  if not found or d.doc_type not in ('WS', 'MDR', 'TS') then raise exception 'Slip not found.'; end if;
  if not public.can_work(d.warehouse_id) then raise exception 'Only the warehouse staff of % can release.', public._wh_code(d.warehouse_id) using errcode = '42501'; end if;
  perform public._release_issue(p_id);
end $$;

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
    if not d.special then
      perform public._release_issue(p_id);
    end if;
    perform public._notify(array['admin', 'staff', 'warehouseman']::public.app_role[], d.warehouse_id, d.doc_type || ' ' || d.doc_no || ' approved',
      'Approved by ' || public._name() || case when d.special then '. Ready to release.' else '. Released: print the slip.' end, '#/issue/' || d.id);
  else
    if coalesce(trim(p_reason), '') = '' then raise exception 'Give the reason for rejecting.'; end if;
    update public.documents set status = 'rejected', reject_reason = trim(p_reason), approved_by = auth.uid(), approved_at = now() where id = p_id;
    perform public._notify(array['admin', 'staff', 'warehouseman']::public.app_role[], d.warehouse_id, d.doc_type || ' ' || d.doc_no || ' rejected',
      'Rejected by ' || public._name() || ': ' || trim(p_reason), '#/issue/' || d.id);
  end if;
end $$;
revoke all on function public.release_issue(uuid), public.decide_issue(uuid, boolean, text) from public, anon;
grant execute on function public.release_issue(uuid), public.decide_issue(uuid, boolean, text) to authenticated;
