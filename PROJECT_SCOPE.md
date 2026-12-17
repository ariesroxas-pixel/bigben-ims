# Inventory Management System – Big Ben Group
## Project Scope & Architecture Document

| | |
|---|---|
| **Version** | 0.4 (process-flow review: official warehouse codes, approvals, notifications, tools, counts, month-end) |
| **Date** | 15 December 2026 |
| **System owner / maintainer** | Inventory Management Head's team (you) |
| **Target** | **Early-access (test) version in January 2027**, refined from your feedback |
| **Brand** | Big Ben logo (`logo.png`). **Keeps the current app's Charcoal + Gold theme** (`#2A2A2A` / `#D4A72C`) with light and dark mode |
| **Status** | Phase 1 delivered. Process flows reviewed (v0.4). Phase 2 next |

---

## 1. Purpose

Today each plant and project site runs its own inventory files. For example, the Central Warehouse keeps the monthly **Material Utilization Report (MUR, form F-IM-1.2b)** in Excel, and Raw Materials for Batching are in a separate system. This project replaces them with **one web-based inventory system for the whole company**.

Goals:
1. One source of truth for stock levels and stock value (FIFO) across all warehouses.
2. Track every Requisition Slip (RS) and Purchase Order (PO) until it is fully served.
3. Make withdrawals fast and controlled: type an RS#, approve, release, print a slip.
4. Show clearly **what needs to be purchased**: RS items that are out of stock, and items below their reorder point.
5. Generate the **MUR** and status reports automatically, instead of maintaining them by hand.
6. Keep a full audit trail of who did what, and when.

### 1.1 What the MUR sample showed (and how the system addresses it)

| Finding in the Excel file | How the system handles it |
|---|---|
| About **814 consumable item codes** in the Central Warehouse. Code prefixes act as categories (MCO, MPL, MEL, MRS, MPE, MTO, MFW, MCA, MSP) | Item codes are kept as-is. Categories come from the prefix |
| **125 different spellings** of destinations (for example "URC PAMPANGA" / "URC Pampanga", and Foster written 5 ways) | A **Project master list with Project Codes**. Users pick from the list instead of typing |
| Units are inconsistent (pcs / pcs. / pc, gal / gals, kgs / kilos) | A standard **unit of measure list** |
| Each withdrawal is recorded as `CW-37172 RS#40481` | The system issues **CW numbers** automatically, continuing from your current series, and links each one to the RS# |
| Deliveries are recorded as `PO#72793 DR#4744 SI#6498` | Receiving captures **PO#, DR# and SI#** |
| Some withdrawals use `JO#` / `TM#` instead of an RS# | A withdrawal can reference an **RS#, a JO#, or no document at all** (confirmed: common at project sites) |
| The Status Report tracks Fast / Slow / Non-moving items, minimum stocks, "Need to Purchase", rack location, days in warehouse and reservations | All of these are built in: reorder point, a purchase queue, bin/rack location, a movement classification report, and stock committed to open RSs |
| The "Item Status" column shows **backloads** (items returned from sites, for example "RLX Lagundi Backload") | A **Return / Backload** transaction |
| Daily counts and actual counts with variance | A **Stock Count** module. Variances become adjustments that need approval |
| `#VALUE!` errors and manual running balances | All balances are calculated by the database, so formula errors can't happen |

---

## 2. Scope

### 2.1 In scope (version 1)

| # | Module | Summary |
|---|---|---|
| 1 | **Users & roles** | Email and password login. Seven roles. Each Warehouseman is limited to their **designated warehouse** (§4). |
| 2 | **Locations & projects** | Stock-holding **warehouses** (Central, plants, project sites) and **Projects with Project Codes** (§6). |
| 3 | **Item master** | Item code, description, category, unit of measure, **item type (Consumable or Tool)**, unit cost, photo, barcode, reorder point and rack per warehouse, and legacy codes. |
| 3a | **Tools Inventory (per Tool ID)** | Every warehouse, plant and project has its own tools, each tracked **individually by Tool ID**. Status: **Available / Borrowed / Accounted To / In Transit (transfer) / Under Repair / Disposed** (§5.4). |
| 4 | **Requisition Slips (RS)** | Encoded by staff. Status: **Pending → Partially Served → Served** (or Cancelled). |
| 5 | **Purchase Orders (PO)** | Encoded by staff for monitoring. **Stock PO** (adds to warehouse stock) or **Special PO** (non-master items delivered to a project). Status: **Pending → Partially Served → Served**. |
| 6 | **Receiving** | Against a PO#, recording DR# and SI#. Stock POs create FIFO cost layers. Printable Receiving Report. |
| 7 | **Withdrawals (consumables)** | Type the RS# and lines fill in automatically. Then **approval**, release, FIFO deduction, RS status update, and a **printable Withdrawal Slip** (CW#). |
| 8 | **Transfers (tools and stock)** | Moves tools (by Tool ID) and stock between warehouses using a **Transfer Slip**. Flow: **approval → dispatched → received**. |
| 9 | **Returns / Backload** | Items returned from a project or site back into a warehouse. |
| 10 | **Adjustments** | Corrections for damage, loss or variance. **Approval required**. |
| 11 | **Stock Count** | Daily or periodic count sheets. Variances are posted as adjustments that need approval. |
| 12 | **Purchase Queue ("Need to Purchase")** | Lists (a) RS lines that can't be served because stock is short, and (b) items below their reorder point, with in-app notifications. |
| 13 | **FIFO costing** | Every issue consumes the oldest cost layers first. |
| 14 | **Barcode / QR** | Handheld scanner or phone camera. Printable item and rack labels. |
| 15 | **Reports & dashboard** | Includes the **MUR (F-IM-1.2b)** and the Inventory Status Report (§8). |
| 16 | **Audit log** | Automatic record of every change, with old and new values. |
| 17 | **Import / export** | Excel and CSV import for items, projects and opening balances. Excel and CSV export for every list and report. |
| 18 | **Printable forms** | Withdrawal Slip, Receiving Report, Transfer Slip, Special PO Delivery Slip and MUR, each with the **Big Ben logo and your form code and revision**. |

### 2.2 Out of scope (version 1)
- Offline mode. Internet is required (confirmed).
- Integration with accounting or ERP systems (confirmed not needed).
- Creating or approving POs. POs are encoded **for monitoring only**.
- Native mobile apps. The web app works in phone and tablet browsers.

### 2.3 Possible later phases
Expiry-date tracking (the Status Report has an expiration column), email notifications, finer per-user permissions (you'll send these later).

---

## 3. Tech Stack (free tiers first)

| Layer | Technology |
|---|---|
| Language | **TypeScript** |
| Frontend | **React + Vite**, Tailwind CSS + shadcn/ui, TanStack Query, React Hook Form + Zod |
| Backend | **Supabase (Free plan)**: PostgreSQL, Auth, Storage (item photos) |
| Security | Supabase **row-level security**: the database itself limits each user to their role and warehouse |
| Stock posting & FIFO | PostgreSQL functions, each running as a single transaction |
| Audit log | PostgreSQL triggers |
| Barcode | `@zxing/browser` (camera) and handheld scanners (they type like a keyboard) |
| Printing | Print-ready pages, which can also be saved as PDF from the browser |
| Excel | SheetJS |
| Testing | Vitest, Playwright, pgTAP (FIFO and permission tests) |
| Code | **GitHub Free**, private repository |
| Hosting (web pages) | **GitHub Pages (free)**, public repository (decided 16 Dec 2026). See §3.1 |

### 3.1 Free-tier notes (what to watch)

| Item | Free-plan limit | Plan |
|---|---|---|
| **Web hosting** | Supabase stores the **data and logins**, but it **does not host the web pages** (the screens users open). On GitHub Free, GitHub Pages only works with a **public** repository | **Supabase** for the database (confirmed). **GitHub Pages** serves the screens from the **public** repo (decided 16 Dec 2026). No secrets are in the code; data is protected by sign-in and row-level security. |
| **Supabase database** | 500 MB | Enough for several years of transactions at your volume |
| **Supabase storage** | 1 GB | Item photos will be compressed automatically before upload |
| **Supabase pausing** | Free projects **pause after 7 days with no activity** | Daily use prevents this. During the holidays, a small scheduled job will keep the project awake |
| **Supabase backups** | **No automatic backups** on Free | A **free nightly backup** via GitHub Actions, saved privately. Upgrade to Pro (about USD 25/month) before full production |

---

## 4. Users, Roles & Permissions

Each user has three settings: a **position** (job title), a **system role** (what they can do), and a **warehouse scope** (all warehouses, or only their assigned ones).

**Central Warehouse staff with access to all warehouses (confirmed):**

| Position | System role (proposed) | Scope |
|---|---|---|
| Inventory Management Head | Admin | All warehouses |
| Inventory Management Supervisor | Admin | All warehouses |
| Inventory Management Specialist | Staff | All warehouses |
| Inventory Management Associate | Staff | All warehouses |
| Inventory Accuracy Specialist | Staff *(or Auditor; please confirm)* | All warehouses |

You'll send the detailed access for each position later. Positions and scopes are settings, so they can change without new code.


About 35 users: about 10 office staff and about 25 warehousemen and aides.

| Role | Access | Location scope |
|---|---|---|
| **Inventory Management Head** | Admin | All warehouses |
| **Supervisor** | Admin | All warehouses |
| **Controller** | Admin | All warehouses |
| **Staff** | Edit (items, stock movements, inventory) | **Central Warehouse staff: all warehouses** (confirmed). Plant/site staff: their assigned warehouses |
| **Warehouseman / Aide** | Edit (items, stock movements, inventory) | **Only their designated warehouse** (confirmed) |
| **Auditor** | Read-only, plus audit log and exports | All warehouses |
| **Project Engineer** | Approves withdrawals (and transfers) for **their project site**. Read-only otherwise | Assigned project site(s) |
| **Plant General Manager** | Approves withdrawals (and transfers) for **their plant**. Read-only otherwise | Assigned plant(s) |
| **Viewer** | Read-only | All warehouses |

### 4.1 Permission matrix (baseline, confirmed for v1)

| Action | Head / Supervisor / Controller | Staff | Warehouseman | Auditor | Viewer |
|---|:-:|:-:|:-:|:-:|:-:|
| Manage users, warehouses, projects, categories | ✅ | – | – | – | – |
| Create / edit items | ✅ | ✅ | ✅ | – | – |
| Encode RS / PO | ✅ | ✅ | ✅ | – | – |
| Receive stock | ✅ | ✅ | ✅ (own warehouse) | – | – |
| Create withdrawal / transfer / return | ✅ | ✅ | ✅ (own warehouse) | – | – |
| **Approve** withdrawal, transfer, adjustment | ✅ | – | – | – | – |
| Release withdrawal / dispatch / receive transfer | ✅ | ✅ | ✅ (own warehouse) | – | – |
| Encode stock count / propose adjustment | ✅ | ✅ | ✅ (own warehouse) | – | – |
| Cancel / reverse a posted transaction | ✅ | – | – | – | – |
| View stock, RS/PO, reports | ✅ | ✅ | ✅ (own warehouse) | ✅ | ✅ |
| View FIFO cost and stock value | ✅ | ✅ | ✅ | ✅ | ✅ |
| Export to Excel/CSV | ✅ | ✅ | ✅ | ✅ | – |
| View audit log | ✅ | – | – | ✅ | – |

Permissions are stored **per role in the database**, so when you send per-staff access changes I can adjust them without rebuilding the app.

---

## 5. Key Business Workflows

### 5.1 Requisition Slip (RS)
1. Staff encodes the RS: RS#, **project (by Project Code)**, requested by, date, date needed, purpose, and line items.
2. Status updates automatically from the served quantities: **Pending → Partially Served → Served**. Only an Admin can set **Cancelled**, and must give a reason.
3. If an RS line can't be fully served because stock is short, the shortfall goes to the **Purchase Queue** (§5.8).

### 5.2 Withdrawal: consumables only (Withdrawal Slip, CW#)
1. Staff or Warehouseman chooses the reference type:
   - **RS#**: the project and the **unserved quantity** of each line fill in, with stock on hand shown next to each line.
   - **JO#** or **No reference** (common at project sites): the user picks the **project** and enters the **purpose** (both required), then adds items by scanning or searching.
2. The user enters the quantities to release (partial releases are allowed) and submits. Status: **For Approval**.
3. Head, Supervisor or Controller **approves**.
4. The Warehouseman **releases** the items. The system deducts stock using **FIFO** (negative stock is blocked) and updates the RS status.
5. The user prints the **Withdrawal Slip (CW-#####)** with the logo, form code, and signature blocks: *Requested by / Approved by / Released by / Received by*.

### 5.3 Purchase Orders – two types

| | **Stock PO** | **Special PO** |
|---|---|---|
| Items | In the **item master** | **Non-master** items (free-text description) |
| Deliver to | Warehouse stock | A specific **project** |
| On receipt (PO#, DR#, SI#) | Adds to warehouse stock and creates a FIFO layer at the PO cost | Recorded as **"received – for delivery"**. Not counted in stock value |
| Next step | Available for withdrawal or transfer | Warehouse **delivers it to the project**, with a printable Special PO Delivery Slip |
| PO "Served" when | Fully received | Fully delivered to the project |

### 5.4 Tools Inventory (tracked by Tool ID)
Every warehouse, plant and project has its own tools. Each tool has a unique **Tool ID** and is tracked individually, like stock but one by one.

| Movement | Meaning | Tool status after | Printable form |
|---|---|---|---|
| **Borrowed** | Lent short-term to a person or project, expected back (with a due date) | Borrowed, then Available on return | Tool Borrower's Slip |
| **Accounted To** | Assigned to an accountable person, who is responsible until it is returned | Accounted To (custodian named) | Tool Accountability Form |
| **Transfer** | Moves to another warehouse, plant or project's tool inventory (§5.5) | In Transit, then Available at the new location | Transfer Slip |
| **Return** | Tool comes back, with a condition check (good / damaged) | Available or Under Repair | – |
| **Repair / Dispose** | Admin-approved status change | Under Repair / Disposed | – |

- Each tool record has: Tool ID, description, category, brand/model, serial no., acquisition date and cost, **current location**, **status**, **current custodian or borrower**, condition, and photo.
- **Tool history** shows every borrow, accountability, transfer and return for that Tool ID.
- Reports cover **tools per warehouse**, **overdue borrowed tools**, and **tools accounted to each person**.
- Tools are **not** included in the consumables MUR or FIFO stock value. They have their own register.

### 5.5 Transfer: tools and stock (Transfer Slip)
Tools move by Tool ID, and consumable stock moves by quantity.
1. The source warehouse creates the Transfer: destination warehouse, items and quantities. Status: **For Approval**.
2. An Admin **approves** it (confirmed).
3. The source warehouse **dispatches** it. Stock leaves the source (FIFO cost) and shows as **in transit**.
4. The destination warehouse **receives** it, recording any shortage. Stock enters the destination at the same cost.
5. A printable **Transfer Slip** is available.

### 5.6 Return / Backload
A project or site returns items to a warehouse. The return references the original CW# or Transfer Slip where possible. Items go back into stock at their original cost.

### 5.7 Adjustment & Stock Count
- **Stock Count:** the user generates a count sheet for a warehouse, filtered by rack or category if needed, and enters the actual counts. The system shows the variance against the system quantity.
- Variances, and any manual adjustments, need **Admin approval** before they post.

### 5.8 Purchase Queue ("Need to Purchase")
A live list that answers **"what do we need to buy?"**:

| Source | Example |
|---|---|
| **RS shortfall** | RS#42253 needs 50 bags of cement but only 10 are in stock, so 40 are added to the queue, linked to RS#42253 |
| **Below reorder point** | Welding Rod 6013: 85 kg on hand against a 100 kg minimum, so it's added to the queue |

- Notifications appear on the dashboard and in a notification bell for the office roles.
- When a **PO is encoded** for a queued item, it is marked **"In PO"**. When the PO is received, it leaves the queue.
- Exportable to Excel, for your purchasing team.

---

## 6. Locations, Warehouses & Projects

### 6.1 Warehouses (hold their own stock)

Official codes (review v0.4). More can be added in Setup → Warehouses. Each warehouse already has stock today; it will be loaded as **opening balances**.

| Code | Warehouse | Type | Slip numbering |
|---|---|---|---|
| BBC-CWCons | BBC Central Warehouse – Construction (**main**) | Central | CW-##### |
| BBC-CWMaint | BBC Central Warehouse – Maintenance (**main**) | Central | CW-##### |
| BBB-RMCOPN | Batching Plant (RMC) – Operations | Plant | PS-RMCOPN-##### |
| BBB-RMCWHSE | Batching Plant (RMC) – Warehouse | Plant | PS-RMCWHSE-##### |
| BBB-RMPOPN | Raw Material Plant (RMP) – Operations | Plant | PS-RMPOPN-##### |
| BBB-RMPWHSE | Raw Material Plant (RMP) – Warehouse | Plant | PS-RMPWHSE-##### |
| BBB-RMAOPN | Asphalt Plant (RMA) – Operations | Plant | PS-RMAOPN-##### |
| BBB-RMAWHSE | Asphalt Plant (RMA) – Warehouse | Plant | PS-RMAWHSE-##### |
| BBB-CPSOPN | Concrete Product Solution – Operations | Plant | PS-CPSOPN-##### |
| BBC-RM | Robinsons Malolos Park Mall | Project site | PS-RM-##### |
| BBC-DTB | Daiichi Tanauan Batangas | Project site | PS-DTB-##### |
| BBC-HV | Herco Valenzuela | Project site | PS-HV-##### |
| BBC-CLMB3B | Calamba 3B | Project site | PS-CLMB3B-##### |

*Names and slip prefixes are my reading of the codes; confirm or correct them (see §12).* Central Warehouse items: Construction and Office Supplies rack settings are under BBC-CWCons, Maintenance under BBC-CWMaint.

### 6.2 Projects (charge-to destinations)
The MUR shows withdrawals to many more projects than the stock-holding sites above, for example Foster Dry Warehouse, Premium Feeds Umingan, Fisherfarm, DPWH Drainage Canal, Rebisco Magalang and NPC. These go into a **Project master list** (Project Code, name, client, status Active/Closed), so every RS and withdrawal is charged to a proper project and the reports group them correctly.

---

## 7. Data Model (Supabase / PostgreSQL)

**Master data**
| Table | Key fields |
|---|---|
| `profiles` | user id, full name, employee no., **position**, **system role**, **scope (all / assigned warehouses)**, is_active |
| `user_warehouses` | user ↔ designated warehouse(s) |
| `warehouses` | code, name, type, address, is_active |
| `projects` | **project code**, name, client, linked warehouse (if it's a site), status |
| `categories` | code prefix (MCO, MPL, MEL…), name |
| `units_of_measure` | code, name, plus aliases (pcs. → pcs) used during import |
| `items` | **item code**, description, category, UOM, **item_type (consumable / tool)**, barcode, photo, latest cost, is_active |
| `item_warehouse_settings` | item, warehouse, **reorder point (minimum stock)**, reorder qty, **rack / bin** |
| `item_legacy_codes` | item, warehouse, old code |
| `suppliers` | name (for PO and receiving reference) |
| `document_series` | doc type + warehouse → prefix and next number (for example CW-37xxx continuing your series) |
| `form_templates` | doc type → form code (for example F-IM-1.2b), revision, effective date |

**RS / PO / purchase queue**
| Table | Key fields |
|---|---|
| `requisitions` / `requisition_lines` | RS#, project, dates, purpose, status / item, qty requested, **qty served** |
| `purchase_orders` / `purchase_order_lines` | PO#, **po_type**, supplier, deliver-to, linked RS#, status / item or description, qty ordered, **qty received**, **qty delivered**, unit cost |
| `purchase_queue` (view) | RS shortfalls and below-reorder items, with In-PO status |
| `notifications` | user, message, link, read/unread |

**Stock & FIFO**
| Table | Key fields |
|---|---|
| `stock_transactions` | doc no., **type** (receipt, withdrawal, transfer_out, transfer_in, return, adjustment, count_variance, opening_balance, special_receipt, special_delivery), warehouse, to-warehouse, project, RS#/PO#/DR#/SI#/JO#, **status** (draft, for_approval, approved, posted, cancelled), created/approved/posted by and time |
| `stock_transaction_lines` | item, qty, unit cost, total cost |
| `fifo_layers` | item, warehouse, date received, qty received, **qty remaining**, unit cost |
| `fifo_consumptions` | issue line ↔ layer, qty, cost |
| `stock_balances` | item, warehouse, **qty on hand**, **FIFO value**, last movement date |
| `tools` | **Tool ID**, item/description, brand/model, serial no., acquisition date and cost, **current warehouse**, **status**, **custodian / borrower**, condition, photo |
| `tool_movements` | Tool ID, **type** (borrow, account_to, transfer, return, repair, dispose), from/to warehouse, person, project, due date, condition, approved by, slip no., time |
| `stock_counts` / `stock_count_lines` | warehouse, date, counted by / item, system qty, actual qty, variance |
| `audit_log` | table, record, action, old/new values, user, time |

**Integrity rules:** stock only changes through the posting functions. Posted documents are never deleted, only reversed. Negative stock is blocked. RS and PO statuses are always calculated, never typed.

---

## 8. Reports & Dashboard

**Dashboard:** stock value per warehouse, **Purchase Queue count**, pending approvals, open RS and PO, low-stock items, and today's movements.

| Report | Notes |
|---|---|
| **Material Utilization Report (MUR) – F-IM-1.2b** | Same layout as your Excel: per item, beginning balance, receipts (qty / from / date / cost), issues (qty / project / date / cost), ending balance, remarks (CW#, RS#, PO#, DR#, SI#). Filter by warehouse, period and Consumable/Tool. Printable and exportable |
| **Inventory Status Report** | Item, beginning balance, new delivery, issued, ending balance, minimum stock, status (Stocks / **Need to Purchase**), **Fast / Slow / Non-moving**, rack, days in warehouse, committed to open RS |
| **Purchase Queue** | RS shortfalls and below-reorder items, with In-PO status |
| **RS Monitoring** | Pending / Partially Served / Served, by project |
| **PO Monitoring** | Stock PO vs Special PO, by status, supplier and project |
| Stock on Hand & FIFO Valuation | By warehouse, category, as-of date |
| Stock Card / Movement History | Per item and warehouse |
| Most Issued Items / Consumption per Project | By period |
| Stock Count Variance | By count date and warehouse |
| **Tools Register** | Each tool by warehouse and status, with custodian or borrower |
| **Tool History** | Every movement of one Tool ID |
| **Overdue Borrowed Tools / Tools Accounted per Person** | For follow-up and clearance |
| Transaction Register & Audit Log | |

All reports export to Excel and CSV.

---

## 9. Data Migration

1. **Central Warehouse first.** Import the item master from the MUR: about 814 codes, with units standardized and categories taken from the prefixes.
2. **Projects:** build the Project master list from your official codes, and map the 125 destination spellings in the MUR to it (I'll prepare the mapping sheet for you to check).
3. **Other warehouses:** each plant or site sends its file. Items are matched to the master codes, and old codes are kept as legacy codes.
4. **Opening balance:** quantity and unit cost per item and warehouse **as of a cut-off date**. These become the first FIFO layers.
5. **Dry run** on test data, then sign-off, then the final import.

I'll provide an **import template (.xlsx)** once this scope is approved.

---

## 10. Delivery Plan

Target: **an early-access version in January 2027**, so your team can try it, identify adjustments, and shape the next version.

| Phase | Target dates | Deliverables |
|---|---|---|
| **0 – Setup** | 10–16 Dec 2026 | ✅ Scope, GitHub repo, Supabase (Free) dev project |
| **1 – Foundation** | 10–15 Dec | ✅ Sign-in with warehouse code, roles, warehouses, users, item master and import, item requests, audit log. **1.1:** official codes, auto-open single warehouse, 30-min idle sign-out |
| **2 – Core stock** | 16 Dec – 9 Jan 2027 | **2a ✅ (16 Dec):** numbering, projects, opening balances, FIFO stock on hand, item movement, RS, Stock / Special PO, receiving with RR print, notifications. **2b ✅ (16 Dec):** WS / MDR / TS with IM Head approval and printing, site receiving by WS#/MDR#/TS# with discrepancies, withdrawals, local purchase, not-yet-received alerts (1 / 3 days) |
| **3 – Control** | 9–23 Jan | Tools (Tool ID, accountability, borrower logsheet, repair), transfers with auditor confirmation, returns / backload / damaged / disposal, Reorder Point page and purchase queue with item movement, stock counts (blind / daily / monthly), adjustments |
| **4 – Early access** | 23–31 Jan | MUR with sign-off and month lock, Special PO per project report, dashboard, opening balances loaded, training, feedback list |
| **5 – Version 1 completion** | Feb – Mar 2027 | Raw materials for Batching, fuel and lubricants, equipment / vehicle charging, expiry tracking, **email** notifications |

Each phase ends with a demo for your approval.

---

## 11. Project Structure

All files sit in **one folder** (no subfolders), so they can be uploaded to GitHub through the website (D36):
`index.html`, `config.js`, `app.css`, `app.js`, `lib.js`, one `page-<screen>.js` per screen, the two library files, `logo.png`, the numbered `.sql` database scripts, this document and `process-flow.html`. Coded slip prints (WS, MDR, TS) are in `print-forms.js`; void / correct dialogs and edit history in `edits.js`.

---

## 12. Open Items

| # | Question | Needed for |
|---|---|---|
| 1 | **Codes for Mabalacat and URC Pampanga** (added as BBC-MBT and BBC-URC for now) | Phase 2b |
| 2 | **Which main warehouse continues the old CW-##### numbers** (set: BBC-CWCons continues CW-36847; BBC-CWMaint starts CWM-00001). Also the MDR and TS numbers. Change in Setup → Numbering | Phase 2b |
| 3 | **Opening balance files:** one Excel per warehouse (template in Setup → Opening balances), as of 31 Dec 2026 | Phase 4 |
| 4 | **Form codes and revisions** for WS, MDR, TS, RR, accountability form and borrower logsheet (MUR is F-IM-1.2b Rev. 0) | Phase 2b–3 |
| 5 | **Detailed access per position** (to come). Who is "Officers" in notifications (now: admins) | Phase 2b |
| 6 | **Email notifications** need a free email-sending service (e.g. Resend free tier). In-app notifications are in place | Phase 5 |
| 7 | Raw Materials system code (Batching) | Phase 5 |

---

## 13. Decisions log (since v0.3; D17–D34 from the process-flow review, 15 Dec 2026)

| # | Decision | Effect on the design |
|---|---|---|
| D1 | **Sign-in, then Warehouse Code.** After logging in, the user enters the code of the warehouse they will work in | A code is accepted **only if the user is assigned to that warehouse**. Central Warehouse staff can enter any code and switch without logging out. The active warehouse is always shown on screen |
| D2 | Every warehouse has its own stock. **Central Warehouse is the main warehouse** and supplies the others | Same screens in every warehouse. Central has the extra "send to warehouse" step |
| D3 | **Plant/site receiving from Central:** type the **WS#** received, then enter the **actual quantity received per line** | WS lines fill in with the quantities Central sent. Stock stays **in transit** until received. Any difference (short, over, damaged) is flagged for resolution |
| D4 | **Projects make local purchases** | New **Local Purchase** page: supplier, OR/SI#, items, qty, unit cost. Adds to the site's own stock as a new FIFO layer |
| D5 | **Items are released by the assigned warehouseman** of each project or plant | The release button only appears for warehousemen assigned to that warehouse |
| D6 | Existing **Central Warehouse system code** and **Raw Materials system code** will be shared | Reviewed before Phase 1, to reuse their logic and plan the data migration |
| D7 | **WS# receiving differences** are resolved by **Central Warehouse staff and officers** | A flagged difference stays open on Central's "Receiving Discrepancies" list until Central staff or officers resolve it, by correcting Central's stock or adjusting the WS. Every resolution is logged |
| D8 | **Local purchases are handled by Site Engineers.** The warehouse only **records** local purchase transactions for stock items and tools | The Local Purchase page records the purchase (Site Engineer named as purchaser, supplier, OR/SI#, items, cost). It adds the items to the site's stock or tools register. No purchase approval step in the system |
| D9 | **Sites can add new items**, but the **IM Head must approve** the item code and description, so they stay aligned with CW codes | New **Item Request**: the site proposes a description, unit and category. The IM Head approves it, assigning or correcting the CW-aligned code, or merges it into an existing item. The item can't be used in a transaction until approved |
| D10 | **Withdrawal approvers:** Project sites need the **Project Engineer or IM Head**. Plants need the **Plant General Manager or IM Head** | Two new approver roles, each limited to their own warehouse: **Project Engineer** for a project site, **Plant General Manager** for a plant. The IM Head can approve for every warehouse |
| D11 | **Plants and sites have their own WS series**: `PS` + project/plant code + series number | Each warehouse gets its own numbering in `document_series` (exact format to confirm, e.g. `PS-URC-00001`). Central keeps `CW-#####` |
| D12 | **Transfer and withdrawal approvers:** at plants, the General Manager and IM Head are the same person. At project sites, **engineers assigned to each project** approve | Approver role is assigned per warehouse. A project can have several engineer-approvers |
| D13 | Raw Materials system code will come later. Review the **Central Warehouse system first** | See §15 |
| D14 | Sites **receive using the WS#, MDR# or TS#** that Central released with | "Receive from Central" accepts a WS#, MDR# or TS#, and the lines fill in from that release |
| D15 | Every plant and project gets a **code**. Its WS series is `PS-<code>-#####` (e.g. `PS-URC-00001`) | Codes are created in Warehouses setup. Each warehouse's numbering is separate |
| D16 | **Approach confirmed:** rebuild using the current Central Warehouse app as the blueprint, with all the changes above, keeping its theme | Same screens and workflow, multi-warehouse database, data migrated from `fs_docs` |
| D17 | **Sign-in:** last code remembered; a warehouseman with one warehouse goes **straight in**. **Admins open every warehouse.** **Signed out after 30 minutes** without activity | ✅ Done in Phase 1.1 |
| D18 | **Official warehouse codes** (§6.1). Two main warehouses: **BBC-CWCons** and **BBC-CWMaint**. More can be added. Each warehouse's current stock is loaded as opening balances | ✅ Codes done. Codes may contain dashes, typed in any case |
| D19 | **Central release flow:** CW encodes RS and PO → CW prepares WS / MDR / TS → **IM Head approves** → release (posted to the books) → print WS / MDR / TS | No WS, MDR or TS leaves Central without IM Head approval |
| D20 | **Document meaning at the receiving site:** **WS** = warehouse stock, added to the receiving warehouse's books. **MDR** = Special PO items (held at Central), added to the project / plant books on receipt. **TS** = tools | Site receiving posts each type to the right register |
| D21 | **Not yet received** → notify the receiving warehouseman, the officers and the sender | In-app notifications (email later). Days: see §12 #2 |
| D22 | **Local purchase:** monitoring page, every LP **notified to the IM Head** (no peso limit), and **charged to the project budget report** | |
| D23 | **Item requests:** approved by admins. The requesting site is notified of the approved code | |
| D24 | **RS:** the signed RS paper is enough (no approval in the system). A new RS **notifies the warehouseman**. Each RS belongs to one of the two main warehouses | |
| D25 | **Withdrawal:** IM Head approval (see §12 #1). Record **received by / delivered by**. RS items are charged to the RS's intended warehouse / project, no re-charging | |
| D26 | **Stock PO receiving:** every delivery **notifies the Supervisor, Head and Officers** to check and verify. **Quantity above the PO is blocked.** Inspected by the warehouseman. **DR / SI required** | |
| D27 | **Special PO:** every item must have an **item code**. Warehouseman prepares MDR or TS → IM Head approves → release. Same MDR and TS coded forms as today. The project's warehouseman confirms receipt | |
| D28 | **Reorder Point page:** all stock items with their stock status. "Need to purchase" notifies the warehouseman to raise an RS, with a **suggested RS qty**. Managed by the Supervisor and Inventory Controller; **Purchasing gets a read-only login**. Every RS carries the **item movement history** for purchasing | |
| D29 | **Transfers:** 3-day in-transit alert. Adjustments by admins, reviewed by auditors. **Transfers are confirmed by an Auditor.** Tools **under repair** notify the warehouseman and auditor until repaired | |
| D30 | **Tools:** Tool ID = **3 letters + 5 digits** (existing IDs kept). **Accounted only to a person**, accountability form updated per tool. **Borrowing is for 1 day**, borrower logsheet updated daily. **Accountability check when a person resigns** | |
| D31 | **Returns:** backload to Material Turnover approved by an admin or the Site Engineer. Damaged items tagged by the warehouseman; **disposal approved by the Site Engineer or IM Head**. A TS is enough for tool returns. **All tool transfers need auditor approval** | |
| D32 | **Stock count:** **blind** for warehousemen, not blind for auditors. Items that moved today are counted daily. Auditors count on a monthly schedule. Variances approved by the IM Head | |
| D33 | **Month-end:** changes after the lock need admin approval. MUR **prepared by the warehouseman, checked by Audit / Supervisor, approved by the IM Head**. **Special PO per project report:** PO items received vs issued, item cost, total cost, total consumption per project | |
| D34 | **Added to version 1:** new item approval (✅), raw materials for Batching, disposal / scrap, expiry dates, email notifications, fuel and lubricants, equipment / vehicle charging | Phase 5 (see §10) |
| D35 | **Hosting on GitHub Pages** instead of Cloudflare; the repository is made public | Site at `ariesroxas-pixel.github.io/bigben-ims` |
| D36 | **One folder, no subfolders**: the GitHub website upload only accepts files | ✅ Done |
| D37 | **Supabase project moved** to *IMBigbenSystem* (16 Dec 2026). Newer projects need explicit table access (`004_grants.sql`) | ✅ Done |
| D38 | **Withdrawal / release approval:** the IM Head approves in every warehouse; at project sites the **Project Engineer** and at plants the **General Manager** can also approve | `can_approve()`: admin anywhere, approver in their own warehouse |
| D39 | **Not-yet-received alert:** reminder after **1 day**, overdue after **3 days** (also notifies officers and the sender) | Phase 2b |
| D40 | **Each main warehouse has its own series** (and every warehouse numbers its own WS, MDR, TS, RR, LP, ADJ, RET) | ✅ Setup → Numbering |
| D41 | **OPN = raw materials consumption, WHSE = consumables.** Mabalacat and URC Pampanga are **still open** | ✅ Re-added |
| D42 | **Opening balances as of 31 Dec 2026, then monthly cut-off.** No transaction can be dated on or before a warehouse's opening balance date | ✅ Opening balance import; month lock in Phase 4 |
| D43 | **RS and receiving forms follow the old CW app.** RS: RS#, date, WS / work order #, delivery location, date needed, priority, requested / picked up / encoded by, and per line the WS#, qty and date for items already issued before encoding. Receiving: RR#, date, RS#, PO#, DR/SI/CI/invoice # (required), supplier, requestor, approver, received / inspected by, plate #; per line qty delivered, status (Accepted / Partially Accepted / Rejected), qty accepted, unit price. Only the accepted qty goes into stock; the unit price becomes the item's latest cost | ✅ Phase 2a.1 |
| D44 | **PO form follows the old CW app, and a delivery can be received without encoding the PO first.** Encode PO (full page): PO#, PO date, supplier, type, RS#, project, business unit (BUILDERS / CONSTRUCTION), category intended for (Construction / Maintenance / Office Supplies), terms, remarks; per line qty ordered, unit cost, total, delivered, remarks. In Receive delivery, an encoded PO# loads its balances (over-PO blocked); a new PO# lets the warehouseman type the items and the PO is recorded from the delivery (ordered = delivered, so rejected qty stays as PO balance) | ✅ Phase 2a.2 |
| D45 | **Each warehouse handles set item categories.** BBC-CWCons (Construction main warehouse): Construction and Office Supplies only. BBC-CWMaint: Maintenance only. Warehouses with none set can use every item. Item lists, item master, stock, opening balance and PO category follow it, and the database refuses other items on RS, PO, stock and rack / min. Admin sets it in Setup → Warehouses | ✅ Phase 2a.3 |
| D46 | **Every warehouse has its own item list; BBC-CWCons and BBC-CWMaint stay the main warehouses.** Main warehouses automatically list every active item of their categories (new items included) and can't remove them. Plants and sites list only items added from the master list (Items → Add to item list, opening balance upload, an item added by the IM Head while in that warehouse, or an approved item request from it). An item can leave a list only when that warehouse has none on hand. RS, PO and stock refuse items not on the warehouse's list | ✅ Phase 2a.4 |
| D47 | **Each warehouse uploads its own item list; new items go into the master list that the officers see.** Upload (Code, Description, Category, U/M, Unit cost, Location, Min stock, Notes): codes already in the master list are added to the warehouse's list; new codes are added to the master list (marked with the source warehouse) and to the list, and admins / CW office staff are notified; rows without a code become item requests for the IM Head. Items from a plant / site upload are not added to the main warehouse lists automatically. Officers (everyone except warehousemen) see Items → Master list | ✅ Phase 2a.5 |
| D48 | **Issuing flow:** a WS / MDR / TS gets its number when saved and goes **For approval** (the approvers of that warehouse and admins are notified). After approval the warehouse **releases** it: stock goes out FIFO and the RS is served. Sent to a warehouse → **In transit** until that warehouse receives it by slip number (Issuing → Receive from Central); issued to a department / person → done. A received quantity that differs from the slip needs a remark and creates a **receiving discrepancy** that the sending warehouse resolves (return to stock, write off, deduct from stock, or noted). **Local purchase** (OR/SI, supplier, purchased by) adds stock at once and notifies the admins. Not-yet-received alerts run every day at 8 AM. BBC-CWMaint numbers: CWM-, MDR-CWM-, TS-CWM- (changeable in Numbering) | ✅ Phase 2b |
| D49 | **Every RS encoded by staff appears for withdrawal.** Issuing shows "RS waiting for withdrawal" (each open RS with a Make WS / MDR button), the Ref no. on the WS / MDR / TS form is a list of the open RS, and the RS page has "Make WS from this RS". Picking an RS loads its items with the quantity still to withdraw, its project, the receiving warehouse (delivery location) and the receiver. Quantities already on slips waiting for approval or release are reserved, so one RS balance can't go on two slips | ✅ Phase 2b.1 |
| D50 | **RS monitoring and Find RS** (tabs under Requisition Slips). Monitoring: totals (pending / partially served / served / overdue / cancelled), a per-project table with % of quantity served, and the RS of the chosen project or status, with date needed, days open and progress; export to Excel (RS sheet and RS items sheet). Overdue = date needed has passed and the RS is not fully served. Find RS: by RS number, or by item code / description; shows each item with requested, served, balance, its WS / MDR / TS (and their status), its PO (delivered / ordered), and an item status (Pending, On slip for approval, Approved to release, On PO not yet delivered, Partially served, Served) | ✅ Phase 2b.2 |
| D51 | **The Central Warehouse app is the baseline; IMS additions are extra.** Every CW feature is rebuilt in 5 batches: (1) company and report details, stock status and reorder point, stock card with cost layers, item tracing, CW dashboard, access levels; (2) reports: MUR, Daily MUR, stock status, receiving and issuance registers, per business unit / site; (3) adjustments, physical count sheet, approvals, daily count; (4) Special PO held and released on MDR / TS, PO and MDR / TS monitoring, void / edit with reason, CW slip fields; (5) archive | Batch 1 ✅ |
| D52 | **Moving the old CW data.** The old app keeps everything in one Supabase table (fs_docs: path, col, data). The owner exports it (without users) and it is imported once at cut-over: items split by category (Maintenance → BBC-CWMaint; Construction and Office Supplies → BBC-CWCons), stock and FIFO cost layers as opening balances, open RS (split per warehouse if mixed), Special PO items waiting for release, history for reports and item tracing, numbering continued | Waiting for the export |
| D53 | **Reports as in the CW app** (Records → Reports): Material utilization (beginning, each receipt and issue, ending, per item and grand total), Daily MUR (withdrawal slip lines by category, printed on the MUR form with form code, period covered, site location and 3 signatories), Stock status (beginning, new delivery, issued, adjusted, ending, minimum, reorder point, status, Fast / Slow / Non moving, suggested order, value), Receiving register (printed as Material Receiving Report), Issuance register, Per business unit / project site. Filters: from / to, category, only items with movement. Excel with company header rows and signatories | ✅ CW batch 2 |
| D54 | **Adjustments and counts as in the CW app** (Stock → Adjustments, Stock → Daily count). Adjust stock: physical count (actual vs system), add or deduct, with reason (physical count variance, damaged, expired, lost / missing, found / returned, encoding correction, other) and remarks; stock added takes a new cost layer at the cost entered, stock deducted leaves at FIFO cost. Only admins and auditors adjust: an admin's adjustment applies at once, an auditor's waits for an admin (approve re-checks a count against the stock at that moment; reject with a note). One pending adjustment per item; no future dates; stock can't go below zero. Physical count sheet per category and location (print, Excel, save variances as adjustments). Daily count: the items that moved on a day, per category, recorded by warehouse staff; variances go to admins / auditors, who turn a line into an adjustment. Adjustment history per month with print and Excel; dashboard shows pending adjustments | ✅ CW batch 3 |
| D55 | **CW app update (build extras-5) carried over**: Receiving list has From / To dates, a Category filter and column, Find that also searches items and categories, Lines and Amount columns, and Print list / Excel that follow the filters (with a category chosen, only that category's lines). The sign-in, change-password and warehouse screens have the Dark / Light mode button too | ✅ |
| D56 | **Special PO as in the CW app** (Special PO menu): a Special PO needs a project, business unit and category; its delivery is received on an RR like any other but the items do **not** go into stock: they wait under Special PO until released to the project on an MDR or TS (partial releases allowed, never more than the balance; WS can't release them). Release form with date / time, from, to warehouse or business unit, project, plate #, RS #, released / delivered / approved / received by. PO monitoring (status per line: pending, partially released, released, rejected; Excel, print, Receiving Log on form code) and MDR / TS monitoring. MDR prints 3 copies on one landscape page and TS 2 copies, on their form codes | ✅ CW batch 4a |
| D57 | **Void and correct with a reason, as in the CW app.** *Void* (admin only, reason required): the RR / WS / MDR / TS / LP stays on record marked VOIDED with the reason; its stock is taken back exactly (FIFO layers restored), RS served, PO received and Special PO released quantities go back. An RR can't be voided while its stock was already issued (void those slips first, or adjust). *Correct* (warehouse staff and admin, reason required): details of any posted slip; RR lines (delivered / status / accepted / price) and WS / MDR / TS stock lines (until received at the site) with stock and FIFO costs redone; Special PO releases: details and remarks only. Every correction and void is kept in the slip's history (who, when, reason, old → new); lists filter Active / Voided / With corrections; prints show VOIDED. WS form: time, receiving warehouse / department from a list (add new), business unit, approved by; WS prints in the F-IM-2.1a layout (2 copies). RR: inspected-by list. RS: admin closes a line's balance with a note (reopen allowed) and cancels an RS with a reason; closed lines leave the WS form and monitoring | ✅ CW batch 4b |
| D58 | **Archive old data, as in the CW app** (Admin → Archive Old Data). The admin picks a month (the last 3 months always stay live); slips, RS, PO, adjustments and daily counts of every warehouse dated before it are archived and a backup file (JSON) downloads. Finish first: slips waiting for approval / release / receipt, pending adjustments, open discrepancies. Kept live even if older: open RS, PO with items still to deliver, Special PO items still to release, opening balances. Afterwards nobody can add, edit, correct or void anything dated before that month. Archived records leave the working lists; everyone searches them under Archive (RR, issued slips, LP, RS, PO, adjustments, daily counts, an item's stock movements; Excel) and opens them read-only. Unlike the CW app the stock movements stay in the database, so stock on hand, stock cards and reports keep the full history | ✅ CW batch 5 |
| D59 | **Sidebar layout** (corrected 16 Dec 2026, same as the Central Warehouse app): charcoal sidebar; white logo card with "IM BIG BEN" and "Inventory Management System"; Dashboard, then Transactions (Receiving, Requisitions, Issuance, Purchase Orders, Adjustments, Daily Count), Records (Reports, Items, Beginning Balance, Archive) and Admin (Users, Settings), each with its CW icon; the open section is a gold pill and its other screens show under it (Issuance: Issue items = new WS / MDR / TS with the RS waiting for withdrawal, Withdrawal slips = the list of slips · Receiving: RR, Receive from Central, Local purchase, Return / Backload, Discrepancies · Purchase Orders: PO, Special PO · Adjustments: Adjustments, Damaged items · Items: Stock on Hand, Item list, Master list, Item requests · Users: Users, Audit Log · Settings: Company & reports, Numbering, Warehouses, Projects); badges for items waiting; name, position, access level, Change password and Sign out at the bottom | ✅ |
| D60 | **Return / Backload, Damaged items, Disposal** (Batch 6): a return is recorded against the WS / MDR / TS it was issued on (up to what was issued, at the cost it went out with) or without a slip (latest cost); each line is Good or Damaged; it waits for the IM Head or the warehouse's approver; on approval Good items go back to stock and Damaged items go to Damaged items. Warehouse staff can tag damaged stock (taken out of stock at once at FIFO cost, IM Head notified). Damaged items are disposed by a disposal that is approved first: scrap / sold as scrap, thrown away, returned to supplier, or back to stock (repaired). Return slip, damaged report and disposal print; admin can void (in order: disposal, then return / tag, then the issue slip) | ✅ |
| D61 | **CW screens for Receiving, Requisitions and Issuance** (16 Dec 2026): sidebar sub-menus as in the CW app. Receiving: Receive delivery, Receiving reports (dates default to the last month, Status, Category, Find, Print Receiving Log on form F-IM-1.1, Excel, View); Receive from Central, Local purchase, Receiving discrepancies and Return / Backload show only in plants and project sites (not in the two Central Warehouses, Construction and Maintenance). Requisitions: Encode requisition, RS monitoring, Item tracing. Issuance: Issue items (type the RS no. and its pending items load by themselves; JO or no ref = manual), Withdrawal slips (dates, Status, Find, Excel; View shows the slip as printed with Void / Edit / Print). Approving a slip also releases it (stock out), so it can be printed right away | ✅ |
| D62 | **Rebuilt on the CW code itself** (16 Dec 2026): the user asked that the system be the CW app they gave, with the notes' additions added later one at a time. `index.html` is now the CW single file connected to the IMS Supabase project, made multi-warehouse from day one (records per warehouse in `fs_docs`, access per account, warehouse box with switching, Warehouse access and Add warehouse for the IM Head). RS 42609, RR-CWCONS-00001, CW-36847 and CW-36848 (voided) were re-entered through the CW screens with the same numbers; item master moved at zero stock. The Batch 1–6 screens stay as `old-ims.html` | ✅ |
| D63 | **Notes added on the CW base** (17 Dec 2026): Receive from Central with received stamp and discrepancies, Sent to warehouses (1-day reminder, 3-day overdue), Local purchase with IM Head review, WS approval before release (IM Head / warehouse admin / WS approver; on in plants and sites, per-warehouse switch), item requests approved only by the IM Head, Return / backload to Central, Damaged items and Disposal (IM Head approves; stock deducted through the CW Adjust stock form), notification bell, 30-minute auto sign-out. Central warehouses don't show Receive from Central, Discrepancies, Local purchase or Backload; they show Receive returns | ✅ |
| D64 | **Tools inventory on the CW base** (17 Dec 2026): Tools menu per warehouse (register, borrowed, accountability, transfers). Tool ID kept; borrow for 1 day with borrower's slip and daily logsheet; accountable only to a person, printed on the company Accountability Record F-HR-3.2; clearance on resignation; repair / dispose; transfers approved by an auditor or the IM Head, received by the other warehouse (missing tools flagged); bell alerts for overdue, under repair, transfers to approve and to receive. Not in MUR / FIFO | ✅ |
| D65 | **Item types, item codes and the new flow** (17 Dec 2026): every item has a code. Inventory = warehouse stocks (M series, kept; auto-code for these waits for the meaning of MRS / MTO / MFW / MCA). Non-inventory = Special PO items, N series by 12 categories (incl. Tools = NTL); same description → same code automatically, otherwise the next number of the chosen category, shown while typing; a new code is usable at once and reviewed by the IM Head. The code is written in front of the description so it shows on every slip and print. Purchase Orders menu removed: Special PO encoded and monitored in Receiving, received with Item type Non-inventory; released in Issuance with WS / MDR / TS (MDR / TS load by PO no.), also to warehouses; at the site MDR items go into stocks and Tools into the Tools register by the Tool IDs the sender entered | ✅ (Special PO report per project: next) |

## 15. Existing Central Warehouse system (reviewed 14 Dec 2026)

Build `2026-11-23 mdr3-ts2 audit-fixes-17 audit3 supabase-1 extras-4`, a single HTML file, already on **Supabase**.

**What it already does (to keep in the new system):** sign-in with username, access levels (Admin, Staff/Warehouseman, Auditor, plus an approver level), encode requisition slips with RS monitoring and item tracing, encode POs and receive PO deliveries (Receiving Reports `RR-`), issue items (Withdrawal Slips `CW-`, next no. 36847 at seed time), **releases by MDR / TS** with monitoring (MDR next 1394588, TS next 9395), Need to Purchase, stock adjustments and physical count sheets with an approval queue, daily counts, **FIFO cost layers**, reports (Material Utilization, Daily MUR, Stock status, Receiving and Issuance registers, Per business unit / site), edit history / audit log, monthly archive, document numbering settings, item import and beginning balances, and Excel export.

**How it stores data:** all records are JSON documents in one table (`fs_docs`), written through a `fs_commit()` function. This shim lets code written for Firebase run on Supabase. The file is a **minified build** (no readable source).

**Why the new system uses proper tables instead of extending this file:**
1. **Per-warehouse security.** Row-level security can't reliably limit a warehouseman to their warehouse when everything is JSON blobs in one table.
2. **13 warehouses.** Cross-warehouse reports, in-transit stock and FIFO per warehouse need relational tables and database functions.
3. **Maintainability.** A minified build can't be safely edited. The new system has readable source in GitHub that you can maintain.

**Plan:** use this app as the **functional blueprint** (same screens, forms, numbering and reports, so users feel at home), then **migrate its data** from `fs_docs` into the new tables. The current app keeps running until the new one goes live.

## 14. Approval

| Name | Role | Decision | Date |
|---|---|---|---|
| | Inventory Management Head | ☐ Approved ☐ Approved with changes | |
