// Shared helpers: database client, session state, HTML escaping, dialogs, toasts, Excel.
const CFG = window.IMS_CONFIG || {};

export const sb = window.supabase.createClient(CFG.url, CFG.key, {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: "bbims-auth" },
});

// Usernames are turned into an internal e-mail address for Supabase sign-in.
export const loginEmail = (u) => String(u || "").trim().toLowerCase() + "@users.bigben-ims.local";

// What the signed-in person is working with right now.
export const state = { user: null, profile: null, warehouse: null, warehouses: [], categories: [], units: [], projects: [], settings: {} };

export const ROLES = {
  admin: { label: "Admin", desc: "IM Head, Supervisor, Controller. Full access: approves adjustments and slips, voids, manages items, users, warehouses and settings." },
  staff: { label: "CW Staff", desc: "Central Warehouse specialists and associates. Receives deliveries, issues items, encodes RS / PO, runs reports. Can view adjustments but not make them." },
  warehouseman: { label: "Warehouseman", desc: "Assigned warehouseman or aide. Receives, issues and runs reports, only in their assigned warehouse(s)." },
  approver: { label: "Approver", desc: "Project Engineer or Plant General Manager. Approves slips for their warehouse; read-only otherwise." },
  auditor: { label: "Auditor", desc: "Sees everything, including the audit log, and submits physical counts and adjustments for approval. Can't receive or issue." },
  viewer: { label: "View only", desc: "Sees the dashboard, stock and reports. Can't change anything." },
};
export const WH_TYPES = { central: "Central warehouse", plant: "Plant", project_site: "Project site" };

export const role = () => state.profile?.role;
export const isAdmin = () => role() === "admin";
export const canEdit = () => ["admin", "staff", "warehouseman"].includes(role());
export const canSeeAudit = () => ["admin", "auditor"].includes(role());

export function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function money(n) {
  return Number(n || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export function qty(n) {
  return Number(n || 0).toLocaleString("en-PH", { maximumFractionDigits: 3 });
}
export function when(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return d.toLocaleString("en-PH", { year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function toast(msg, kind = "ok") {
  const t = document.createElement("div");
  t.className = "toast " + kind;
  t.textContent = msg;
  $("#toasts").appendChild(t);
  setTimeout(() => t.remove(), kind === "bad" ? 7000 : 3500);
}

// Turn a database error into a sentence people can act on.
export function errText(e) {
  const m = (e && (e.message || e.error_description)) || String(e || "Something went wrong.");
  if (/duplicate key.*items_code_key/i.test(m)) return "That item code already exists.";
  if (/duplicate key.*warehouses_code_key/i.test(m)) return "That warehouse code already exists.";
  if (/row-level security|permission denied/i.test(m)) return "You don't have permission to do that.";
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return "Can't reach the database. Check the internet connection and try again.";
  if (/Invalid login credentials/i.test(m)) return "Wrong username or password.";
  return m;
}

// Show a dialog built from HTML. Returns the <dialog>; it removes itself when closed.
export function dialog(html, { wide = false } = {}) {
  const d = document.createElement("dialog");
  if (wide) d.classList.add("wide");
  d.innerHTML = `<div class="dlg">${html}</div>`;
  document.body.appendChild(d);
  d.addEventListener("close", () => d.remove());
  d.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) d.close(); });
  d.showModal();
  return d;
}

export function confirmBox(title, text, okLabel = "Yes") {
  return new Promise((resolve) => {
    const d = dialog(`<h2>${esc(title)}</h2><p>${esc(text)}</p>
      <div class="actions"><button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="cfOk">${esc(okLabel)}</button></div>`);
    let ok = false;
    $("#cfOk", d).addEventListener("click", () => { ok = true; d.close(); });
    d.addEventListener("close", () => resolve(ok));
  });
}

// A readable temporary password, e.g. "Gold-4827-Rack"
export function tempPassword() {
  const words = ["Gold", "Rack", "Bolt", "Crane", "Steel", "Cement", "Pipe", "Beam", "Truss", "Forge", "Anvil", "Gauge"];
  const a = new Uint32Array(3);
  crypto.getRandomValues(a);
  return `${words[a[0] % words.length]}-${1000 + (a[1] % 9000)}-${words[a[2] % words.length]}`;
}

// Units typed in old files -> standard unit codes
const UNIT_ALIASES = {
  pcs: "pcs", "pcs.": "pcs", pc: "pcs", piece: "pcs", pieces: "pcs", gals: "gal", gal: "gal", gallon: "gal", kgs: "kg", kg: "kg", kilos: "kg", kilo: "kg",
  ltrs: "ltr", ltr: "ltr", litres: "ltr", liters: "ltr", lit: "ltr", pairs: "pair", pair: "pair", roll: "roll", rolls: "roll", bags: "bag", bag: "bag",
  sets: "set", set: "set", "unit/s": "unit", unit: "unit", units: "unit", mtrs: "m", mtr: "m", m: "m", meters: "m", spool: "spool", "loose spool": "loose spool",
  rim: "ream", ream: "ream", pad: "pad", box: "box", boxes: "box", pail: "pail", can: "can", ft: "ft", tank: "tank", cart: "cart", tin: "tin", lot: "lot",
};
export function normUnit(u) {
  const k = String(u || "").trim().toLowerCase();
  if (!k) return null;
  if (state.units.some((x) => x.code === k)) return k;
  return UNIT_ALIASES[k] || null;
}

// SheetJS is only loaded when someone imports or exports.
let xlsxReady = null;
export function loadXlsx() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  xlsxReady ||= new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = "xlsx-0.18.5.full.min.js";
    s.onload = () => res(window.XLSX);
    s.onerror = () => rej(new Error("Couldn't load the Excel library. Check the internet connection."));
    document.head.appendChild(s);
  });
  return xlsxReady;
}
export async function exportXlsx(filename, sheetName, rows, more = {}) {
  const XLSX = await loadXlsx();
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  for (const [name, r] of Object.entries(more)) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(r), name.slice(0, 31));
  XLSX.writeFile(wb, filename);
}

// Text typed into a search box, made safe for a PostgREST "or" filter.
// Item categories the open warehouse handles (null = every category), e.g. BBC-CWCons: Construction + Office Supplies
export const whCats = () => (state.warehouse?.item_categories?.length ? state.warehouse.item_categories : null);
export const whCatNames = () => (whCats() || []).map((id) => state.categories.find((c) => c.id === id)?.name).filter(Boolean);
// Active items on the open warehouse's item list (each warehouse has its own list)
export function activeItems(sel, opts) {
  const w = state.warehouse;
  const emb = !w || /item_warehouse!inner/.test(sel) ? "" : ",item_warehouse!inner(warehouse_id)";
  let q = sb.from("items").select(sel + emb, opts).eq("status", "active");
  if (w) q = q.eq("item_warehouse.warehouse_id", w.id);
  const c = whCats();
  if (c) q = q.in("category_id", c);
  return q;
}
// Every active item in the master list that the open warehouse may carry (to add to its list)
export function catalogItems(sel, opts) {
  let q = sb.from("items").select(sel, opts).eq("status", "active");
  const c = whCats();
  if (c) q = q.in("category_id", c);
  return q;
}
export const isMainWh = () => state.warehouse?.type === "central";
export const searchTerm = (s) => String(s || "").replace(/[,()%*\\]/g, " ").trim();

// ---------------------------------------------------------------- Phase 2 helpers
// Today's date in the Philippines as YYYY-MM-DD (for date inputs).
export const today = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
export const fmtDate = (d) => (d ? new Date(d + (String(d).length === 10 ? "T00:00:00" : "")).toLocaleDateString("en-PH", { year: "numeric", month: "short", day: "2-digit" }) : "");

// Read every row of a query (Supabase returns at most 1000 at a time).
export async function fetchAll(build, size = 1000) {
  const out = [];
  for (let from = 0; ; from += size) {
    const { data, error } = await build().range(from, from + size - 1);
    if (error) throw error;
    out.push(...data);
    if (data.length < size) return out;
  }
}

// Status labels shared by RS, PO and documents.
const STATUS = {
  pending: ["Pending", "pill-warn"], partial: ["Partially served", "pill-gold"], served: ["Served", "pill-ok"],
  cancelled: ["Cancelled", "pill-bad"], draft: ["Draft", ""], for_approval: ["For approval", "pill-warn"],
  approved: ["Approved", "pill-gold"], posted: ["Posted", "pill-ok"], in_transit: ["In transit", "pill-warn"],
  partially_received: ["Partially received", "pill-gold"], received: ["Received", "pill-ok"], rejected: ["Rejected", "pill-bad"], voided: ["Voided", "pill-bad"],
};
export const statusPill = (s) => `<span class="pill ${STATUS[s]?.[1] || ""}">${esc(STATUS[s]?.[0] || s)}</span>`;

export const projectName = (id) => state.projects.find((p) => p.id === id)?.name || "";
export const projectOptions = (sel, { blank = "— none —" } = {}) =>
  `<option value="">${esc(blank)}</option>` +
  state.projects.filter((p) => p.is_active || p.id === sel).map((p) => `<option value="${p.id}" ${p.id === sel ? "selected" : ""}>${esc(p.name)} (${esc(p.code)})</option>`).join("");

// Open a printable form in a new window (Receiving Report now; WS, MDR, TS later).
export function printForm(title, bodyHtml, { landscape = false, bare = false } = {}) {
  const w = window.open("", "_blank");
  if (!w) return toast("Allow pop-ups for this site to print.", "bad");
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
    <style>
      body{font:13px/1.4 Arial,sans-serif;color:#000;margin:24px}
      .hd{display:flex;align-items:center;gap:14px;border-bottom:2px solid #000;padding-bottom:8px;margin-bottom:12px}
      .hd img{height:42px}.hd h1{font-size:18px;margin:0}.hd small{display:block;color:#333}
      .meta{display:grid;grid-template-columns:repeat(3,1fr);gap:4px 16px;margin:0 0 12px}
      .meta b{display:inline-block;min-width:90px}
      table{width:100%;border-collapse:collapse}th,td{border:1px solid #000;padding:4px 6px;text-align:left}
      th{background:#eee}.n{text-align:right}
      .sign{display:grid;grid-template-columns:repeat(3,1fr);gap:24px;margin-top:40px}
      .sign div{border-top:1px solid #000;padding-top:4px;text-align:center}
      .pb{page-break-after:always}.small td,.small th{font-size:11px;padding:3px 4px}
      .frm{display:grid;grid-template-columns:auto 1fr auto;align-items:center;border:1px solid #000;margin-bottom:6px}
      .frm img{height:44px;padding:4px 10px}.frm h1{text-align:center;font-size:16px;margin:0;border-left:1px solid #000;border-right:1px solid #000;padding:8px}
      .frm .code{font-size:11px;padding:4px 10px;text-align:right}
      .pc{display:flex;justify-content:space-between;margin:4px 0 8px;font-weight:bold}
      @media print{body{margin:10mm}}${landscape ? "@page{size:landscape}" : ""}
    </style></head><body>
    ${bare ? "" : `<div class="hd"><img src="${new URL("logo.png", location.href)}" alt=""><div><h1>${esc(title)}</h1><small>${esc(state.settings.company || "Big Ben Group")} · Inventory Management System</small></div></div>`}
    ${bodyHtml}
    <script>window.onload=()=>{window.print()}<\/script></body></html>`);
  w.document.close();
}

// ---------- stock status (Central Warehouse rule, D51) ----------
// ROP = reorder point if set, else minimum stock. Out of stock: qty <= 0. Need to purchase: ROP > 0 and qty <= ROP.
export const STOCK_STATUS = { ok: ["In stock", "pill-ok"], buy: ["Need to purchase", "pill-warn"], out: ["Out of stock", "pill-bad"] };
export const stockPill = (s) => `<span class="pill ${STOCK_STATUS[s]?.[1] || ""}">${esc(STOCK_STATUS[s]?.[0] || s)}</span>`;
export const catName = (id) => state.categories.find((c) => c.id === id)?.name || "";

// Signature block for printed reports, from Setup → Company & reports.
export function signBlock(prepared) {
  const s = state.settings;
  const one = (label, name, title) => `<div><small>${esc(label)}</small><br><br><b>${esc((name || "").toUpperCase())}</b><br><small>${esc(title || "")}</small></div>`;
  return `<div class="sign">${one("Prepared by", prepared?.name || s.preparedBy, prepared?.title || s.preparedTitle)}${one("Checked by", s.checkedBy, s.checkedTitle)}${one("Noted by", s.notedBy, s.notedTitle)}</div>`;
}
export const monthRange = (ym) => { const [y, m] = ym.split("-").map(Number); const last = new Date(y, m, 0).getDate(); return [`${ym}-01`, `${ym}-${String(last).padStart(2, "0")}`]; };

// Excel with several sheets, each an array of rows (header rows, table, footer), as the CW exports.
export async function exportSheets(filename, sheets) {
  const XLSX = await loadXlsx();
  const wb = XLSX.utils.book_new();
  for (const { name, rows, cols } of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    if (cols) ws["!cols"] = cols.map((w) => ({ wch: w }));
    XLSX.utils.book_append_sheet(wb, ws, String(name).replace(/[:\\/?*[\]]/g, "-").slice(0, 31));
  }
  XLSX.writeFile(wb, filename);
}
