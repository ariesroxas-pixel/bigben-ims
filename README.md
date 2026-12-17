# IM Big Ben Inventory Management System

One inventory system for the Central Warehouse and every plant and project warehouse of Big Ben Group.

**Status (16 Dec 2026): the app is now the Central Warehouse (CW) app itself, made multi-warehouse.**
`index.html` is the CW single-file app (same screens, forms, prints and flow), connected to the IMBigbenSystem
Supabase project (never to the live CW project). What was added on top of the CW code:

- **Multi-warehouse storage.** Each warehouse's records are kept apart (`wh/<CODE>/...` in `fs_docs`); a person sees and
  saves only the warehouses given to them. Enforced in the database (row-level security + `fs_commit`), not only on screen.
- **Warehouse box in the sidebar.** Shows the warehouse you are in; switch if you have more than one.
- **Warehouse access** (IM Head only, in the warehouse box): tick which warehouses each account can open; **Add warehouse**.
- New accounts made under Users start with the warehouse the IM Head is working in. Open sign-up stays off;
  accounts are made through `fs_signup()`.
- Numbering per warehouse (from the new system's series: CW-, CWM-, PS-<site>-, RR-<code>-, …).

**Added from the notes (17 Dec 2026)** — on top of the CW screens, which are unchanged:

| Where | What |
|---|---|
| Receiving › **Receive from Central** (plants / sites) | Slips (WS, MDR, TS) another warehouse released to this one. **Receive** fills the CW receiving form with the slip's items and cost; after saving, the slip is marked received. Missing items are added to this warehouse's item list |
| Receiving › **Receiving discrepancies** (plants / sites) | Lines where what arrived differs from the slip; an admin records how each was settled |
| Receiving › **Receive returns (backload)** (central) | Same screen in the central warehouses, for returns from sites |
| Receiving › **Local purchase** (plants / sites only, not in the central warehouses) | Items bought locally go in through a receiving report tagged LOCAL PURCHASE (PO no.); the IM Head reviews each, from any plant or site ("All warehouses") |
| Issuance › **WS approval** | In plants and project sites a new withdrawal slip waits for the IM Head, the warehouse's admin or a **WS approver** (Project Engineer, Plant GM) before release. Rejected slips are voided to put the stock back. A slip not yet approved can't be received. The IM Head can turn this on/off per warehouse there |
| Issuance › **Sent to warehouses** | Slips sent to other warehouses: in transit, not received after 1 day, overdue after 3 days, received (with any difference) |
| Issuance › **Return / backload** (plants / sites) | A withdrawal slip to a central warehouse (business unit BACKLOAD) |
| Issue items | Other warehouses are in the receiving-warehouse list as `CODE · Name` |
| Adjustments › **Damaged items** | Register of damaged stock; select entries to **Request disposal** |
| Adjustments › **Disposal** | The IM Head approves; then each line is deducted with the CW **Adjust stock** form (reason Damaged), so cost and stock card stay the CW's |
| **Tools** › Tools register | Every tool one by one by Tool ID (3 letters + 5 digits; old IDs kept). Add, or import from Excel (paste rows). Click a tool to borrow it out, account it to a person, return it (Good → Available, Damaged → Under Repair, Lost → Missing), send to repair, dispose (admin), and see its history. Tools are not in the item stock, MUR or FIFO |
| Tools › Borrowed tools | Tools out now with overdue (borrowing is 1 day; overdue is also in the bell), and the daily **Borrower logsheet** (printable). Borrowing prints the **Tool Borrower's Slip** |
| Tools › Accountability | Tools held by each person; prints the company **Accountability Record (F-HR-3.2)** with Tools ticked; **Clearance** to take tools back when someone resigns |
| Tools › Tool transfers | Transfer slip to another warehouse; every transfer is approved by an auditor (or the IM Head) and the tools are In transit until the other warehouse receives them (a tool that did not arrive becomes Missing at the sender). Prints the **Tool Transfer Slip** |
| Items › **Item requests** | Staff request a new item; only the IM Head approves and gives the code (a code is suggested) |
| **Item codes** (all items) | Inventory items = the warehouse stocks (M codes, kept). Non-inventory items = Special PO items (N codes, 3 letters + 5 digits by category: NPL Plumbing, NEL Electrical, NPA Painting, NCO Construction, NPE PPE and Safety, NFL Fuel/Oils and Lubricant, NBS Bar/Pipe and Steel, NSP Spare Parts, NCH Chemicals, NPP Plant Parts, NTL Tools, NOT Others). While typing a PO line the box shows "Already has a code" if the description matches (2", 2 in, 2inch count as the same), similar items, or the next code of the chosen category; a new code can be used at once and the IM Head reviews it (bell). Items › Non-inventory items lists them (filters, Excel, review, add) |
| No more Purchase Orders menu | Receiving › Receive delivery has an Item type: **Inventory** (into stocks) or **Non-inventory** (Special PO: type the PO no. to load it). Receiving › **Special PO monitoring** = encode Special PO and see what has not arrived. Receiving reports have Inventory / Non-inventory |
| Issuance › Issue items: **WS / MDR / TS** | WS = inventory (type the RS / JO no.). MDR / TS = non-inventory (type the PO no., its waiting lines tick by themselves, then fill in the details). The To list now includes the warehouses. Issuance › **MDR / TS slips** = the list |
| Site receives an MDR / TS | Receive from Central: the items go into the site's stocks; **Tools** (NTL) go into the site's Tools register, one per Tool ID that the sender typed in the line remarks (one ID per piece, checked on save) |
| Bell (top bar) | Waiting / late / overdue slips, discrepancies, slips to approve or void, item requests, local purchases, disposals, adjustments |
| Everywhere | Sign-out after 30 minutes without activity (warning at 28) |
| Warehouse access | New **WS approver** tick per account (a viewer account is enough for a PE / Plant GM) |

Decisions (approve, reject, review) go through database functions; a plain save can't change them.

Fix (17 Dec 2026): the CW app's browser copy of items and movements is now kept per warehouse, so after switching warehouses the dashboard, item list, reports and item pickers show that warehouse's own records (before, they could show the Central warehouse's copy).
Later: tools inventory, month-end control, raw materials / expiry / fuel / equipment / barcode, Special PO changes.

| File | What it is |
|---|---|
| `index.html` | The app (CW code + multi-warehouse storage + warehouse box) |
| `old-ims.html` | The earlier new-system screens (Batches 1–6), kept for looking up old records; uses the other `.js` files |
| `024_cw_storage.sql` | `fs_docs`, `fs_commit()`, access rules, accounts (already run) |
| `025_cw_items_counters.sql` | One-time move of the item master and numbering into the CW records (already run) |
| `026_cw_warehouse_sync.sql` | Keeps warehouses, their settings and numbering in step; `fs_add_warehouse()` (already run) |
| `027_cw_transfers.sql` | Receive from Central: incoming / outgoing slips, received stamp, no void after receipt (already run) |
| `028_cw_notes_b.sql` | WS approval, item requests, local purchase review, bell alerts (already run) |
| `029_cw_notes_c.sql` | Disposal approval (already run) |
| `030_cw_tools.sql` | Tools inventory: transfer approval and receiving, protected tool status (already run; `028` re-run for the tools alerts) |
| `031_item_codes.sql` | Item codes: code series per category, auto-code, review, MDR to warehouses (run once; then re-run `028`) |
| `cw-shim.js`, `cw-warehouse.js`, `cw-notes.js`, `cw-tools.js`, `cw-flow.js`, `cw-build.py` | Sources of the added parts and the script that puts them into the CW file |

Moved from the new system on 16 Dec 2026 (Central Warehouse – Construction): RS 42609, RR-CWCONS-00001, CW-36847,
CW-36848 (voided, reason "test"), and the item master (Construction 908, Maintenance 462, Daiichi 1) with locations
and minimum stock, at zero stock.

---

## Earlier new-system notes (Batches 1–6, now `old-ims.html`)

One inventory system for the Central Warehouse and every plant and project warehouse of Big Ben Group.
Plain HTML, CSS and JavaScript files (no build step) with a Supabase database.

**Status:** Phase 2a. Sign-in with warehouse codes, warehouses, users and roles, item master and item requests (Phase 1), plus
stock on hand (FIFO), item movement, opening balances, Requisition Slips, Purchase Orders, PO receiving with printable RR,
projects, numbering and notifications (Phase 2a), and WS / MDR / TS with approval and printing, receiving from central with discrepancies, local purchase and not-yet-received alerts (Phase 2b).
See `PROJECT_SCOPE.md`.

## Files

Everything is in **one folder, no subfolders**, so it can be uploaded to GitHub with **Add file → Upload files**.

| File | What it is |
|---|---|
| `index.html` | The page users open |
| `config.js` | Supabase project URL and **publishable** key (safe to be public) |
| `app.css` | Charcoal + Gold theme, light and dark |
| `app.js` | Sign-in → change password → warehouse code → main screens |
| `lib.js` | Shared helpers (database client, dialogs, Excel) |
| `page-*.js` | One file per screen: dashboard, stock, rs, rsmon (RS monitoring and Find RS), po, receiving, issue (WS / MDR / TS), sitercv (receive from central), disc (discrepancies), lp (local purchase), items, master, requests, warehouses, settings (company and report details), reports (MUR, Daily MUR, stock status, registers, per business unit), adjustments (adjust stock, physical count sheet, approval, history), dailycount (daily physical count), projects, numbering, opening, users, audit |
| `lines.js` | Item lines editor (RS, PO and later WS/MDR/TS) and the item movement (stock card) window |
| `supabase-2.45.4.js`, `xlsx-0.18.5.full.min.js` | Supabase and SheetJS libraries, kept here so the app works even where CDNs are blocked |
| `logo.png` | Big Ben logo |
| `001_…sql` to `005_…sql` | Database setup scripts, run in number order (already run on the IMBigbenSystem project) |
| `PROJECT_SCOPE.md`, `process-flow.html` | Scope document, process flows |
| `.nojekyll` | Empty file that tells GitHub Pages to serve the files as they are |

## How stock works

- Stock changes **only** through database functions (opening balance, receiving, releases, receipts and local purchases). Nobody, not even an admin, can type a stock quantity directly.
- Every receipt is a **FIFO cost layer**; issues use the oldest layers first. Every change is a line in the item's **movement** (stock card).
- Nothing can be dated on or before a warehouse's **opening balance date**.
- Receiving needs a **DR or SI number** and can't exceed the PO balance. Each delivery notifies the admins (Supervisor, IM Head) to check and verify.
- A new RS notifies the warehousemen and CW staff of that warehouse.

## How security works

Security is enforced **inside the database** (Supabase row-level security), not just by hiding buttons:

- After signing in, a user types a **warehouse code**. It is accepted only if the user is assigned to that warehouse,
  or has **All warehouses** (Central Warehouse staff and officers). Admins can open every warehouse.
  A user assigned to only one warehouse goes straight into it.
- Users are **signed out after 30 minutes without activity** (activity in any open tab counts).
- Warehousemen and approvers can only change data for their assigned warehouses.
- Only admins (IM Head, Supervisor, Controller) manage users, warehouses and the item master, and approve item requests.
- Every change is written to the **audit log** automatically.
- Public sign-up is turned off. Accounts are created by an admin with a temporary password, which the user must change on first sign-in.

Never put the Supabase **secret / service_role** key in any file here.

## Setting up a new Supabase project

Only needed for a brand-new database. The dev project is already set up.

1. In Supabase, open **SQL Editor** and run, in order:
   1. `001_foundation.sql`
   2. `002_seed.sql` (warehouses, categories, units, Central Warehouse items)
   3. `003_warehouse_codes.sql` (official warehouse codes, two main warehouses)
   4. `004_grants.sql` (table access for signed-in users; needed on newer Supabase projects)
   5. `005_stock.sql` (numbering, projects, FIFO stock, opening balances, RS, PO, receiving, notifications)
   6. `006_rs_rr_fields.sql` (RS form fields: WS/work order, delivery location, date needed, priority, picked up by, encoded by, items issued before encoding; receiving fields: requestor, approver, inspected by, plate #, accepted / partially accepted / rejected per line)
   7. `007_po_fields.sql` (PO form fields: business unit, category, terms, line remarks; receiving a delivery whose PO is not encoded yet records the PO from the delivery)
   8. `008_warehouse_categories.sql` (item categories per warehouse: BBC-CWCons = Construction + Office Supplies, BBC-CWMaint = Maintenance; enforced on RS, PO, stock and rack / min. Change it in Setup → Warehouses)
   9. `009_warehouse_item_lists.sql` (each warehouse has its own item list; main warehouses BBC-CWCons / BBC-CWMaint list every item of their categories automatically; plants and sites add items from the master list; RS, PO and stock only accept listed items)
   10. `010_item_list_upload.sql` (each warehouse uploads its own item list; codes new to the company go into the master list marked with the warehouse they came from, and the officers are notified; rows without a code become item requests)
   11. `011_issuing.sql` (WS / MDR / TS with approval and release, receiving from central with discrepancies, local purchase, and the daily not-yet-received alerts scheduled with pg_cron at 8 AM Manila time)
   12. `012_rs_to_ws.sql` (every open RS of the warehouse is listed on the WS / MDR / TS form and under Issuing; picking one loads its items and project; quantities already on unreleased slips are reserved)
   13. `013_cw_parity_1.sql` (Central Warehouse parity 1: company and report details, reorder point / reorder qty, stock status In stock / Need to purchase / Out of stock, movement view for the dashboard, stock card and item tracing)
   14. `014_reports.sql` (balance of every item at the start of a date, for the MUR and Stock status reports)
   15. `015_adjustments.sql` (adjustments with admin approval, physical count sheet, daily counts)
   16. `016_special_po.sql` (Special PO: items received for a project wait outside stock until released on an MDR / TS; PO monitoring and MDR / TS monitoring)
   17. `017_void_edit.sql` (void a posted RR / WS / MDR / TS / LP with a reason (admin), correct a posted slip with a reason (stock and FIFO costs redone), edit history; RS: close a line with a note, cancel with a reason (admin); receiving warehouse / department list). Run once before it, by itself: `alter type public.doc_status add value if not exists 'voided';`
   18. `018_archive.sql` (Archive old data: the admin archives records dated before a month, the last 3 months stay live; archived records leave the working lists, are searched under Archive, and nobody can add, edit or void records dated before that month; a backup file downloads)
   19. `019_returns.sql` (Return / Backload, Damaged items and Disposal: returns wait for approval; Good items go back to stock at the cost they went out with, Damaged items go to Damaged items; stock can be tagged damaged; disposals of damaged items are approved before they apply). Run once before it, by itself: `alter type public.doc_type add value if not exists 'DMG'; alter type public.doc_type add value if not exists 'DSP';`
   20. `020_archive_damaged.sql` (Archive keeps a return or damaged tag live while some of its damaged items are not disposed yet)
   21. `021_return_split.sql` (one item of a slip can be returned on two lines, part Good and part Damaged)
   22. `022_damaged_fk.sql` (voiding a return or damaged tag also works after its disposal was voided or cancelled)
   23. `023_issue_on_approval.sql` (approving a WS / MDR / TS also releases it: the items go out of stock at approval and the slip can be printed; Special PO slips keep their own release step)
2. Create the first admin. In SQL Editor, run (change the name and password):
   ```sql
   select public._create_user('imhead', 'Full Name', 'Inventory Management Head', 'admin', true, '{}', 'TemporaryPassword123');
   ```
3. Under **Authentication → Sign In / Providers**, turn off **Allow new users to sign up**, and set the minimum password length to 8.
4. Put the project URL and publishable key in `config.js`.

## Putting it online (GitHub Pages, free)

1. The repository must be **public** (GitHub Free only hosts public repositories).
   No secret is stored in these files: the key in `config.js` is the publishable key, and all data is protected by sign-in and database security rules.
2. Upload these files to the GitHub repository (**Add file → Upload files**, then **Commit changes**).
   Include `.nojekyll` (an empty file that tells GitHub to serve the files as they are).
3. In the repository: **Settings → Pages → Source: Deploy from a branch → Branch: main, folder / (root) → Save**.
4. After 1–2 minutes the system is at `https://ariesroxas-pixel.github.io/bigben-ims/`. Every later upload goes online automatically.

To try it on a computer without hosting: the files must be opened through a web address, not by double-clicking `index.html`.
For example, run `python -m http.server 8080` in this folder, then open `http://localhost:8080`.

## Warehouse codes (official list, add more in Setup → Warehouses)

Codes are not case-sensitive when typed (`bbc-cwcons` works).

| Code | Warehouse | Slip numbering |
|---|---|---|
| BBC-CWCons | BBC Central Warehouse – Construction (main) | CW-##### |
| BBC-CWMaint | BBC Central Warehouse – Maintenance (main) | CWM-##### (own series) |
| BBB-RMCOPN | Batching Plant (RMC) – Operations | PS-RMCOPN-##### |
| BBB-RMCWHSE | Batching Plant (RMC) – Warehouse | PS-RMCWHSE-##### |
| BBB-RMPOPN | Raw Material Plant (RMP) – Operations | PS-RMPOPN-##### |
| BBB-RMPWHSE | Raw Material Plant (RMP) – Warehouse | PS-RMPWHSE-##### |
| BBB-RMAOPN | Asphalt Plant (RMA) – Operations | PS-RMAOPN-##### |
| BBB-RMAWHSE | Asphalt Plant (RMA) – Warehouse | PS-RMAWHSE-##### |
| BBB-CPSOPN | Concrete Product Solution – Operations | PS-CPSOPN-##### |
| BBC-RM | Robinsons Malolos Park Mall | PS-RM-##### |
| BBC-DTB | Daiichi Tanauan Batangas | PS-DTB-##### |
| BBC-HV | Herco Valenzuela | PS-HV-##### |
| BBC-CLMB3B | Calamba 3B | PS-CLMB3B-##### |
| BBC-MBT | Mabalacat (code to confirm) | PS-MBT-##### |
| BBC-URC | URC Pampanga (code to confirm) | PS-URC-##### |
