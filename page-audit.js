// Audit log (admins and auditors): every change, who made it and when.
import { sb, esc, $, errText, when, exportXlsx } from "./lib.js";

const TABLES = { "": "All records", items: "Items", item_warehouse: "Rack / min stock", warehouses: "Warehouses", profiles: "Users", user_warehouses: "Warehouse assignments", categories: "Categories", units: "Units" };
const ACTIONS = { insert: "Added", update: "Changed", delete: "Removed" };
let filt = { table: "", who: "" };
let last = [];

export async function render(el) {
  el.innerHTML = `
    <div class="page-head"><div><h1>Audit log</h1><p>Every change, who made it and when. Records can't be edited or deleted here.</p></div></div>
    <section class="panel">
      <div class="toolbar">
        <label>Record type<select id="t">${Object.entries(TABLES).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></label>
        <label class="grow">Username<input id="w" type="search" placeholder="e.g. jdelacruz"></label>
        <button class="btn" id="x">Export to Excel</button>
      </div>
      <div id="list"><p class="muted">Loading…</p></div>
    </section>`;
  $("#t").value = filt.table; $("#w").value = filt.who;
  $("#t").onchange = (e) => { filt.table = e.target.value; load(); };
  let tm; $("#w").oninput = (e) => { clearTimeout(tm); tm = setTimeout(() => { filt.who = e.target.value.trim(); load(); }, 300); };
  $("#x").onclick = () => exportXlsx("audit-log.xlsx", "Audit log", last.map((r) => ({ When: when(r.at), User: r.username || "system", Record: TABLES[r.table_name] || r.table_name, Action: ACTIONS[r.action], Details: describe(r) })));
  await load();
}

function label(r) {
  const d = r.new_data || r.old_data || {};
  return d.code || d.username || d.name || d.description || r.record_id || "";
}
function describe(r) {
  if (r.action !== "update") return label(r);
  const a = r.old_data || {}, b = r.new_data || {};
  const skip = new Set(["updated_at", "created_at"]);
  const ch = Object.keys(b).filter((k) => !skip.has(k) && JSON.stringify(a[k]) !== JSON.stringify(b[k]));
  return label(r) + ": " + ch.map((k) => `${k} ${fmt(a[k])} → ${fmt(b[k])}`).join("; ");
}
const fmt = (v) => (v === null || v === undefined || v === "" ? "(empty)" : typeof v === "object" ? JSON.stringify(v) : String(v));

async function load() {
  let q = sb.from("audit_log").select("*").order("id", { ascending: false }).limit(300);
  if (filt.table) q = q.eq("table_name", filt.table);
  if (filt.who) q = q.ilike("username", `%${filt.who}%`);
  const { data, error } = await q;
  const box = $("#list");
  if (!box) return;
  if (error) return (box.innerHTML = `<p class="note note-bad">${esc(errText(error))}</p>`);
  last = data;
  if (!data.length) return (box.innerHTML = `<p class="empty">No changes recorded yet.</p>`);
  box.innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>When</th><th>User</th><th>Record</th><th>Action</th><th>Details</th></tr></thead>
    <tbody>${data.map((r) => `<tr><td style="white-space:nowrap">${when(r.at)}</td><td>${esc(r.username || "system")}</td>
      <td>${esc(TABLES[r.table_name] || r.table_name)}</td><td>${esc(ACTIONS[r.action] || r.action)}</td><td>${esc(describe(r))}</td></tr>`).join("")}</tbody>
  </table></div><p class="muted" style="font-size:13px">Showing the latest ${data.length} changes.</p>`;
}
