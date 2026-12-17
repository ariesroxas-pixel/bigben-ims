-- 027: Receive from Central (notes D3, D7, D14, D20, D48) on the CW records.
-- A withdrawal slip (issuances) or an MDR / TS release (poReleases) whose receiving warehouse / issued-to is
-- another warehouse ("BBC-DTB · Daiichi Tanauan Batangas", the code, or the warehouse's name) is in transit
-- until that warehouse receives it. The receiving warehouse saves its own receiving report with the CW screen;
-- fs_mark_received() then stamps the slip as received (with any difference), so the sender sees it.

-- which warehouse a slip is addressed to (null = a department / person, not a warehouse)
create or replace function public.fs_dest_code(p_to text)
returns text language sql stable security definer set search_path = '' as $$
  select w.code from public.warehouses w
  where w.is_active and coalesce(trim(p_to), '') <> ''
    and (lower(trim(p_to)) = lower(w.code)
         or lower(trim(p_to)) like lower(w.code) || ' · %'
         or lower(trim(p_to)) like lower(w.code) || ' - %'
         or lower(trim(p_to)) = lower(w.name))
  order by length(w.code) desc limit 1
$$;

-- slips addressed to p_code from every other warehouse (only for people who can open p_code)
create or replace function public.fs_incoming(p_code text, p_from date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.fs_has_wh(p_code) then raise exception 'permission denied' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('path', d.path, 'src', public.fs_wh_of(d.path),
             'kind', case when d.col like '%/issuances' then 'WS' else coalesce(d.data->>'docType', 'MDR') end,
             'data', d.data,
             'srcName', (select w.name from public.warehouses w where w.code = public.fs_wh_of(d.path)),
             'items', (select jsonb_object_agg(i.id, jsonb_build_object('category', i.data->>'category', 'uom', i.data->>'uom', 'description', i.data->>'description'))
                       from public.fs_docs i
                       where i.col = 'wh/' || public.fs_wh_of(d.path) || '/items'
                         and i.id in (select l->>'code' from jsonb_array_elements(coalesce(d.data->'lines', '[]'::jsonb)) l))
           ) order by d.data->>'date' desc, d.path)
    from public.fs_docs d
    where (d.col like 'wh/%/issuances' or d.col like 'wh/%/poReleases')
      and public.fs_wh_of(d.path) <> p_code
      and public.fs_dest_code(coalesce(d.data->>'receivingWarehouse', d.data->>'issuedTo')) = p_code
      and (p_from is null or d.data->>'date' >= p_from::text)
  ), '[]'::jsonb);
end $$;
revoke all on function public.fs_incoming(text, date) from public, anon;
grant execute on function public.fs_incoming(text, date) to authenticated;

-- slips this warehouse sent to other warehouses, with their receiving status (sender's monitoring)
create or replace function public.fs_outgoing(p_code text, p_from date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.fs_has_wh(p_code) then raise exception 'permission denied' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('path', d.path,
             'kind', case when d.col like '%/issuances' then 'WS' else coalesce(d.data->>'docType', 'MDR') end,
             'dest', public.fs_dest_code(coalesce(d.data->>'receivingWarehouse', d.data->>'issuedTo')),
             'data', d.data) order by d.data->>'date' desc, d.path)
    from public.fs_docs d
    where d.path like 'wh/' || p_code || '/%' and (d.col = 'wh/' || p_code || '/issuances' or d.col = 'wh/' || p_code || '/poReleases')
      and public.fs_dest_code(coalesce(d.data->>'receivingWarehouse', d.data->>'issuedTo')) is not null
      and public.fs_dest_code(coalesce(d.data->>'receivingWarehouse', d.data->>'issuedTo')) <> p_code
      and (p_from is null or d.data->>'date' >= p_from::text)
  ), '[]'::jsonb);
end $$;
revoke all on function public.fs_outgoing(text, date) from public, anon;
grant execute on function public.fs_outgoing(text, date) to authenticated;

-- stamp a slip as received by p_code. p_info: {rrNo, rrId, date, by, lines:[{i, code, description, uom, sent, received, remark}]}
create or replace function public.fs_mark_received(p_code text, p_path text, p_info jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare cur public.fs_docs%rowtype; diff boolean; rec jsonb;
begin
  if not public.fs_has_wh(p_code) or coalesce(public.fs_me()->>'role', '') in ('viewer', 'auditor') then
    raise exception 'permission denied: you can''t receive for %', p_code using errcode = '42501';
  end if;
  select * into cur from public.fs_docs where path = p_path for update;
  if cur.path is null or not (cur.col like 'wh/%/issuances' or cur.col like 'wh/%/poReleases') then
    raise exception 'Slip not found.' using errcode = 'P0002';
  end if;
  if public.fs_dest_code(coalesce(cur.data->>'receivingWarehouse', cur.data->>'issuedTo')) is distinct from p_code then
    raise exception 'This slip is not addressed to %.', p_code using errcode = '22023';
  end if;
  if coalesce((cur.data->>'voided')::boolean, false) then raise exception 'This slip was voided.' using errcode = '22023'; end if;
  if cur.data ? 'received' then
    raise exception 'Already received on % (%).', cur.data->'received'->>'rrNo', cur.data->'received'->>'date' using errcode = '23505';
  end if;
  diff := exists (select 1 from jsonb_array_elements(coalesce(p_info->'lines', '[]'::jsonb)) l
                  where coalesce((l->>'received')::numeric, 0) <> coalesce((l->>'sent')::numeric, 0));
  rec := jsonb_build_object('warehouse', p_code, 'rrNo', p_info->>'rrNo', 'rrId', p_info->>'rrId', 'date', p_info->>'date',
                            'by', coalesce(p_info->>'by', public.fs_me()->>'name'), 'at', public._fs_now(),
                            'lines', coalesce(p_info->'lines', '[]'::jsonb), 'discrepancy', diff);
  update public.fs_docs set data = data || jsonb_build_object('received', rec), version = version + 1, updated_at = now(), updated_by = auth.uid()
  where path = p_path;
  return rec;
end $$;
revoke all on function public.fs_mark_received(text, text, jsonb) from public, anon;
grant execute on function public.fs_mark_received(text, text, jsonb) to authenticated;

-- a slip already received can't be voided at the sender (the stock is in the other warehouse's books now),
-- and the received stamp survives any later save of the slip
create or replace function public._fs_guard_received()
returns trigger language plpgsql set search_path = '' as $$
begin
  if (old.col like 'wh/%/issuances' or old.col like 'wh/%/poReleases') and old.data ? 'received' then
    if not new.data ? 'received' then new.data := new.data || jsonb_build_object('received', old.data->'received'); end if;
    if coalesce((new.data->>'voided')::boolean, false) and not coalesce((old.data->>'voided')::boolean, false) then
      raise exception '% was already received by % on %. Ask them to return the items first (or void that receiving report).',
        coalesce(old.data->>'wsNo', old.data->>'docNo'), old.data->'received'->>'warehouse', old.data->'received'->>'rrNo'
        using errcode = '22023';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists fs_guard_received on public.fs_docs;
create trigger fs_guard_received before update on public.fs_docs for each row execute function public._fs_guard_received();
