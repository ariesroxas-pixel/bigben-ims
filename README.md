# IM Big Ben Inventory Management System

One inventory system for the Central Warehouse and every plant and project warehouse of Big Ben Group.
Plain HTML, CSS and JavaScript files (no build step) with a Supabase database.

**Status:** Phase 2a. Sign-in with warehouse codes, warehouses, users and roles, item master and item requests (Phase 1), plus
stock on hand (FIFO), item movement, opening balances, Requisition Slips, Purchase Orders, PO receiving with printable RR,
projects, numbering and notifications (Phase 2a). WS / MDR / TS, site receiving, withdrawals and local purchase come in Phase 2b.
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
| `page-*.js` | One file per screen: dashboard, stock, rs, po, receiving, items, requests, warehouses, projects, numbering, opening, users, audit |
| `lines.js` | Item lines editor (RS, PO and later WS/MDR/TS) and the item movement (stock card) window |
| `supabase-2.45.4.js`, `xlsx-0.18.5.full.min.js` | Supabase and SheetJS libraries, kept here so the app works even where CDNs are blocked |
| `logo.png` | Big Ben logo |
| `001_…sql` to `005_…sql` | Database setup scripts, run in number order (already run on the IMBigbenSystem project) |
| `PROJECT_SCOPE.md`, `process-flow.html` | Scope document, process flows |
| `.nojekyll` | Empty file that tells GitHub Pages to serve the files as they are |

## How stock works

- Stock changes **only** through database functions (opening balance, receiving, and in Phase 2b releases and receipts). Nobody, not even an admin, can type a stock quantity directly.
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
