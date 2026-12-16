// Stock on hand in the current warehouse, with status against minimum stock, and item movement.
import { sb, state, esc, $, $$, money, qty, errText, exportXlsx, fetchAll, searchTerm } from "./lib.js";
import { stockCard } from "./lines.js";

const PAGE = 50;
let view = { q: "", show: "stock", page: 0 };
let rows = [];

export async function render(el) {
  const w = state.warehouse;
  el.innerHTML = `
    <div class="page-head"><div><h1>Stock on hand</h1>
      <p>Current stock in <b>${esc(w.code)}</b>, valued at FIFO cost. Click an item to see its movement.</p></div></div>
    <div class="stats" id="tot"></div>
    <section class="panel">
      <div class="toolbar">
        <label class="grow">Find<input id="q" type="search" placeholder="Code or description" value="${esc(view.q)}"></label>
        <label>Show<select id="show">
          <option value="stock">Items with stock</option>
          <option value="low">Low or out of stock (below minimum)</option>
          <option value="all">All items</option></select></label>
        <button class="btn" id="exp">Export to Excel</button>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Code</th><th>Description</th><th>U/M</th><th>Rack</th><th class="n">On hand</th><th class="n">Min</th><th class="n">Avg cost</th><th class="n">Value</th><th>Status</th></tr></thead>
        <tbody id="rows"><tr><td colspan="9" class="empty">Loading…</td></tr></tbody></table></div>
      <div class="pager" id="pager"></div>
    </section>`;
  $("#show").value = view.show;
  let t;
  $("#q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { view.q = e.target.value; view.page = 0; draw(); }, 200); });
  $("#show").addEventListener("change", (e) => { view.show = e.target.value; view.page = 0; draw(); });
  $("#exp").onclick = () => exportXlsx(`stock-${w.code}.xlsx`, "Stock", filtered().map((r) => ({
    Code: r.code, Description: r.description, "U/M": r.uom, Rack: r.location, "On hand": r.qty, Min: r.min || "",
    "Avg cost": r.qty ? Math.round((r.value / r.qty) * 100) / 100 : "", Value: r.value, Status: label(r) })));

  try {
    const [items, soh, iw] = await Promise.all([
      fetchAll(() => sb.from("items").select("id,code,description,uom").eq("status", "active").order("code")),
      fetchAll(() => sb.from("stock_on_hand").select("item_id,qty,value").eq("warehouse_id", w.id)),
      fetchAll(() => sb.from("item_warehouse").select("item_id,location,min_stock").eq("warehouse_id", w.id)),
    ]);
    const s = new Map(soh.map((x) => [x.item_id, x]));
    const m = new Map(iw.map((x) => [x.item_id, x]));
    rows = items.map((i) => ({ ...i, qty: Number(s.get(i.id)?.qty || 0), value: Number(s.get(i.id)?.value || 0),
      min: Number(m.get(i.id)?.min_stock || 0), location: m.get(i.id)?.location || "" }));
  } catch (e) {
    $("#rows").innerHTML = `<tr><td colspan="9" class="empty">${esc(errText(e))}</td></tr>`;
    return;
  }
  const withStock = rows.filter((r) => r.qty > 0);
  const low = rows.filter((r) => r.min > 0 && r.qty < r.min);
  $("#tot").innerHTML = `
    <div class="stat"><b>${withStock.length.toLocaleString("en-PH")}</b><span>Items with stock</span></div>
    <div class="stat"><b>₱${money(withStock.reduce((a, r) => a + r.value, 0))}</b><span>Stock value</span></div>
    <div class="stat"><b>${low.length.toLocaleString("en-PH")}</b><span>Below minimum</span></div>`;
  draw();
}

const label = (r) => (r.qty <= 0 ? (r.min > 0 ? "Out of stock" : "No stock") : r.min > 0 && r.qty < r.min ? "Low" : "OK");
const pill = (r) => {
  const l = label(r);
  return `<span class="pill ${l === "OK" ? "pill-ok" : l === "Low" ? "pill-warn" : l === "Out of stock" ? "pill-bad" : ""}">${l}</span>`;
};

function filtered() {
  const s = searchTerm(view.q).toLowerCase();
  return rows.filter((r) => {
    if (view.show === "stock" && r.qty <= 0) return false;
    if (view.show === "low" && !(r.min > 0 && r.qty < r.min)) return false;
    return !s || r.code.toLowerCase().includes(s) || r.description.toLowerCase().includes(s);
  });
}

function draw() {
  const tb = $("#rows");
  if (!tb) return;
  const list = filtered();
  const from = view.page * PAGE;
  const page = list.slice(from, from + PAGE);
  if (!page.length) {
    tb.innerHTML = `<tr><td colspan="9" class="empty">${rows.length && view.show === "stock" && !view.q ? "No stock recorded yet. Admins can load opening balances in Setup → Opening balances." : "No items match."}</td></tr>`;
    $("#pager").innerHTML = "";
    return;
  }
  tb.innerHTML = page.map((r) => `<tr class="clickable" data-id="${r.id}">
    <td class="code">${esc(r.code)}</td><td>${esc(r.description)}</td><td>${esc(r.uom)}</td><td>${esc(r.location)}</td>
    <td class="n"><b>${qty(r.qty)}</b></td><td class="n">${r.min ? qty(r.min) : ""}</td>
    <td class="n">${r.qty ? money(r.value / r.qty) : ""}</td><td class="n">${r.qty ? money(r.value) : ""}</td><td>${pill(r)}</td></tr>`).join("");
  $$("tr[data-id]", tb).forEach((tr) => (tr.onclick = () => stockCard(rows.find((r) => r.id === tr.dataset.id), state.warehouse)));
  const pages = Math.ceil(list.length / PAGE);
  $("#pager").innerHTML = `<span>${from + 1}–${from + page.length} of ${list.length.toLocaleString("en-PH")}</span>
    <button class="btn btn-sm" id="prev" ${view.page ? "" : "disabled"}>Previous</button>
    <button class="btn btn-sm" id="next" ${view.page + 1 < pages ? "" : "disabled"}>Next</button>`;
  $("#prev").onclick = () => { view.page--; draw(); };
  $("#next").onclick = () => { view.page++; draw(); };
}
