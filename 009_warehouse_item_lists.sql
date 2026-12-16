-- 009: Every warehouse has its own item list (item_warehouse rows).
-- Main warehouses (type 'central': BBC-CWCons, BBC-CWMaint) automatically list every active item of their categories.
-- Other warehouses (plants, project sites) list only the items added to them (Items → Add to item list,
-- opening balance upload, or an approved item request from that warehouse).
-- RS, PO and stock in / out only accept items on the warehouse's list.
-- Run after 008. Safe to run more than once.

-- category rule (008) plus the item-list rule
create or replace function public._trg_item_category() returns trigger
language plpgsql security definer set search_path = '' as $$
declare wh uuid;
begin
  if tg_table_name = 'rs_lines' then
    select warehouse_id into wh from public.requisitions where id = new.rs_id;
  elsif tg_table_name = 'po_lines' then
    select warehouse_id into wh from public.purchase_orders where id = new.po_id;
  else
    wh := new.warehouse_id;   -- fifo_layers, stock_moves, item_warehouse
  end if;
  if tg_op = 'UPDATE' and new.item_id = old.item_id then return new; end if;  -- only check new or changed items
  perform public._check_item_category(new.item_id, wh);
  if tg_table_name <> 'item_warehouse'
     and not exists (select 1 from public.item_warehouse where item_id = new.item_id and warehouse_id = wh) then
    raise exception '% is not on the item list of %. Add it under Items → Add to item list first.',
      (select code from public.items where id = new.item_id), (select code from public.warehouses where id = wh)
      using errcode = '23514';
  end if;
  return new;
end $$;

-- main warehouses: add items of their categories automatically; approved item requests: add to the requesting warehouse
create or replace function public._trg_item_lists() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status <> 'active' then return new; end if;
  insert into public.item_warehouse (item_id, warehouse_id)
    select new.id, w.id from public.warehouses w
    where w.type = 'central' and new.category_id = any (w.item_categories)
  on conflict do nothing;
  if new.requested_warehouse is not null
     and (tg_op = 'INSERT' or old.status is distinct from 'active') then
    begin
      insert into public.item_warehouse (item_id, warehouse_id) values (new.id, new.requested_warehouse) on conflict do nothing;
    exception when check_violation then null;   -- category not handled there: leave it off that list
    end;
  end if;
  return new;
end $$;
revoke all on function public._trg_item_lists() from public, anon, authenticated;
drop trigger if exists item_lists on public.items;
create trigger item_lists after insert or update of status, category_id on public.items
  for each row execute function public._trg_item_lists();

-- an item can leave a list only when that warehouse has none of it; main warehouse lists follow their categories
create or replace function public._trg_item_list_remove() returns trigger
language plpgsql security definer set search_path = '' as $$
declare q numeric; w public.warehouses; c int;
begin
  select * into w from public.warehouses where id = old.warehouse_id;
  if not found then return old; end if;   -- warehouse itself being deleted
  select category_id into c from public.items where id = old.item_id;
  if w.type = 'central' and c = any (w.item_categories) and exists (select 1 from public.items where id = old.item_id and status = 'active') then
    raise exception '% is a main warehouse: its item list follows its categories.', w.code using errcode = '23514';
  end if;
  select coalesce(sum(qty_left), 0) into q from public.fifo_layers where item_id = old.item_id and warehouse_id = old.warehouse_id;
  if q > 0 then
    raise exception '% still has % on hand in %, so it can''t be removed from the item list.',
      (select code from public.items where id = old.item_id), q, w.code using errcode = '23514';
  end if;
  return old;
end $$;
revoke all on function public._trg_item_list_remove() from public, anon, authenticated;
drop trigger if exists item_list_remove on public.item_warehouse;
create trigger item_list_remove before delete on public.item_warehouse
  for each row execute function public._trg_item_list_remove();

-- fill the main warehouse lists now
insert into public.item_warehouse (item_id, warehouse_id)
  select i.id, w.id from public.items i join public.warehouses w on w.type = 'central' and i.category_id = any (w.item_categories)
  where i.status = 'active'
on conflict do nothing;
