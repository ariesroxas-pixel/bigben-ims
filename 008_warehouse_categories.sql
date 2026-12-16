-- 008: Which item categories each warehouse handles.
-- BBC-CWCons (Construction main warehouse): Construction and Office Supplies only.
-- BBC-CWMaint (Maintenance warehouse): Maintenance only.
-- A warehouse with no categories set (null) can use every item.
-- Enforced by the database on RS, PO, stock in / out (receiving, opening balance, issuing) and rack / min stock.
-- Run after 007. Safe to run more than once.

alter table public.warehouses add column if not exists item_categories int[];

update public.warehouses set item_categories =
  array(select id from public.categories where name in ('Construction', 'Office Supplies') order by sort)
where code = 'BBC-CWCons';
update public.warehouses set item_categories =
  array(select id from public.categories where name in ('Maintenance') order by sort)
where code = 'BBC-CWMaint';

-- raises a clear message when an item's category is not handled by the warehouse
create or replace function public._check_item_category(p_item uuid, p_wh uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
declare cats int[]; i record; others text;
begin
  select item_categories into cats from public.warehouses where id = p_wh;
  if cats is null or cardinality(cats) = 0 then return; end if;
  select it.code, it.category_id, c.name cat into i from public.items it left join public.categories c on c.id = it.category_id where it.id = p_item;
  if not found or i.category_id = any (cats) then return; end if;
  select string_agg(code, ', ' order by code) into others from public.warehouses
    where is_active and i.category_id = any (item_categories);
  raise exception '% is a % item. % handles only % items.%',
    i.code, coalesce(i.cat, 'uncategorized'), (select code from public.warehouses where id = p_wh),
    (select string_agg(name, ' and ' order by sort) from public.categories where id = any (cats)),
    case when others is not null then ' Use ' || others || ' for it.' else '' end
    using errcode = '23514';
end $$;
revoke all on function public._check_item_category(uuid, uuid) from public, anon, authenticated;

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
  return new;
end $$;
revoke all on function public._trg_item_category() from public, anon, authenticated;

drop trigger if exists item_category_rs on public.rs_lines;
drop trigger if exists item_category_po on public.po_lines;
drop trigger if exists item_category_layer on public.fifo_layers;
drop trigger if exists item_category_move on public.stock_moves;
drop trigger if exists item_category_iw on public.item_warehouse;
create trigger item_category_rs    before insert or update on public.rs_lines       for each row execute function public._trg_item_category();
create trigger item_category_po    before insert or update on public.po_lines       for each row execute function public._trg_item_category();
create trigger item_category_layer before insert or update on public.fifo_layers    for each row execute function public._trg_item_category();
create trigger item_category_move  before insert or update on public.stock_moves    for each row execute function public._trg_item_category();
create trigger item_category_iw    before insert or update on public.item_warehouse for each row execute function public._trg_item_category();
