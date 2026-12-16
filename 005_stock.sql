-- 005_stock.sql: Phase 2a — numbering, projects, FIFO stock, opening balances,
-- Requisition Slips (RS), Purchase Orders (PO), PO receiving (RR), notifications.
-- Run after 001-004. Stock can only change through the functions at the bottom.

-- ---------- warehouses that are still open (review 16 Dec) ---------------
insert into public.warehouses (code, name, type, ws_prefix, sort) values
  ('BBC-MBT', 'Mabalacat', 'project_site', 'PS-MBT-', 24),
  ('BBC-URC', 'URC Pampanga', 'project_site', 'PS-URC-', 25)
on conflict (code) do nothing;

-- ---------- types ----------------------------------------------------------
create type public.doc_type as enum ('OB', 'RR', 'WS', 'MDR', 'TS', 'LP', 'ADJ', 'RET');
create type public.doc_status as enum ('draft', 'for_approval', 'approved', 'posted', 'in_transit',
  'partially_received', 'received', 'rejected', 'cancelled');
create type public.po_kind as enum ('stock', 'special');

-- ---------- projects / business units (charge-to) --------------------------
create table public.projects (
  id            uuid primary key default gen_random_uuid(),
  code          text not null unique check (code ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,29}$'),
  name          text not null,
  warehouse_id  uuid references public.warehouses (id),   -- the site / plant warehouse, if it has one
  is_active     boolean not null default true,
  created_at    timestamptz not null default now()
);

-- ---------- document numbering, per warehouse and document type ------------
create table public.document_series (
  warehouse_id  uuid not null references public.warehouses (id) on delete cascade,
  doc_type      text not null,              -- WS, MDR, TS, RR, LP, ADJ, RET, OB
  prefix        text not null,
  next_no       bigint not null default 1 check (next_no > 0),
  pad           int not null default 5 check (pad between 1 and 10),
  primary key (warehouse_id, doc_type)
);

-- ---------- Requisition Slips ----------------------------------------------
create table public.requisitions (
  id            uuid primary key default gen_random_uuid(),
  rs_no         text not null,
  warehouse_id  uuid not null references public.warehouses (id),   -- warehouse that serves it
  project_id    uuid references public.projects (id),             -- charge to
  rs_date       date not null default current_date,
  requested_by  text,
  purpose       text,
  remarks       text,
  is_cancelled  boolean not null default false,
  created_by    uuid references public.profiles (id) default auth.uid(),
  created_at    timestamptz not null default now(),
  unique (warehouse_id, rs_no)
);
create table public.rs_lines (
  id          uuid primary key default gen_random_uuid(),
  rs_id       uuid not null references public.requisitions (id) on delete cascade,
  item_id     uuid not null references public.items (id),
  qty         numeric(14,3) not null check (qty > 0),
  qty_served  numeric(14,3) not null default 0,
  remarks     text,
  sort        int not null default 0
);
create index rs_lines_rs_idx on public.rs_lines (rs_id);
create index rs_lines_item_idx on public.rs_lines (item_id);

-- ---------- Purchase Orders ------------------------------------------------
create table public.purchase_orders (
  id            uuid primary key default gen_random_uuid(),
  po_no         text not null,
  kind          public.po_kind not null default 'stock',
  warehouse_id  uuid not null references public.warehouses (id),   -- receiving warehouse
  project_id    uuid references public.projects (id),             -- Special PO: the project it is for
  rs_id         uuid references public.requisitions (id),
  supplier      text,
  po_date       date not null default current_date,
  remarks       text,
  is_cancelled  boolean not null default false,
  created_by    uuid references public.profiles (id) default auth.uid(),
  created_at    timestamptz not null default now(),
  unique (warehouse_id, po_no)
);
create table public.po_lines (
  id            uuid primary key default gen_random_uuid(),
  po_id         uuid not null references public.purchase_orders (id) on delete cascade,
  item_id       uuid not null references public.items (id),
  rs_line_id    uuid references public.rs_lines (id),
  qty           numeric(14,3) not null check (qty > 0),
  unit_cost     numeric(14,4) not null default 0 check (unit_cost >= 0),
  qty_received  numeric(14,3) not null default 0,
  sort          int not null default 0
);
create index po_lines_po_idx on public.po_lines (po_id);

-- ---------- stock documents (RR, OB now; WS, MDR, TS, LP... in 2b) ----------
create table public.documents (
  id               uuid primary key default gen_random_uuid(),
  doc_type         public.doc_type not null,
  doc_no           text not null,
  warehouse_id     uuid not null references public.warehouses (id),   -- where it happens / sent from
  to_warehouse_id  uuid references public.warehouses (id),            -- receiving warehouse (transfers)
  project_id       uuid references public.projects (id),
  rs_id            uuid references public.requisitions (id),
  po_id            uuid references public.purchase_orders (id),
  doc_date         date not null default current_date,
  status           public.doc_status not null default 'draft',
  supplier         text,
  dr_no            text,
  si_no            text,
  received_by      text,
  delivered_by     text,
  purpose          text,
  remarks          text,
  created_by       uuid references public.profiles (id) default auth.uid(),
  created_at       timestamptz not null default now(),
  approved_by      uuid references public.profiles (id),
  approved_at      timestamptz,
  posted_by        uuid references public.profiles (id),
  posted_at        timestamptz,
  unique (warehouse_id, doc_type, doc_no)
);
create index documents_wh_idx on public.documents (warehouse_id, doc_type, doc_date desc);
create table public.document_lines (
  id            uuid primary key default gen_random_uuid(),
  doc_id        uuid not null references public.documents (id) on delete cascade,
  item_id       uuid not null references public.items (id),
  qty           numeric(14,3) not null check (qty > 0),
  unit_cost     numeric(14,4) not null default 0,
  amount        numeric(16,2) not null default 0,
  qty_received  numeric(14,3),
  rs_line_id    uuid references public.rs_lines (id),
  po_line_id    uuid references public.po_lines (id),
  remarks       text,
  sort          int not null default 0
);
create index document_lines_doc_idx on public.document_lines (doc_id);

-- ---------- FIFO stock -------------------------------------------------------
-- Each receipt is a cost layer. Issues use the oldest layers first.
create table public.fifo_layers (
  id          bigserial primary key,
  item_id     uuid not null references public.items (id),
  warehouse_id uuid not null references public.warehouses (id),
  layer_date  date not null,
  unit_cost   numeric(14,4) not null,
  qty_in      numeric(14,3) not null check (qty_in > 0),
  qty_left    numeric(14,3) not null check (qty_left >= 0),
  doc_id      uuid references public.documents (id),
  created_at  timestamptz not null default now()
);
create index fifo_open_idx on public.fifo_layers (item_id, warehouse_id, layer_date, id) where qty_left > 0;

-- Every stock change, in and out (the stock card).
create table public.stock_moves (
  id           bigserial primary key,
  at           timestamptz not null default now(),
  doc_date     date not null,
  item_id      uuid not null references public.items (id),
  warehouse_id uuid not null references public.warehouses (id),
  doc_id       uuid references public.documents (id),
  doc_type     public.doc_type not null,
  doc_no       text not null,
  qty          numeric(14,3) not null,          -- + in, - out
  unit_cost    numeric(14,4) not null,
  amount       numeric(16,2) not null,
  layer_id     bigint references public.fifo_layers (id)
);
create index stock_moves_card_idx on public.stock_moves (item_id, warehouse_id, doc_date, id);
create index stock_moves_wh_idx on public.stock_moves (warehouse_id, doc_date);

-- ---------- notifications ---------------------------------------------------
create table public.notifications (
  id          bigserial primary key,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  title       text not null,
  body        text,
  link        text,
  created_at  timestamptz not null default now(),
  read_at     timestamptz
);
create index notifications_user_idx on public.notifications (user_id, created_at desc);

-- ---------- views (run with the caller's rights) ------------------------------
create view public.stock_on_hand with (security_invoker = true) as
  select item_id, warehouse_id, sum(qty_left) as qty, round(sum(qty_left * unit_cost), 2) as value
  from public.fifo_layers where qty_left > 0
  group by item_id, warehouse_id;

create view public.rs_summary with (security_invoker = true) as
  select r.*, coalesce(t.lines, 0) as lines, coalesce(t.qty, 0) as qty, coalesce(t.served, 0) as served,
    case when r.is_cancelled then 'cancelled'
         when coalesce(t.served, 0) = 0 then 'pending'
         when t.open_lines = 0 then 'served'
         else 'partial' end as status
  from public.requisitions r
  left join (select rs_id, count(*) lines, sum(qty) qty, sum(least(qty_served, qty)) served,
                    count(*) filter (where qty_served < qty) open_lines
             from public.rs_lines group by rs_id) t on t.rs_id = r.id;

create view public.po_summary with (security_invoker = true) as
  select p.*, coalesce(t.lines, 0) as lines, coalesce(t.amount, 0) as amount,
    case when p.is_cancelled then 'cancelled'
         when coalesce(t.received, 0) = 0 then 'pending'
         when t.open_lines = 0 then 'served'
         else 'partial' end as status
  from public.purchase_orders p
  left join (select po_id, count(*) lines, round(sum(qty * unit_cost), 2) amount, sum(qty_received) received,
                    count(*) filter (where qty_received < qty) open_lines
             from public.po_lines group by po_id) t on t.po_id = p.id;

-- ---------- audit ------------------------------------------------------------
create trigger audit_projects        after insert or update or delete on public.projects        for each row execute function public.audit_trigger();
create trigger audit_requisitions    after insert or update or delete on public.requisitions    for each row execute function public.audit_trigger();
create trigger audit_rs_lines        after insert or update or delete on public.rs_lines        for each row execute function public.audit_trigger();
create trigger audit_purchase_orders after insert or update or delete on public.purchase_orders for each row execute function public.audit_trigger();
create trigger audit_po_lines        after insert or update or delete on public.po_lines        for each row execute function public.audit_trigger();
create trigger audit_documents       after insert or update or delete on public.documents       for each row execute function public.audit_trigger();
create trigger audit_document_lines  after insert or update or delete on public.document_lines  for each row execute function public.audit_trigger();

-- document_series has no id column; audit it by warehouse + type
create or replace function public.audit_series() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.audit_log (user_id, username, table_name, record_id, action, old_data, new_data)
  values (auth.uid(), (select username from public.profiles where id = auth.uid()), 'document_series',
          coalesce(new.doc_type, old.doc_type), lower(tg_op),
          case when tg_op <> 'INSERT' then to_jsonb(old) end, case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return null;
end $$;
create trigger audit_document_series after insert or update or delete on public.document_series for each row execute function public.audit_series();

-- ---------- row-level security ---------------------------------------------
alter table public.projects        enable row level security;
alter table public.document_series enable row level security;
alter table public.requisitions    enable row level security;
alter table public.rs_lines        enable row level security;
alter table public.purchase_orders enable row level security;
alter table public.po_lines        enable row level security;
alter table public.documents       enable row level security;
alter table public.document_lines  enable row level security;
alter table public.fifo_layers     enable row level security;
alter table public.stock_moves     enable row level security;
alter table public.notifications   enable row level security;

-- everyone signed in can read stock data (as with the item master); changes go through the functions below
create policy pj_read on public.projects        for select to authenticated using (true);
create policy pj_write on public.projects       for all    to authenticated using (public.is_admin()) with check (public.is_admin());
create policy ds_read on public.document_series for select to authenticated using (true);
create policy ds_write on public.document_series for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy rs_read on public.requisitions    for select to authenticated using (true);
create policy rl_read on public.rs_lines        for select to authenticated using (true);
create policy po_read on public.purchase_orders for select to authenticated using (true);
create policy pl_read on public.po_lines        for select to authenticated using (true);
create policy dc_read on public.documents       for select to authenticated using (true);
create policy dl_read on public.document_lines  for select to authenticated using (true);
create policy fl_read on public.fifo_layers     for select to authenticated using (true);
create policy sm_read on public.stock_moves     for select to authenticated using (true);
create policy nt_read on public.notifications   for select to authenticated using (user_id = auth.uid());
create policy nt_upd  on public.notifications   for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ---------- helpers -----------------------------------------------------------
create or replace function public.can_work(w uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.can_edit() and public.can_access_warehouse(w)
$$;

-- IM Head (admin) approves everywhere; Project Engineer / Plant GM (approver) for their warehouse
create or replace function public.can_approve(w uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_admin() or (public.me_role() = 'approver' and public.can_access_warehouse(w))
$$;

-- next number for a warehouse's document type, e.g. CW-36847
create or replace function public._next_doc_no(p_wh uuid, p_type text) returns text
language plpgsql security definer set search_path = '' as $$
declare s public.document_series; w public.warehouses;
begin
  select * into s from public.document_series where warehouse_id = p_wh and doc_type = p_type for update;
  if not found then
    select * into w from public.warehouses where id = p_wh;
    insert into public.document_series (warehouse_id, doc_type, prefix)
    values (p_wh, p_type, case when p_type = 'WS' then w.ws_prefix
                               else p_type || '-' || upper(regexp_replace(w.code, '^BB[A-Z]-', '')) || '-' end)
    returning * into s;
    perform 1 from public.document_series where warehouse_id = p_wh and doc_type = p_type for update;
  end if;
  update public.document_series set next_no = next_no + 1 where warehouse_id = p_wh and doc_type = p_type;
  return s.prefix || lpad(s.next_no::text, s.pad, '0');
end $$;

-- send a notification to users. p_roles: which roles; p_wh: only users who can open that warehouse
create or replace function public._notify(p_roles public.app_role[], p_wh uuid, p_title text, p_body text, p_link text)
returns void language sql security definer set search_path = '' as $$
  insert into public.notifications (user_id, title, body, link)
  select p.id, p_title, p_body, p_link from public.profiles p
  where p.is_active and p.role = any (p_roles) and p.id is distinct from auth.uid()
    and (p_wh is null or p.role = 'admin' or p.all_warehouses
         or exists (select 1 from public.user_warehouses uw where uw.user_id = p.id and uw.warehouse_id = p_wh))
$$;

-- stock in: new FIFO layer + stock card line
create or replace function public._stock_in(p_item uuid, p_wh uuid, p_qty numeric, p_cost numeric, p_date date,
  p_doc uuid, p_type public.doc_type, p_no text) returns void
language plpgsql security definer set search_path = '' as $$
declare lid bigint;
begin
  if p_type <> 'OB' and exists (select 1 from public.documents where warehouse_id = p_wh and doc_type = 'OB' and doc_date >= p_date) then
    raise exception 'The date % is on or before this warehouse''s opening balance date. Use a later date.', p_date;
  end if;
  insert into public.fifo_layers (item_id, warehouse_id, layer_date, unit_cost, qty_in, qty_left, doc_id)
  values (p_item, p_wh, p_date, p_cost, p_qty, p_qty, p_doc) returning id into lid;
  insert into public.stock_moves (doc_date, item_id, warehouse_id, doc_id, doc_type, doc_no, qty, unit_cost, amount, layer_id)
  values (p_date, p_item, p_wh, p_doc, p_type, p_no, p_qty, p_cost, round(p_qty * p_cost, 2), lid);
end $$;

-- stock out, oldest layers first. Returns the total cost. Refuses if there isn't enough.
create or replace function public._stock_out(p_item uuid, p_wh uuid, p_qty numeric, p_date date,
  p_doc uuid, p_type public.doc_type, p_no text) returns numeric
language plpgsql security definer set search_path = '' as $$
declare need numeric := p_qty; take numeric; total numeric := 0; l record; have numeric;
begin
  if p_type <> 'OB' and exists (select 1 from public.documents where warehouse_id = p_wh and doc_type = 'OB' and doc_date >= p_date) then
    raise exception 'The date % is on or before this warehouse''s opening balance date. Use a later date.', p_date;
  end if;
  select coalesce(sum(qty_left), 0) into have from public.fifo_layers
   where item_id = p_item and warehouse_id = p_wh and qty_left > 0;
  if have < p_qty then
    raise exception 'Not enough stock of % : on hand %, needed %.',
      (select code from public.items where id = p_item), have, p_qty using errcode = 'P0001';
  end if;
  for l in select * from public.fifo_layers
           where item_id = p_item and warehouse_id = p_wh and qty_left > 0
           order by layer_date, id for update loop
    exit when need <= 0;
    take := least(need, l.qty_left);
    update public.fifo_layers set qty_left = qty_left - take where id = l.id;
    insert into public.stock_moves (doc_date, item_id, warehouse_id, doc_id, doc_type, doc_no, qty, unit_cost, amount, layer_id)
    values (p_date, p_item, p_wh, p_doc, p_type, p_no, -take, l.unit_cost, -round(take * l.unit_cost, 2), l.id);
    total := total + take * l.unit_cost;
    need := need - take;
  end loop;
  return round(total, 2);
end $$;

-- ---------- Requisition Slip --------------------------------------------------
-- p: {id?, warehouse_id, rs_no, rs_date, project_id, requested_by, purpose, remarks, lines:[{item_id, qty, remarks}]}
create or replace function public.save_rs(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare rid uuid := nullif(p ->> 'id', '')::uuid; wh uuid := (p ->> 'warehouse_id')::uuid; r public.requisitions; ln jsonb; i int := 0;
begin
  if not public.can_work(wh) then raise exception 'You can''t encode RS for this warehouse.' using errcode = '42501'; end if;
  if coalesce(trim(p ->> 'rs_no'), '') = '' then raise exception 'Enter the RS number.'; end if;
  if jsonb_array_length(coalesce(p -> 'lines', '[]')) = 0 then raise exception 'Add at least one item.'; end if;
  if rid is null then
    insert into public.requisitions (rs_no, warehouse_id, project_id, rs_date, requested_by, purpose, remarks)
    values (upper(trim(p ->> 'rs_no')), wh, nullif(p ->> 'project_id', '')::uuid, coalesce((p ->> 'rs_date')::date, current_date),
            nullif(trim(p ->> 'requested_by'), ''), nullif(trim(p ->> 'purpose'), ''), nullif(trim(p ->> 'remarks'), ''))
    returning * into r;
    perform public._notify(array['warehouseman', 'staff']::public.app_role[], wh, 'New RS ' || r.rs_no,
      (select count(*) from jsonb_array_elements(p -> 'lines'))::text || ' item(s) to serve', '#/rs/' || r.id);
  else
    select * into r from public.requisitions where id = rid for update;
    if not found or r.warehouse_id <> wh then raise exception 'RS not found.'; end if;
    if r.is_cancelled then raise exception 'This RS is cancelled.'; end if;
    if exists (select 1 from public.rs_lines where rs_id = rid and qty_served > 0) then
      raise exception 'This RS already has items served, so it can no longer be edited.';
    end if;
    update public.requisitions set rs_no = upper(trim(p ->> 'rs_no')), project_id = nullif(p ->> 'project_id', '')::uuid,
      rs_date = coalesce((p ->> 'rs_date')::date, rs_date), requested_by = nullif(trim(p ->> 'requested_by'), ''),
      purpose = nullif(trim(p ->> 'purpose'), ''), remarks = nullif(trim(p ->> 'remarks'), '')
    where id = rid;
    if exists (select 1 from public.po_lines pl join public.rs_lines rl on rl.id = pl.rs_line_id where rl.rs_id = rid) then
      raise exception 'A PO was already made from this RS, so its items can no longer be changed.';
    end if;
    delete from public.rs_lines where rs_id = rid;
  end if;
  for ln in select * from jsonb_array_elements(p -> 'lines') loop
    i := i + 1;
    if not exists (select 1 from public.items where id = (ln ->> 'item_id')::uuid and status = 'active') then
      raise exception 'Line %: pick an active item.', i;
    end if;
    insert into public.rs_lines (rs_id, item_id, qty, remarks, sort)
    values (r.id, (ln ->> 'item_id')::uuid, (ln ->> 'qty')::numeric, nullif(trim(ln ->> 'remarks'), ''), i);
  end loop;
  return r.id;
end $$;

create or replace function public.cancel_rs(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.requisitions;
begin
  select * into r from public.requisitions where id = p_id for update;
  if not found or not public.can_work(r.warehouse_id) then raise exception 'You can''t cancel this RS.' using errcode = '42501'; end if;
  if exists (select 1 from public.rs_lines where rs_id = p_id and qty_served > 0) then
    raise exception 'Items were already served on this RS. It can''t be cancelled.';
  end if;
  update public.requisitions set is_cancelled = true where id = p_id;
end $$;

-- ---------- Purchase Order ----------------------------------------------------
-- p: {id?, warehouse_id, po_no, kind, supplier, po_date, rs_id, project_id, remarks,
--     lines:[{id?, item_id, qty, unit_cost, rs_line_id}]}
create or replace function public.save_po(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare pid uuid := nullif(p ->> 'id', '')::uuid; wh uuid := (p ->> 'warehouse_id')::uuid; o public.purchase_orders;
        ln jsonb; i int := 0; lid uuid; keep uuid[] := '{}';
begin
  if not public.can_work(wh) then raise exception 'You can''t encode POs for this warehouse.' using errcode = '42501'; end if;
  if coalesce(trim(p ->> 'po_no'), '') = '' then raise exception 'Enter the PO number.'; end if;
  if jsonb_array_length(coalesce(p -> 'lines', '[]')) = 0 then raise exception 'Add at least one item.'; end if;
  if p ->> 'kind' = 'special' and nullif(p ->> 'project_id', '') is null then
    raise exception 'A Special PO needs the project it is for.';
  end if;
  if pid is null then
    insert into public.purchase_orders (po_no, kind, warehouse_id, project_id, rs_id, supplier, po_date, remarks)
    values (upper(trim(p ->> 'po_no')), coalesce(p ->> 'kind', 'stock')::public.po_kind, wh, nullif(p ->> 'project_id', '')::uuid,
            nullif(p ->> 'rs_id', '')::uuid, nullif(trim(p ->> 'supplier'), ''), coalesce((p ->> 'po_date')::date, current_date),
            nullif(trim(p ->> 'remarks'), ''))
    returning * into o;
  else
    select * into o from public.purchase_orders where id = pid for update;
    if not found or o.warehouse_id <> wh then raise exception 'PO not found.'; end if;
    if o.is_cancelled then raise exception 'This PO is cancelled.'; end if;
    update public.purchase_orders set po_no = upper(trim(p ->> 'po_no')), kind = coalesce(p ->> 'kind', 'stock')::public.po_kind,
      project_id = nullif(p ->> 'project_id', '')::uuid, rs_id = nullif(p ->> 'rs_id', '')::uuid,
      supplier = nullif(trim(p ->> 'supplier'), ''), po_date = coalesce((p ->> 'po_date')::date, po_date),
      remarks = nullif(trim(p ->> 'remarks'), '')
    where id = pid;
  end if;
  for ln in select * from jsonb_array_elements(p -> 'lines') loop
    i := i + 1;
    if not exists (select 1 from public.items where id = (ln ->> 'item_id')::uuid and status = 'active') then
      raise exception 'Line %: every PO item needs an item code from the item master.', i;
    end if;
    lid := nullif(ln ->> 'id', '')::uuid;
    if lid is not null and exists (select 1 from public.po_lines where id = lid and po_id = o.id) then
      if (select qty_received from public.po_lines where id = lid) > (ln ->> 'qty')::numeric then
        raise exception 'Line %: quantity can''t be less than what was already received.', i;
      end if;
      update public.po_lines set item_id = case when qty_received > 0 then item_id else (ln ->> 'item_id')::uuid end,
        qty = (ln ->> 'qty')::numeric, unit_cost = coalesce((ln ->> 'unit_cost')::numeric, 0),
        rs_line_id = nullif(ln ->> 'rs_line_id', '')::uuid, sort = i
      where id = lid;
    else
      insert into public.po_lines (po_id, item_id, rs_line_id, qty, unit_cost, sort)
      values (o.id, (ln ->> 'item_id')::uuid, nullif(ln ->> 'rs_line_id', '')::uuid, (ln ->> 'qty')::numeric,
              coalesce((ln ->> 'unit_cost')::numeric, 0), i)
      returning id into lid;
    end if;
    keep := keep || lid;
  end loop;
  if exists (select 1 from public.po_lines where po_id = o.id and not (id = any (keep)) and qty_received > 0) then
    raise exception 'A line that was already received can''t be removed.';
  end if;
  delete from public.po_lines where po_id = o.id and not (id = any (keep));
  return o.id;
end $$;

create or replace function public.cancel_po(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.purchase_orders;
begin
  select * into o from public.purchase_orders where id = p_id for update;
  if not found or not public.can_work(o.warehouse_id) then raise exception 'You can''t cancel this PO.' using errcode = '42501'; end if;
  if exists (select 1 from public.po_lines where po_id = p_id and qty_received > 0) then
    raise exception 'Deliveries were already received on this PO. It can''t be cancelled.';
  end if;
  update public.purchase_orders set is_cancelled = true where id = p_id;
end $$;

-- ---------- PO receiving (Receiving Report, RR) --------------------------------
-- p: {po_id, doc_date, dr_no, si_no, received_by, delivered_by, remarks, lines:[{po_line_id, qty}]}
create or replace function public.receive_po(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare o public.purchase_orders; d public.documents; ln jsonb; pl public.po_lines; q numeric; n int := 0; dt date;
begin
  select * into o from public.purchase_orders where id = (p ->> 'po_id')::uuid for update;
  if not found then raise exception 'PO not found.'; end if;
  if not public.can_work(o.warehouse_id) then raise exception 'You can''t receive for this warehouse.' using errcode = '42501'; end if;
  if o.is_cancelled then raise exception 'This PO is cancelled.'; end if;
  if coalesce(trim(p ->> 'dr_no'), '') = '' and coalesce(trim(p ->> 'si_no'), '') = '' then
    raise exception 'Every delivery needs a DR or SI number.';
  end if;
  dt := coalesce((p ->> 'doc_date')::date, current_date);
  insert into public.documents (doc_type, doc_no, warehouse_id, project_id, rs_id, po_id, doc_date, status, supplier,
                                dr_no, si_no, received_by, delivered_by, remarks, posted_by, posted_at)
  values ('RR', public._next_doc_no(o.warehouse_id, 'RR'), o.warehouse_id, o.project_id, o.rs_id, o.id, dt, 'posted', o.supplier,
          nullif(upper(trim(p ->> 'dr_no')), ''), nullif(upper(trim(p ->> 'si_no')), ''), nullif(trim(p ->> 'received_by'), ''),
          nullif(trim(p ->> 'delivered_by'), ''), nullif(trim(p ->> 'remarks'), ''), auth.uid(), now())
  returning * into d;
  for ln in select * from jsonb_array_elements(coalesce(p -> 'lines', '[]')) loop
    q := coalesce((ln ->> 'qty')::numeric, 0);
    continue when q <= 0;
    select * into pl from public.po_lines where id = (ln ->> 'po_line_id')::uuid and po_id = o.id for update;
    if not found then raise exception 'A delivery line doesn''t belong to this PO.'; end if;
    if pl.qty_received + q > pl.qty then
      raise exception '% : only % left to receive on this PO (ordered %, received %).',
        (select code from public.items where id = pl.item_id), pl.qty - pl.qty_received, pl.qty, pl.qty_received;
    end if;
    n := n + 1;
    insert into public.document_lines (doc_id, item_id, qty, unit_cost, amount, po_line_id, rs_line_id, sort)
    values (d.id, pl.item_id, q, pl.unit_cost, round(q * pl.unit_cost, 2), pl.id, pl.rs_line_id, n);
    update public.po_lines set qty_received = qty_received + q where id = pl.id;
    perform public._stock_in(pl.item_id, o.warehouse_id, q, pl.unit_cost, dt, d.id, 'RR', d.doc_no);
  end loop;
  if n = 0 then raise exception 'Enter the quantity received for at least one item.'; end if;
  perform public._notify(array['admin']::public.app_role[], o.warehouse_id,
    'Delivery received: PO ' || o.po_no, d.doc_no || ' at ' || (select code from public.warehouses where id = o.warehouse_id)
    || ', DR ' || coalesce(d.dr_no, '-') || ' / SI ' || coalesce(d.si_no, '-') || '. Please check and verify.', '#/receiving/' || d.id);
  return d.id;
end $$;

-- ---------- opening balances (admins) -------------------------------------------
-- p: {warehouse_id, doc_date, lines:[{item_id, qty, unit_cost}]}
-- Replaces the warehouse's opening balance, as long as nothing else has moved there yet.
create or replace function public.post_opening(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare wh uuid := (p ->> 'warehouse_id')::uuid; dt date := (p ->> 'doc_date')::date; d public.documents; ln jsonb; n int := 0; old uuid;
begin
  if not public.is_admin() then raise exception 'Only admins can load opening balances.' using errcode = '42501'; end if;
  if dt is null then raise exception 'Enter the opening balance date.'; end if;
  if exists (select 1 from public.stock_moves where warehouse_id = wh and doc_type <> 'OB') then
    raise exception 'This warehouse already has transactions, so its opening balance can no longer be replaced. Use an adjustment instead.';
  end if;
  for old in select id from public.documents where warehouse_id = wh and doc_type = 'OB' loop
    delete from public.stock_moves where doc_id = old;
    delete from public.fifo_layers where doc_id = old;
    delete from public.documents where id = old;
  end loop;
  insert into public.documents (doc_type, doc_no, warehouse_id, doc_date, status, remarks, posted_by, posted_at)
  values ('OB', 'OB-' || to_char(dt, 'YYYYMMDD'), wh, dt, 'posted', 'Opening balance', auth.uid(), now())
  returning * into d;
  for ln in select * from jsonb_array_elements(coalesce(p -> 'lines', '[]')) loop
    continue when coalesce((ln ->> 'qty')::numeric, 0) <= 0;
    n := n + 1;
    insert into public.document_lines (doc_id, item_id, qty, unit_cost, amount, sort)
    values (d.id, (ln ->> 'item_id')::uuid, (ln ->> 'qty')::numeric, coalesce((ln ->> 'unit_cost')::numeric, 0),
            round((ln ->> 'qty')::numeric * coalesce((ln ->> 'unit_cost')::numeric, 0), 2), n);
    perform public._stock_in((ln ->> 'item_id')::uuid, wh, (ln ->> 'qty')::numeric, coalesce((ln ->> 'unit_cost')::numeric, 0),
                             dt, d.id, 'OB', d.doc_no);
  end loop;
  return d.id;
end $$;

-- ---------- grants ----------------------------------------------------------------
revoke all on function public._next_doc_no(uuid, text) from public, anon, authenticated;
revoke all on function public._notify(public.app_role[], uuid, text, text, text) from public, anon, authenticated;
revoke all on function public._stock_in(uuid, uuid, numeric, numeric, date, uuid, public.doc_type, text) from public, anon, authenticated;
revoke all on function public._stock_out(uuid, uuid, numeric, date, uuid, public.doc_type, text) from public, anon, authenticated;
revoke all on function public.audit_series() from public, anon, authenticated;
revoke all on function public.save_rs(jsonb)       from public, anon;
revoke all on function public.cancel_rs(uuid)      from public, anon;
revoke all on function public.save_po(jsonb)       from public, anon;
revoke all on function public.cancel_po(uuid)      from public, anon;
revoke all on function public.receive_po(jsonb)    from public, anon;
revoke all on function public.post_opening(jsonb)  from public, anon;
revoke all on function public.can_work(uuid)       from public, anon;
revoke all on function public.can_approve(uuid)    from public, anon;
grant execute on function public.save_rs(jsonb), public.cancel_rs(uuid), public.save_po(jsonb), public.cancel_po(uuid),
  public.receive_po(jsonb), public.post_opening(jsonb), public.can_work(uuid), public.can_approve(uuid) to authenticated;
grant select on public.stock_on_hand, public.rs_summary, public.po_summary to authenticated;

-- ---------- starting data -----------------------------------------------------------
-- numbering (admins can change prefixes and next numbers in Setup → Numbering)
insert into public.document_series (warehouse_id, doc_type, prefix, next_no)
select w.id, t.doc_type,
       case when t.doc_type = 'WS' then w.ws_prefix
            else t.doc_type || '-' || upper(regexp_replace(w.code, '^BB[A-Z]-', '')) || '-' end, 1
from public.warehouses w cross join (values ('WS'), ('RR'), ('MDR'), ('TS'), ('LP'), ('ADJ'), ('RET')) t(doc_type)
on conflict do nothing;
-- the main warehouses keep their own series; Construction continues the current CW numbers
update public.warehouses set ws_prefix = 'CWM-' where code = 'BBC-CWMaint';
update public.document_series s set prefix = 'CWM-' from public.warehouses w where w.id = s.warehouse_id and w.code = 'BBC-CWMaint' and s.doc_type = 'WS';
update public.document_series s set next_no = 36847 from public.warehouses w where w.id = s.warehouse_id and w.code = 'BBC-CWCons' and s.doc_type = 'WS';
update public.document_series s set prefix = 'MDR-', next_no = 1394588, pad = 7 from public.warehouses w where w.id = s.warehouse_id and w.code = 'BBC-CWCons' and s.doc_type = 'MDR';
update public.document_series s set prefix = 'TS-', next_no = 9395, pad = 4 from public.warehouses w where w.id = s.warehouse_id and w.code = 'BBC-CWCons' and s.doc_type = 'TS';

-- business units / projects from the current Central Warehouse app
insert into public.projects (code, name, warehouse_id)
select upper(regexp_replace(trim(n), '[^A-Za-z0-9]+', '-', 'g')), n,
       (select id from public.warehouses where code = wc)
from (values ('MOTORPOOL', null), ('RMC', 'BBB-RMCOPN'), ('RMP', 'BBB-RMPOPN'), ('ASPHALT', 'BBB-RMAOPN'), ('CPS', 'BBB-CPSOPN'),
             ('WAREHOUSE', null), ('CALAMBA 2E', null), ('HERCO VALENZUELA', 'BBC-HV'), ('DAIICHI TANAWAN BATANGAS', 'BBC-DTB'),
             ('REBISCO MAGALANG', null), ('ROBINSON MALOLOS', 'BBC-RM'), ('FEEDMIX', null), ('PREMIUM', null), ('FOSTER', null),
             ('CALAMBA 3B BARANDAL', 'BBC-CLMB3B'), ('FARM', null), ('LOGISTIC', null), ('MEPFS', null), ('SPX SOC', null),
             ('PREMIUM UMINGAN', null), ('RLX TAYTAY', null), ('CPF', null), ('OFFICE', null), ('URC PAMPANGA', 'BBC-URC'),
             ('RLX LAGUNDI', null), ('FED EX', null), ('LA SUERTE', null), ('GWS', null), ('SES', null), ('ROMBE', null),
             ('MABALACAT', 'BBC-MBT')) v(n, wc)
on conflict (code) do nothing;
