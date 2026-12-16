// Shared helpers: database client, session state, HTML escaping, dialogs, toasts, Excel.
const CFG = window.IMS_CONFIG || {};

export const sb = window.supabase.createClient(CFG.url, CFG.key, {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: "bbims-auth" },
});

// Usernames are turned into an internal e-mail address for Supabase sign-in.
export const loginEmail = (u) => String(u || "").trim().toLowerCase() + "@users.bigben-ims.local";

// What the signed-in person is working with right now.
export const state = { user: null, profile: null, warehouse: null, warehouses: [], categories: [], units: [] };

export const ROLES = {
  admin: { label: "Admin", desc: "IM Head, Supervisor, Controller. Full access: users, warehouses, item master, approvals." },
  staff: { label: "CW Staff", desc: "Central Warehouse specialists and associates. Encodes and moves stock; requests new items." },
  warehouseman: { label: "Warehouseman", desc: "Assigned warehouseman or aide. Works only in their assigned warehouse(s)." },
  approver: { label: "Approver", desc: "Project Engineer or Plant General Manager. Approves for their warehouse; read-only otherwise." },
  auditor: { label: "Auditor", desc: "Sees everything, including the audit log. Submits counts." },
  viewer: { label: "Viewer", desc: "Read only." },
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
export async function exportXlsx(filename, sheetName, rows) {
  const XLSX = await loadXlsx();
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  XLSX.writeFile(wb, filename);
}

// Text typed into a search box, made safe for a PostgREST "or" filter.
export const searchTerm = (s) => String(s || "").replace(/[,()%*\\]/g, " ").trim();
