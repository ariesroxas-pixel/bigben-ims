// Stock on hand (the Central Warehouse app's Items page): on hand, minimum / reorder point, FIFO cost, value and
// stock status (In stock / Need to purchase / Out of stock), stock card, and the Need to purchase list (D51).
import { sb, state, esc, $, $$, money, qty, errText, exportXlsx, fetchAll, searchTerm, activeItems, stockPill, STOCK_STATUS,
  catName, dialog, printForm, today, fmtDate, signBlock } from "./lib.js";
import { stockCard } from "./lines.js";

const PAGE = 50;
let view = { q: "", show: "stock", cat: "", status: "", page: 0 };
let rows = [];

export async function load(w = state.warehouse) {
  const [items, st] = await Promise.all([
    fetchAll(() => activeItems("id,code,description,uom,category_id,unit_cost").order("code")),
    fetchAll(() => sb.from("item_stock").select("*").eq("warehouse_id", w.id)),
  ]);
  const s = new Map(st.map((x) => [x.item_id, x]));
  return items.map((i) => {
    const x = s.get(i.id) || {};
    return { ...i, category: catName(i.category_id), qty: Number(x.qty || 0), value: Number(x.value || 0), next_cost: x.next_cost != null ? Number(x.next_cost) : null,
      layers: Number(x.layers || 0), min: Number(x.min_stock || 0), reorder_point: Number(x.reorder_point || 0), rop: Number(x.rop || 0),
      reorder_qty: Number(x.reorder_qty || 0), suggested: Number(x.suggested || 0), location: x.location || "", status: x.stock_status || "out" };
  });
}
export const needToBuy = (list) => list.filter((r) => r.rop > 0 && r.qty <= r.rop).sort((a, b) => a.qty / a.rop - b.qty / b.rop);

export async function render(el) {
  const w = state.warehouse;
  const cats = [...new Set(state.categories.filter((c) => !w.item_categories?.length || w.item_categories.includes(c.id)).map((c) => c.name))];
  el.innerHTML = `
    <div class="page-head"><div><h1>Stock on hand</h1>
      <p>Current stock in <b>${esc(w.code)}</b>, valued at FIFO cost. <b>Need to purchase</b> = at or below the reorder point (or the minimum stock when no reorder point is set). Click an item for its stock card.</p></div>
      <div class="actions" style="margin:0"><button class="btn" id="need">Need to purchase</button></div></div>
    <div class="stats" id="tot"></div>
    <section class="panel">
      <div class="toolbar">
        <label class="grow">Find<input id="q" type="search" placeholder="Code, description or location" value="${esc(view.q)}"></label>
        <label>Category<select id="cat"><option value="">All categories</option>${cats.map((c) => `<option ${view.cat === c ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></label>
        <label>Status<select id="st"><option value="">All</option>${Object.entries(STOCK_STATUS).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join("")}</select></label>
        <label>Show<select id="show"><option value="stock">Items with stock</option><option value="all">All items on the list</option></select></label>
        <button class="btn" id="exp">Export to Excel</button>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Code</th><th>Description</th><th>U/M</th><th>Category</th><th>Location</th><th class="n">On hand</th><th class="n">Minimum</th><th class="n">FIFO cost</th><th class="n">Value</th><th>Status</th></tr></thead>
        <tbody id="rows"><tr><td colspan="10" class="empty">Loading…</td></tr></tbody>
        <tfoot id="foot"></tfoot></table></div>
      <div class="pager" id="pager"></div>
    </section>`;
  $("#show").value = view.show; $("#st").value = view.status;
  let t;
  $("#q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { view.q = e.target.value; view.page = 0; draw(); }, 200); });
  for (const [id, k] of [["show", "show"], ["cat", "cat"], ["st", "status"]]) $("#" + id).addEventListener("change", (e) => { view[k] = e.target.value; view.page = 0; draw(); });
  $("#exp").onclick = () => exportXlsx(`items-${w.code}-${today()}.xlsx`, "Items", filtered().map((r) => ({
    Code: r.code, Description: r.description, "U/M": r.uom, Category: r.category, Location: r.location, "On hand": r.qty, Minimum: r.min,
    "Reorder point": r.rop, "Suggested order": r.suggested || "", "FIFO cost (next out)": r.next_cost ?? "", "Latest unit cost": Number(r.unit_cost),
    "Value (FIFO)": r.value, Status: STOCK_STATUS[r.status][0] })));
  $("#need").onclick = () => needDialog(rows.filter((r) => !view.cat || r.category === view.cat));
  try { rows = await load(w); } catch (e) { $("#rows").innerHTML = `<tr><td colspan="10" class="empty">${esc(errText(e))}</td></tr>`; return; }
  if (!el.isConnected) return;
  const withStock = rows.filter((r) => r.qty > 0), buy = needToBuy(rows);
  $("#tot").innerHTML = `
    <div class="stat"><b>${withStock.length.toLocaleString("en-PH")}</b><span>Items with stock</span></div>
    <div class="stat"><b>₱${money(withStock.reduce((a, r) => a + r.value, 0))}</b><span>Stock value (FIFO)</span></div>
    <a class="stat" href="javascript:void 0" id="tBuy"><b>${buy.length.toLocaleString("en-PH")}</b><span>Need to purchase</span></a>
    <div class="stat"><b>${rows.filter((r) => r.qty <= 0).length.toLocaleString("en-PH")}</b><span>Out of stock</span></div>`;
  $("#tBuy").onclick = () => needDialog(rows);
  draw();
}

function filtered() {
  const s = searchTerm(view.q).toLowerCase();
  return rows.filter((r) => (view.show !== "stock" || r.qty > 0 || view.status) && (!view.cat || r.category === view.cat) && (!view.status || r.status === view.status)
    && (!s || r.code.toLowerCase().includes(s) || r.description.toLowerCase().includes(s) || r.location.toLowerCase().includes(s)));
}

function draw() {
  const tb = $("#rows");
  if (!tb) return;
  const list = filtered();
  const from = view.page * PAGE, page = list.slice(from, from + PAGE);
  $("#foot").innerHTML = list.length ? `<tr><td colspan="8">${list.length.toLocaleString("en-PH")} of ${rows.length.toLocaleString("en-PH")} items</td><td class="n"><b>₱${money(list.reduce((a, r) => a + r.value, 0))}</b></td><td></td></tr>` : "";
  if (!page.length) {
    tb.innerHTML = `<tr><td colspan="10" class="empty">${rows.length && view.show === "stock" && !view.q ? "No stock recorded yet. Admins can load opening balances in Setup → Opening balances." : "No items match."}</td></tr>`;
    $("#pager").innerHTML = "";
    return;
  }
  tb.innerHTML = page.map((r) => `<tr class="clickable" data-id="${r.id}">
    <td class="code">${esc(r.code)}</td><td>${esc(r.description)}</td><td>${esc(r.uom)}</td><td>${esc(r.category)}</td><td>${esc(r.location)}</td>
    <td class="n"><b>${qty(r.qty)}</b></td><td class="n">${r.min ? qty(r.min) : ""}${r.reorder_point > 0 && r.reorder_point !== r.min ? `<br><small class="muted">ROP ${qty(r.reorder_point)}</small>` : ""}</td>
    <td class="n">${r.next_cost != null ? money(r.next_cost) : ""}${r.layers > 1 ? `<br><small class="muted">${r.layers} cost layers</small>` : ""}</td>
    <td class="n">${r.qty ? money(r.value) : ""}</td><td>${stockPill(r.status)}</td></tr>`).join("");
  $$("tr[data-id]", tb).forEach((tr) => (tr.onclick = () => stockCard(rows.find((r) => r.id === tr.dataset.id), state.warehouse)));
  const pages = Math.ceil(list.length / PAGE);
  $("#pager").innerHTML = `<span>${from + 1}–${from + page.length} of ${list.length.toLocaleString("en-PH")}</span>
    <button class="btn btn-sm" id="prev" ${view.page ? "" : "disabled"}>Previous</button>
    <button class="btn btn-sm" id="next" ${view.page + 1 < pages ? "" : "disabled"}>Next</button>`;
  $("#prev").onclick = () => { view.page--; draw(); };
  $("#next").onclick = () => { view.page++; draw(); };
}

// "Need to purchase (N items)" with print and Excel, as in the CW dashboard.
export function needDialog(list) {
  const w = state.warehouse, buy = needToBuy(list);
  const tot = buy.reduce((a, r) => a + r.suggested * Number(r.unit_cost), 0);
  const table = (forPrint) => `<table><thead><tr><th>Code</th><th>Description</th><th>U/M</th><th>Category</th><th class="n">On hand</th><th class="n">Reorder point</th>
    <th class="n">Suggested qty</th><th class="n">Last cost</th><th class="n">Est. amount</th><th>Location</th></tr></thead>
    <tbody>${buy.map((r) => `<tr><td>${esc(r.code)}</td><td>${esc(r.description)}</td><td>${esc(r.uom)}</td><td>${esc(r.category)}</td><td class="n">${qty(r.qty)}</td>
      <td class="n">${qty(r.rop)}</td><td class="n"><b>${qty(r.suggested)}</b></td><td class="n">${money(r.unit_cost)}</td><td class="n">${money(r.suggested * r.unit_cost)}</td><td>${esc(r.location)}</td></tr>`).join("")
      || `<tr><td colspan="10" class="${forPrint ? "" : "empty"}">No item is at or below its reorder point.</td></tr>`}</tbody>
    <tfoot><tr><td colspan="8"><b>Estimated total</b></td><td class="n"><b>${money(tot)}</b></td><td></td></tr></tfoot></table>`;
  const d = dialog(`<h2>Need to purchase (${buy.length} items)</h2>
    <p class="muted">Items at or below their reorder point in ${esc(w.code)}. Suggested qty = the item's reorder qty, or enough to reach 2× the reorder point.</p>
    <div class="table-wrap" style="max-height:60vh">${table(false)}</div>
    <div class="actions"><button class="btn" id="nx">Export to Excel</button><button class="btn" data-close>Close</button><button class="btn btn-primary" id="np">Print</button></div>`, { wide: true });
  $("#nx", d).onclick = () => exportXlsx(`need-to-purchase_${today()}.xlsx`, "Need to purchase", buy.map((r) => ({ Code: r.code, Description: r.description, "U/M": r.uom,
    Category: r.category, "On hand": r.qty, "Reorder point": r.rop, "Suggested qty": r.suggested, "Last cost": Number(r.unit_cost), "Est. amount": r.suggested * r.unit_cost, Location: r.location })));
  $("#np", d).onclick = () => printForm("Need to Purchase", `<p><b>${esc(w.code)}</b> · ${esc(w.name)} · As of ${fmtDate(today())}</p>${table(true)}
    ${signBlock({ name: state.profile.full_name, title: state.profile.position })}`);
}
