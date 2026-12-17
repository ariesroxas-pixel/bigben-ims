-- 029: notes additions, batch C, on the CW records.
--  * Damaged items: a register of damaged stock per warehouse (collection "damaged"); stock is unchanged until disposal.
--  * Disposal (D60): a disposal request (collection "disposals") lists damaged entries; only the IM Head approves it.
--    The stock is then deducted with the CW "Adjust stock" screen (reason Damaged), so FIFO cost and movements
--    stay the CW's own. When every line has its adjustment the disposal is Disposed.
--  * Return / backload: a withdrawal slip from a plant / project site addressed to a central warehouse;
--    the central warehouse receives it on "Receive returns" (same functions as 027).

create or replace function public._fs_guard_disposal()
returns trigger language plpgsql set search_path = '' as $$
declare deciding boolean := coalesce(current_setting('bb.fs_decide', true), '') = '1';
begin
  if new.col like 'wh/%/disposals' and not deciding then
    if tg_op = 'INSERT' then
      -- (a save of an existing record also comes through here first: leave it to the update check)
      if not exists (select 1 from public.fs_docs x where x.path = new.path) then
        new.data := (new.data - 'decision') || jsonb_build_object('status', 'Pending');
      end if;
    else
      new.data := new.data - 'decision' || case when old.data ? 'decision' then jsonb_build_object('decision', old.data->'decision') else '{}'::jsonb end;
      if (new.data->>'status') is distinct from (old.data->>'status')
         and not (old.data->>'status' = 'Approved' and new.data->>'status' = 'Disposed') then
        new.data := new.data || jsonb_build_object('status', old.data->'status');
      end if;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists fs_guard_disposal on public.fs_docs;
create trigger fs_guard_disposal before insert or update on public.fs_docs for each row execute function public._fs_guard_disposal();

create or replace function public.fs_disposal_decide(p_path text, p_ok boolean, p_note text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare cur public.fs_docs%rowtype; dec jsonb; wh text; l jsonb;
begin
  if not public.fs_main_admin() then raise exception 'permission denied: only the IM Head approves disposals' using errcode = '42501'; end if;
  select * into cur from public.fs_docs where path = p_path for update;
  if cur.path is null or cur.col not like 'wh/%/disposals' then raise exception 'Disposal not found.' using errcode = 'P0002'; end if;
  if coalesce(cur.data->>'status', '') <> 'Pending' then raise exception 'This disposal was already decided.' using errcode = '22023'; end if;
  if not p_ok and coalesce(trim(p_note), '') = '' then raise exception 'Give the reason for rejecting.' using errcode = '22023'; end if;
  wh := public.fs_wh_of(p_path);
  dec := jsonb_build_object('status', case when p_ok then 'Approved' else 'Rejected' end, 'by', coalesce(public.fs_me()->>'name', 'IM Head'),
                            'at', public._fs_now(), 'note', coalesce(p_note, ''));
  perform set_config('bb.fs_decide', '1', true);
  update public.fs_docs set data = data || jsonb_build_object('status', dec->>'status', 'decision', dec),
    version = version + 1, updated_at = now(), updated_by = auth.uid()
  where path = p_path;
  -- a rejected disposal gives its damaged entries back to the register
  if not p_ok then
    for l in select * from jsonb_array_elements(coalesce(cur.data->'lines', '[]'::jsonb)) loop
      update public.fs_docs set data = (data - 'dspNo' - 'dspId') || jsonb_build_object('status', 'Reported'), version = version + 1, updated_at = now(), updated_by = auth.uid()
      where path = 'wh/' || wh || '/damaged/' || (l->>'dmgId') and data->>'status' = 'For disposal';
    end loop;
  end if;
  perform set_config('bb.fs_decide', '', true);
  return dec;
end $$;
revoke all on function public.fs_disposal_decide(text, boolean, text) from public, anon;
grant execute on function public.fs_disposal_decide(text, boolean, text) to authenticated;
