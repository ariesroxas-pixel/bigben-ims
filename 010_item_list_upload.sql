-- 010: Each warehouse uploads its own item list (Excel / CSV). Items new to the company go into the master list,
-- which the officers see (Setup → Master list), and the officers are notified.
--   * code already in the master list  -> added to the warehouse's item list (rack / min stock saved)
--   * new code                          -> added to the master list (marked with the warehouse it came from) and to the list
--   * no code                           -> item request for the IM Head to give a code (added to the list once approved)
-- Run after 009. Safe to run more than once.

alter table public.items
  add column if not exists source_warehouse uuid references public.warehouses (id),
  add column if not exists created_by uuid references public.profiles (id) default auth.uid();

-- main warehouses list items of their categories automatically, except items that came from a plant / site upload
create or replace function public._trg_item_lists() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status <> 'active' then return new; end if;
  if new.source_warehouse is null or exists (select 1 from public.warehouses where id = new.source_warehouse and type = 'central') then
    insert into public.item_warehouse (item_id, warehouse_id)
      select new.id, w.id from public.warehouses w
      where w.type = 'central' and new.category_id = any (w.item_categories)
    on conflict do nothing;
  end if;
  if new.requested_warehouse is not null
     and (tg_op = 'INSERT' or old.status is distinct from 'active') then
    begin
      insert into public.item_warehouse (item_id, warehouse_id) values (new.id, new.requested_warehouse) on conflict do nothing;
    exception when check_violation then null;
    end;
  end if;
  return new;
end $$;

-- main warehouse lists: a plant / site item can be added by hand, and removed again
create or replace function public._trg_item_list_remove() returns trigger
language plpgsql security definer set search_path = '' as $$
declare q numeric; w public.warehouses; it public.items;
begin
  select * into w from public.warehouses where id = old.warehouse_id;
  if not found then return old; end if;
  select * into it from public.items where id = old.item_id;
  if w.type = 'central' and it.status = 'active' and it.category_id = any (w.item_categories)
     and (it.source_warehouse is null or it.source_warehouse = w.id) then
    raise exception '% is a main warehouse: its item list follows its categories.', w.code using errcode = '23514';
  end if;
  select coalesce(sum(qty_left), 0) into q from public.fifo_layers where item_id = old.item_id and warehouse_id = old.warehouse_id;
  if q > 0 then
    raise exception '% still has % on hand in %, so it can''t be removed from the item list.', it.code, q, w.code using errcode = '23514';
  end if;
  return old;
end $$;

-- p: { warehouse_id, rows: [{row, code, description, category, uom, unit_cost, location, min_stock, notes}] }
-- returns { linked, added, requested, skipped: [{row, code, why}] }
create or replace function public.upload_item_list(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare wh uuid := (p ->> 'warehouse_id')::uuid; w public.warehouses; r jsonb; it public.items; v_cat int; v_code text; v_uom text;
        n_link int := 0; n_add int := 0; n_req int := 0; skipped jsonb := '[]'; msg text; new_codes text[] := '{}';
begin
  if not public.can_work(wh) then raise exception 'You can''t upload items for this warehouse.' using errcode = '42501'; end if;
  select * into w from public.warehouses where id = wh;
  for r in select * from jsonb_array_elements(coalesce(p -> 'rows', '[]')) loop
    begin
      v_code := nullif(upper(trim(r ->> 'code')), '');
      select c.id into v_cat from public.categories c where lower(c.name) = lower(trim(r ->> 'category'));
      v_uom := (select u.code from public.units u where lower(u.code) = lower(trim(r ->> 'uom')));
      it := null;
      if v_code is not null then select * into it from public.items i where upper(i.code) = v_code; end if;
      if it.id is not null then
        if it.status <> 'active' then raise exception 'code is in the master list but inactive'; end if;
        insert into public.item_warehouse (item_id, warehouse_id, location, min_stock)
          values (it.id, wh, nullif(trim(r ->> 'location'), ''), coalesce(nullif(r ->> 'min_stock', '')::numeric, 0))
        on conflict (item_id, warehouse_id) do update set
          location = coalesce(excluded.location, public.item_warehouse.location),
          min_stock = case when excluded.min_stock > 0 then excluded.min_stock else public.item_warehouse.min_stock end;
        n_link := n_link + 1;
      else
        if coalesce(trim(r ->> 'description'), '') = '' then raise exception 'no description'; end if;
        if v_cat is null then raise exception 'unknown category "%"', coalesce(r ->> 'category', ''); end if;
        if v_uom is null then raise exception 'unknown unit "%"', coalesce(r ->> 'uom', ''); end if;
        if v_code is null then
          insert into public.items (description, category_id, uom, status, requested_by, requested_warehouse, request_note, source_warehouse)
            values (trim(r ->> 'description'), v_cat, v_uom, 'pending', auth.uid(), wh, 'From the item list upload of ' || w.code, wh);
          n_req := n_req + 1;
        else
          insert into public.items (code, description, category_id, uom, unit_cost, notes, status, source_warehouse)
            values (v_code, trim(r ->> 'description'), v_cat, v_uom, coalesce(nullif(r ->> 'unit_cost', '')::numeric, 0),
                    nullif(trim(r ->> 'notes'), ''), 'active', wh)
            returning * into it;
          insert into public.item_warehouse (item_id, warehouse_id, location, min_stock)
            values (it.id, wh, nullif(trim(r ->> 'location'), ''), coalesce(nullif(r ->> 'min_stock', '')::numeric, 0));
          n_add := n_add + 1;
          new_codes := new_codes || v_code;
        end if;
      end if;
    exception when others then
      get stacked diagnostics msg = message_text;
      skipped := skipped || jsonb_build_object('row', r -> 'row', 'code', coalesce(v_code, ''), 'why', msg);
    end;
  end loop;
  if n_add + n_req > 0 then
    perform public._notify(array['admin', 'staff']::public.app_role[], wh,
      'New items from ' || w.code || ' item list',
      w.code || ' uploaded its item list: ' || n_add || ' new item(s) added to the master list'
      || case when n_req > 0 then ', ' || n_req || ' without a code waiting for the IM Head' else '' end
      || case when n_add > 0 then ' (' || array_to_string(new_codes[1:10], ', ') || case when n_add > 10 then ', …' else '' end || ')' else '' end || '.',
      '#/master');
  end if;
  return jsonb_build_object('linked', n_link, 'added', n_add, 'requested', n_req, 'skipped', skipped);
end $$;
revoke all on function public.upload_item_list(jsonb) from public, anon;
grant execute on function public.upload_item_list(jsonb) to authenticated;
