// Master list (officers): every item in the company, which warehouses carry it, and where new items came from.
import { sb, state, esc, $, $$, money, errText, exportXlsx, searchTerm, fmtDate } from "./lib.js";

const PAGE = 50;
let view = { q: "", cat: "", src: "", page: 0 };
const SEL = "id,code,description,uom,unit_cost,created_at,categories(name),src:warehouses!items_source_warehouse_fkey(code),item_warehouse(warehouses(code))";

export async function render(el) {
  el.innerHTML = `
    <div class="page-head"><div><h1>Master list</h1>
      <p>Every item in the company. Items that a warehouse uploads and that are new to the company are added here, marked with the warehouse they came from.</p></div></div>
    <section class="panel">
      <div class="toolbar">
        <label class="grow">Find<input id="q" type="search" placeholder="Code or description" value="${esc(view.q)}"></label>
        <label>Category<select id="cat"><option value="">All categories</option>
          ${state.categories.map((c) => `<option value="${c.id}" ${String(c.id) === view.cat ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>
        <label>Added from<select id="src"><option value="">All items</option><option value="up" ${view.src === "up" ? "selected" : ""}>Warehouse uploads only</option>
          ${state.warehouses.map((w) => `<option value="${w.id}" ${view.src === w.id ? "selected" : ""}>${esc(w.code)}</option>`).join("")}</select></label>
        <button class="btn" id="exp">Export to Excel</button>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Code</th><th>Description</th><th>Category</th><th>U/M</th><th class="n">Unit cost</th><th>On the item list of</th><th>Added from</th><th>Added</th></tr></thead>
        <tbody id="rows"><tr><td colspan="8" class="empty">Loading…</td></tr></tbody>
      </table></div>
      <div class="pager" id="pager"></div>
    </section>`;
  let t;
  $("#q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { view.q = e.target.value; view.page = 0; load(); }, 300); });
  $("#cat").addEventListener("change", (e) => { view.cat = e.target.value; view.page = 0; load(); });
  $("#src").addEventListener("change", (e) => { view.src = e.target.value; view.page = 0; load(); });
  $("#exp").onclick = exportAll;
  await load();
}

function query(opts) {
  let q = sb.from("items").select(SEL, opts).eq("status", "active");
  const s = searchTerm(view.q);
  if (s) q = q.or(`code.ilike.%${s}%,description.ilike.%${s}%`);
  if (view.cat) q = q.eq("category_id", view.cat);
  if (view.src === "up") q = q.not("source_warehouse", "is", null);
  else if (view.src) q = q.eq("source_warehouse", view.src);
  return view.src ? q.order("created_at", { ascending: false }).order("code") : q.order("code");
}
const carriers = (it) => it.item_warehouse.map((x) => x.warehouses?.code).filter(Boolean).sort();

async function load() {
  const from = view.page * PAGE;
  const { data, count, error } = await query({ count: "exact" }).range(from, from + PAGE - 1);
  const tb = $("#rows");
  if (!tb) return;
  if (error) { tb.innerHTML = `<tr><td colspan="8" class="empty">${esc(errText(error))}</td></tr>`; return; }
  if (!data.length) { tb.innerHTML = `<tr><td colspan="8" class="empty">No items match.</td></tr>`; $("#pager").innerHTML = ""; return; }
  tb.innerHTML = data.map((it) => `<tr>
    <td class="code">${esc(it.code)}</td><td>${esc(it.description)}</td><td>${esc(it.categories?.name || "")}</td><td>${esc(it.uom)}</td>
    <td class="n">${money(it.unit_cost)}</td><td style="font-size:13px">${esc(carriers(it).join(", ") || "—")}</td>
    <td>${it.src ? `<span class="pill">${esc(it.src.code)}</span>` : '<span class="muted">Master list</span>'}</td>
    <td style="white-space:nowrap">${fmtDate(it.created_at)}</td></tr>`).join("");
  const pages = Math.ceil(count / PAGE);
  $("#pager").innerHTML = `<span>${from + 1}–${from + data.length} of ${count.toLocaleString("en-PH")}</span>
    <button class="btn btn-sm" id="prev" ${view.page ? "" : "disabled"}>Previous</button>
    <button class="btn btn-sm" id="next" ${view.page + 1 < pages ? "" : "disabled"}>Next</button>`;
  $("#prev").onclick = () => { view.page--; load(); };
  $("#next").onclick = () => { view.page++; load(); };
}

async function exportAll() {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await query().range(from, from + 999);
    if (error) return;
    data.forEach((it) => rows.push({ Code: it.code, Description: it.description, Category: it.categories?.name || "", "U/M": it.uom,
      "Unit cost": Number(it.unit_cost), "On the item list of": carriers(it).join(", "), "Added from": it.src?.code || "Master list",
      Added: String(it.created_at).slice(0, 10) }));
    if (data.length < 1000) break;
  }
  await exportXlsx("master-list.xlsx", "Master list", rows);
}
