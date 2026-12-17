-- 028: notes additions, batch B, on the CW records.
--  * WS approval before release (D19 / D38): in plants and project sites a new withdrawal slip waits for
--    the IM Head, the warehouse's admin or a person ticked "WS approver" (Project Engineer, Plant GM).
--    The receiving warehouse can't receive a slip that is still waiting or was rejected.
--  * Item requests: staff ask for a new item; only the IM Head approves it and gives the item code.
--  * Local purchase: receiving reports tagged as local purchase; the IM Head reviews them.
--  * Alerts for the bell: waiting slips, not received after 1 day / overdue after 3, open discrepancies,
--    slips waiting for approval, item requests, local purchases to review, adjustments to approve.
-- Decisions are made only through the functions below; the guard trigger keeps a plain save from changing them.

-- ---------------------------------------------------------------- settings
alter table public.warehouses add column if not exists ws_approval boolean;

create or replace function public.fs_ws_approval_on(p_code text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(w.ws_approval, w.type <> 'central') from public.warehouses w where w.code = p_code
$$;

create or replace function public.fs_is_ws_approver(p_code text)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.fs_main_admin() or (public.fs_has_wh(p_code) and (
    coalesce(public.fs_me()->>'role', '') = 'admin' or coalesce((public.fs_me()->>'wsApprover')::boolean, false)))
$$;

create or replace function public.fs_wh_flags(p_code text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.fs_has_wh(p_code) then raise exception 'permission denied' using errcode = '42501'; end if;
  return jsonb_build_object('wsApproval', public.fs_ws_approval_on(p_code), 'canApprove', public.fs_is_ws_approver(p_code),
    'mainAdmin', public.fs_main_admin(), 'type', (select w.type from public.warehouses w where w.code = p_code));
end $$;

create or replace function public.fs_set_ws_approval(p_code text, p_on boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not public.fs_main_admin() then raise exception 'permission denied: only the IM Head can change this' using errcode = '42501'; end if;
  update public.warehouses set ws_approval = p_on where code = p_code;
  return p_on;
end $$;

-- ---------------------------------------------------------------- guard
create or replace function public._fs_guard_notes()
returns trigger language plpgsql set search_path = '' as $$
declare deciding boolean := coalesce(current_setting('bb.fs_decide', true), '') = '1'; wh text := public.fs_wh_of(new.path);
begin
  -- a save of an existing record comes through the insert trigger first (insert … on conflict update): leave it to the update pass
  if tg_op = 'INSERT' and exists (select 1 from public.fs_docs x where x.path = new.path) then return new; end if;
  -- withdrawal slips: approval
  if new.col like 'wh/%/issuances' and not deciding then
    if tg_op = 'INSERT' then
      new.data := new.data - 'approval';
      if public.fs_ws_approval_on(wh) then
        new.data := new.data || jsonb_build_object('approval', jsonb_build_object('status', 'Pending', 'at', public._fs_now()));
      end if;
    elsif old.data->'approval' is distinct from new.data->'approval' then
      new.data := case when old.data ? 'approval' then new.data || jsonb_build_object('approval', old.data->'approval') else new.data - 'approval' end;
    end if;
  end if;
  if new.col like 'wh/%/issuances' and new.data ? 'received' and (tg_op = 'INSERT' or not old.data ? 'received')
     and coalesce(new.data->'approval'->>'status', 'Approved') <> 'Approved' then
    raise exception '% is not approved yet, so it can''t be received.', new.data->>'wsNo' using errcode = '22023';
  end if;
  -- item requests: status and decision
  if new.col like 'wh/%/itemRequests' and not deciding then
    if tg_op = 'INSERT' then
      new.data := (new.data - 'decision') || jsonb_build_object('status', 'Pending');
    else
      new.data := (new.data - 'decision' - 'status') || jsonb_build_object('status', old.data->'status')
                  || case when old.data ? 'decision' then jsonb_build_object('decision', old.data->'decision') else '{}'::jsonb end;
    end if;
  end if;
  -- receiving reports: the IM Head's review of a local purchase
  if new.col like 'wh/%/receipts' and not deciding then
    new.data := new.data - 'lpReview';
    if tg_op = 'UPDATE' and old.data ? 'lpReview' then new.data := new.data || jsonb_build_object('lpReview', old.data->'lpReview'); end if;
  end if;
  -- accounts: only the IM Head ticks "WS approver"
  if new.path ~ '^users/' and not deciding and not public.fs_main_admin() and auth.uid() is not null
     and (case when tg_op = 'INSERT' then null else old.data->'wsApprover' end) is distinct from new.data->'wsApprover' then
    raise exception 'permission denied: only the IM Head can make someone a WS approver' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists fs_guard_notes on public.fs_docs;
create trigger fs_guard_notes before insert or update on public.fs_docs for each row execute function public._fs_guard_notes();

-- ---------------------------------------------------------------- WS approval
create or replace function public.fs_ws_decide(p_code text, p_path text, p_ok boolean, p_note text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare cur public.fs_docs%rowtype; dec jsonb; nm text := coalesce(public.fs_me()->>'name', 'IM Head');
begin
  if not public.fs_is_ws_approver(p_code) then
    raise exception 'permission denied: you are not a WS approver for %', p_code using errcode = '42501';
  end if;
  select * into cur from public.fs_docs where path = p_path for update;
  if cur.path is null or cur.col <> 'wh/' || p_code || '/issuances' then raise exception 'Slip not found.' using errcode = 'P0002'; end if;
  if coalesce((cur.data->>'voided')::boolean, false) then raise exception 'This slip was voided.' using errcode = '22023'; end if;
  if coalesce(cur.data->'approval'->>'status', '') <> 'Pending' then
    raise exception 'This slip is not waiting for approval.' using errcode = '22023';
  end if;
  if not p_ok and coalesce(trim(p_note), '') = '' then raise exception 'Give the reason for rejecting.' using errcode = '22023'; end if;
  dec := jsonb_build_object('status', case when p_ok then 'Approved' else 'Rejected' end, 'by', nm, 'byUid', auth.uid(),
                            'at', public._fs_now(), 'note', coalesce(p_note, ''), 'requestedAt', cur.data->'approval'->'at');
  perform set_config('bb.fs_decide', '1', true);
  update public.fs_docs set data = data || jsonb_build_object('approval', dec)
      || case when p_ok and coalesce(trim(data->>'approvedBy'), '') in ('', 'N/A', '-') then jsonb_build_object('approvedBy', nm) else '{}'::jsonb end,
    version = version + 1, updated_at = now(), updated_by = auth.uid()
  where path = p_path;
  perform set_config('bb.fs_decide', '', true);
  return dec;
end $$;

-- ---------------------------------------------------------------- item requests
-- p_item: {code, description, uom, category, minStock, unitCost, location}
create or replace function public.fs_item_request_decide(p_path text, p_ok boolean, p_item jsonb default '{}'::jsonb, p_note text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare cur public.fs_docs%rowtype; wh text; code text; dec jsonb; nm text := coalesce(public.fs_me()->>'name', 'IM Head');
begin
  if not public.fs_main_admin() then raise exception 'permission denied: only the IM Head approves item codes' using errcode = '42501'; end if;
  select * into cur from public.fs_docs where path = p_path for update;
  if cur.path is null or cur.col not like 'wh/%/itemRequests' then raise exception 'Request not found.' using errcode = 'P0002'; end if;
  if coalesce(cur.data->>'status', '') <> 'Pending' then raise exception 'This request was already decided.' using errcode = '22023'; end if;
  wh := public.fs_wh_of(p_path);
  code := upper(trim(coalesce(p_item->>'code', '')));
  if p_ok then
    if code = '' or code !~ '^[A-Z0-9][A-Z0-9._/-]*$' then raise exception 'Give a valid item code.' using errcode = '22023'; end if;
    if exists (select 1 from public.fs_docs where path = 'wh/' || wh || '/items/' || code) then
      raise exception 'Item % already exists in %.', code, wh using errcode = '23505';
    end if;
    insert into public.fs_docs (path, col, id, data, updated_by)
    values ('wh/' || wh || '/items/' || code, 'wh/' || wh || '/items', code, jsonb_build_object(
      'code', code, 'description', coalesce(nullif(trim(p_item->>'description'), ''), cur.data->>'description'),
      'uom', coalesce(nullif(trim(p_item->>'uom'), ''), cur.data->>'uom', ''), 'category', coalesce(nullif(trim(p_item->>'category'), ''), cur.data->>'category', ''),
      'location', coalesce(p_item->>'location', ''), 'minStock', coalesce((p_item->>'minStock')::numeric, 0),
      'unitCost', coalesce((p_item->>'unitCost')::numeric, 0), 'notes', 'Approved item request ' || coalesce(cur.data->>'reqNo', ''),
      'qty', 0, 'layers', '[]'::jsonb, 'mseq', 0, 'createdAt', public._fs_now(), 'updatedAt', public._fs_now(), 'updatedBy', nm), auth.uid());
  elsif coalesce(trim(p_note), '') = '' then
    raise exception 'Give the reason for rejecting.' using errcode = '22023';
  end if;
  dec := jsonb_build_object('by', nm, 'at', public._fs_now(), 'note', coalesce(p_note, ''), 'code', case when p_ok then code end);
  perform set_config('bb.fs_decide', '1', true);
  update public.fs_docs set data = data || jsonb_build_object('status', case when p_ok then 'Approved' else 'Rejected' end, 'decision', dec),
    version = version + 1, updated_at = now(), updated_by = auth.uid()
  where path = p_path;
  perform set_config('bb.fs_decide', '', true);
  return dec;
end $$;

-- ---------------------------------------------------------------- local purchase review
create or replace function public.fs_lp_review(p_path text, p_note text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare rv jsonb;
begin
  if not public.fs_main_admin() then raise exception 'permission denied: only the IM Head reviews local purchases' using errcode = '42501'; end if;
  if not exists (select 1 from public.fs_docs where path = p_path and col like 'wh/%/receipts' and coalesce((data->>'localPurchase')::boolean, false)) then
    raise exception 'Local purchase not found.' using errcode = 'P0002';
  end if;
  rv := jsonb_build_object('by', coalesce(public.fs_me()->>'name', 'IM Head'), 'at', public._fs_now(), 'note', coalesce(p_note, ''));
  perform set_config('bb.fs_decide', '1', true);
  update public.fs_docs set data = data || jsonb_build_object('lpReview', rv), version = version + 1, updated_at = now(), updated_by = auth.uid()
  where path = p_path;
  perform set_config('bb.fs_decide', '', true);
  return rv;
end $$;

-- ---------------------------------------------------------------- IM Head: one collection across warehouses
create or replace function public.fs_all_wh(p_col text, p_from date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.fs_main_admin() then raise exception 'permission denied' using errcode = '42501'; end if;
  if p_col not in ('itemRequests', 'receipts', 'issuances', 'discrepancies', 'returns', 'damaged', 'disposals', 'toolTransfers') then
    raise exception 'not allowed: %', p_col using errcode = '22023';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('path', d.path, 'wh', public.fs_wh_of(d.path), 'id', d.id, 'data', d.data,
             'whName', (select w.name from public.warehouses w where w.code = public.fs_wh_of(d.path)))
           order by coalesce(d.data->>'date', '') desc, d.path)
    from public.fs_docs d
    where d.col like 'wh/%/' || p_col and d.col = 'wh/' || public.fs_wh_of(d.path) || '/' || p_col
      and (p_from is null or coalesce(d.data->>'date', '9999') >= p_from::text)
      and (p_col <> 'receipts' or coalesce((d.data->>'localPurchase')::boolean, false))
  ), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------- alerts for the bell
create or replace function public.fs_alerts(p_code text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  out jsonb := '[]'::jsonb; today date := (now() at time zone 'Asia/Manila')::date;
  t text; n int; n1 int; n3 int; me jsonb := public.fs_me(); main boolean := public.fs_main_admin();
  role text := coalesce(public.fs_me()->>'role', '');
begin
  if not public.fs_has_wh(p_code) then raise exception 'permission denied' using errcode = '42501'; end if;
  select w.type into t from public.warehouses w where w.code = p_code;

  -- slips from other warehouses waiting to be received here
  if t <> 'central' then
    select count(*), count(*) filter (where (x->'data'->>'date')::date <= today - 1), count(*) filter (where (x->'data'->>'date')::date <= today - 3)
      into n, n1, n3
    from jsonb_array_elements(public.fs_incoming(p_code, today - 180)) x
    where not x->'data' ? 'received' and not coalesce((x->'data'->>'voided')::boolean, false)
      and coalesce(x->'data'->'approval'->>'status', 'Approved') = 'Approved';
    if n > 0 then out := out || jsonb_build_object('k', 'incoming', 'n', n, 'level', case when n3 > 0 then 'bad' when n1 > 0 then 'warn' else 'info' end,
      'route', 'receiving/central', 'text', n || ' slip(s) from other warehouses waiting to be received' ||
        case when n3 > 0 then ' (' || n3 || ' overdue)' when n1 > 0 then ' (' || n1 || ' not received after a day)' else '' end); end if;
  end if;

  -- slips sent from here that the other warehouse has not received
  select count(*) filter (where (x->'data'->>'date')::date <= today - 1), count(*) filter (where (x->'data'->>'date')::date <= today - 3)
    into n1, n3
  from jsonb_array_elements(public.fs_outgoing(p_code, today - 180)) x
  where not x->'data' ? 'received' and not coalesce((x->'data'->>'voided')::boolean, false);
  if n1 > 0 then out := out || jsonb_build_object('k', 'sent', 'n', n1, 'level', case when n3 > 0 then 'bad' else 'warn' end,
    'route', 'issuance/sent', 'text', n1 || ' slip(s) sent from here not yet received' || case when n3 > 0 then ' (' || n3 || ' overdue, 3+ days)' else ' after a day' end); end if;

  -- open receiving discrepancies
  select count(*) into n from public.fs_docs d where d.col = 'wh/' || p_code || '/discrepancies' and coalesce(d.data->>'status', 'Open') = 'Open';
  if n > 0 then out := out || jsonb_build_object('k', 'disc', 'n', n, 'level', 'warn', 'route', 'receiving/discrepancies', 'text', n || ' open receiving discrepanc' || case when n = 1 then 'y' else 'ies' end); end if;

  -- withdrawal slips waiting for approval / rejected
  if public.fs_is_ws_approver(p_code) then
    select count(*) into n from public.fs_docs d where d.col = 'wh/' || p_code || '/issuances'
      and d.data->'approval'->>'status' = 'Pending' and not coalesce((d.data->>'voided')::boolean, false);
    if n > 0 then out := out || jsonb_build_object('k', 'wsapp', 'n', n, 'level', 'warn', 'route', 'issuance/approval', 'text', n || ' withdrawal slip(s) waiting for your approval'); end if;
  end if;
  select count(*) into n from public.fs_docs d where d.col = 'wh/' || p_code || '/issuances'
    and d.data->'approval'->>'status' = 'Rejected' and not coalesce((d.data->>'voided')::boolean, false);
  if n > 0 then out := out || jsonb_build_object('k', 'wsrej', 'n', n, 'level', 'bad', 'route', 'issuance/approval', 'text', n || ' rejected withdrawal slip(s) to void (returns the stock)'); end if;

  -- adjustments waiting for approval (the warehouse's admin)
  if role = 'admin' then
    select count(*) into n from public.fs_docs d where d.col = 'wh/' || p_code || '/adjustments' and d.data->>'status' = 'Pending';
    if n > 0 then out := out || jsonb_build_object('k', 'adj', 'n', n, 'level', 'info', 'route', 'adjustments/approval', 'text', n || ' stock adjustment(s) waiting for approval'); end if;
  end if;

  -- IM Head: item requests and local purchases in every warehouse
  if main then
    select count(*) into n from public.fs_docs d where d.col like 'wh/%/itemRequests' and d.data->>'status' = 'Pending';
    if n > 0 then out := out || jsonb_build_object('k', 'itemreq', 'n', n, 'level', 'warn', 'route', 'items/requests', 'text', n || ' item request(s) waiting for an item code (all warehouses)'); end if;
    if to_regclass('public.item_codes') is not null then
      execute 'select count(*) from public.item_codes where not reviewed' into n;
      if n > 0 then out := out || jsonb_build_object('k', 'icNew', 'n', n, 'level', 'info', 'route', 'items/codes', 'text', n || ' new item code(s) to review'); end if;
    end if;
    select count(*) into n from public.fs_docs d where d.col like 'wh/%/receipts' and coalesce((d.data->>'localPurchase')::boolean, false)
      and not d.data ? 'lpReview' and not coalesce((d.data->>'voided')::boolean, false);
    if n > 0 and t <> 'central' then out := out || jsonb_build_object('k', 'lp', 'n', n, 'level', 'info', 'route', 'receiving/local', 'text', n || ' local purchase(s) to review (all warehouses)'); end if;
    select count(*) into n from public.fs_docs d where d.col like 'wh/%/disposals' and d.data->>'status' = 'Pending';
    if n > 0 then out := out || jsonb_build_object('k', 'dsp', 'n', n, 'level', 'warn', 'route', 'adjustments/disposal', 'text', n || ' disposal request(s) waiting for approval (all warehouses)'); end if;
  else
    select count(*) into n from public.fs_docs d where d.col = 'wh/' || p_code || '/itemRequests' and d.data->>'status' in ('Approved', 'Rejected')
      and d.data->'requestedBy'->>'uid' = auth.uid()::text and not coalesce((d.data->>'seen')::boolean, false);
    if n > 0 then out := out || jsonb_build_object('k', 'itemreqdone', 'n', n, 'level', 'info', 'route', 'items/requests', 'text', n || ' of your item requests were answered'); end if;
  end if;
  -- tools: borrowed past the due date, under repair, transfers to approve / receive
  select count(*) into n from public.fs_docs d where d.col = 'wh/' || p_code || '/tools' and d.data->>'status' = 'Borrowed'
    and coalesce(d.data->'holder'->>'due', '9999') < today::text;
  if n > 0 then out := out || jsonb_build_object('k', 'toolsLate', 'n', n, 'level', 'bad', 'route', 'tools/borrowed', 'text', n || ' borrowed tool(s) not returned on time'); end if;
  select count(*) into n from public.fs_docs d where d.col = 'wh/' || p_code || '/tools' and d.data->>'status' = 'Under Repair';
  if n > 0 then out := out || jsonb_build_object('k', 'toolsRepair', 'n', n, 'level', 'info', 'route', 'tools/register', 'text', n || ' tool(s) under repair'); end if;
  if main or role = 'auditor' then
    select count(*) into n from public.fs_docs d where d.col like 'wh/%/toolTransfers' and d.data->>'status' = 'For approval'
      and (main or d.col = 'wh/' || p_code || '/toolTransfers');
    if n > 0 then out := out || jsonb_build_object('k', 'toolsTs', 'n', n, 'level', 'warn', 'route', 'tools/transfers', 'text', n || ' tool transfer(s) waiting for approval' || case when main then ' (all warehouses)' else '' end); end if;
  end if;
  select count(*) into n from jsonb_array_elements(public.fs_tool_incoming(p_code)) x where x->'data'->>'status' = 'In transit';
  if n > 0 then out := out || jsonb_build_object('k', 'toolsIn', 'n', n, 'level', 'warn', 'route', 'tools/transfers', 'text', n || ' tool transfer(s) coming to this warehouse: receive them'); end if;

  -- approved disposals whose stock is not deducted yet
  if role in ('admin', 'auditor') then
    select count(*) into n from public.fs_docs d where d.col = 'wh/' || p_code || '/disposals' and d.data->>'status' = 'Approved';
    if n > 0 then out := out || jsonb_build_object('k', 'dspPost', 'n', n, 'level', 'warn', 'route', 'adjustments/disposal', 'text', n || ' approved disposal(s): deduct the stock'); end if;
  end if;
  return out;
end $$;

do $$ declare f text; begin
  foreach f in array array['fs_ws_approval_on(text)', 'fs_is_ws_approver(text)', 'fs_wh_flags(text)', 'fs_set_ws_approval(text, boolean)',
    'fs_ws_decide(text, text, boolean, text)', 'fs_item_request_decide(text, boolean, jsonb, text)', 'fs_lp_review(text, text)',
    'fs_all_wh(text, date)', 'fs_alerts(text)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
end $$;
