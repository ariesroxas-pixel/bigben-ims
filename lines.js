// Item lines editor used on RS, PO and stock documents.
// Type an item code (or part of a description) and pick from the suggestions.
import { sb, esc, $, $$, money, qty, searchTerm, activeItems, whCatNames, state } from "./lib.js";

let listSeq = 0;

// opts: { cost: unit cost column, remarks: remarks column, prior: WS# / Served? / Qty served / Date issued columns
//         (RS items issued before the RS was encoded), lines: [{item, qty, unit_cost, remarks, prior_*, extra}] }
// Returns { el, get(), add(line) }. get() gives [{item_id, qty, unit_cost, remarks, ...extra}] or throws a message.
// message when a code can't be used in the open warehouse
export function notHere(code) {
  const n = whCatNames();
  return n.length ? `No active ${n.join(" / ")} item with code ${code} for ${state.warehouse.code}` : `No active item with code ${code}`;
}

export function linesEditor(opts = {}) {
  const listId = "itemsList" + ++listSeq;
  const el = document.createElement("div");
  el.className = "lines";
  el.innerHTML = `<datalist id="${listId}"></datalist>
    <div class="table-wrap"><table>
      <thead><tr><th style="width:170px">Item <small class="muted">(code or description)</small></th><th>Description</th><th>U/M</th><th class="n" style="width:100px">${opts.qtyLabel || "Qty"}</th>
        ${opts.cost ? '<th class="n" style="width:130px">Unit cost</th><th class="n">' + (opts.amountLabel || "Amount") + '</th>' : ""}
        ${opts.delivered ? '<th class="n">Delivered</th>' : ""}
        ${opts.prior ? '<th style="width:110px">WS#</th><th>Served?</th><th class="n" style="width:100px">Qty served</th><th style="width:150px">Date issued</th>' : ""}
        ${opts.remarks ? "<th>Remarks</th>" : ""}<th></th></tr></thead>
      <tbody></tbody>
      ${opts.cost ? `<tfoot><tr><td colspan="5" class="n"><b>${opts.totalLabel || "Total"}</b></td><td class="n"><b class="tot">0.00</b></td><td colspan="${1 + (opts.delivered ? 1 : 0) + (opts.prior ? 4 : 0) + (opts.remarks ? 1 : 0)}"></td></tr></tfoot>` : ""}
    </table></div>
    <button type="button" class="btn btn-sm addline">Add item</button>`;
  const tb = $("tbody", el);
  const dl = $("datalist", el);

  const total = () => {
    if (!opts.cost) return;
    let t = 0;
    $$("tr", tb).forEach((tr) => (t += Number(tr.querySelector(".q").value || 0) * Number(tr.querySelector(".c").value || 0)));
    $(".tot", el).textContent = money(t);
  };

  let timer;
  async function suggest(text) {
    const s = searchTerm(text);
    if (s.length < 2) return;
    const { data } = await activeItems("code,description,uom")
      .or(`code.ilike.%${s}%,description.ilike.%${s}%`).order("code").limit(20);
    dl.innerHTML = (data || []).map((i) => `<option value="${esc(i.code)}">${esc(i.description)} (${esc(i.uom)})</option>`).join("");
  }

  function resolve(tr) {
    tr._pending = lookup(tr);
    return tr._pending;
  }
  async function lookup(tr) {
    const inp = tr.querySelector(".code");
    const code = inp.value.trim();
    if (tr._item && tr._item.code.toUpperCase() === code.toUpperCase()) return; // unchanged
    tr._item = null;
    tr.querySelector(".desc").textContent = "";
    tr.querySelector(".uom").textContent = "";
    if (!code) return;
    const { data } = await activeItems("id,code,description,uom,unit_cost").ilike("code", code).limit(1);
    const it = data?.[0];
    if (!it) { tr.querySelector(".desc").innerHTML = `<span class="bad-text">${esc(notHere(code))}</span>`; return; }
    setItem(tr, it);
    if (opts.cost && !tr.querySelector(".c").value) { tr.querySelector(".c").value = it.unit_cost || ""; total(); }
  }

  function setItem(tr, it) {
    tr._item = it;
    tr.querySelector(".code").value = it.code;
    tr.querySelector(".desc").textContent = it.description;
    tr.querySelector(".uom").textContent = it.uom;
  }

  function add(line = {}) {
    const tr = document.createElement("tr");
    tr._extra = line.extra || {};
    tr.innerHTML = `<td><input class="code" list="${listId}" autocomplete="off" spellcheck="false" ${line.lockItem ? "readonly" : ""}></td>
      <td class="desc"></td><td class="uom"></td>
      <td><input class="q n" type="number" min="0" step="any" value="${line.qty ?? ""}"></td>
      ${opts.cost ? `<td><input class="c n" type="number" min="0" step="any" value="${line.unit_cost ?? ""}"></td><td class="n amt"></td>` : ""}
      ${opts.delivered ? `<td class="n muted">${Number(line.delivered) ? qty(line.delivered) : "0"}</td>` : ""}
      ${opts.prior ? `<td><input class="pw" value="${esc(line.prior_ws_no || "")}" placeholder="WS#"></td>
        <td style="text-align:center"><input type="checkbox" class="ps" ${Number(line.prior_qty) > 0 ? "checked" : ""}></td>
        <td><input class="pq n" type="number" min="0" step="any" value="${Number(line.prior_qty) > 0 ? line.prior_qty : ""}"></td>
        <td><input class="pd" type="date" value="${esc(line.prior_date || "")}"></td>` : ""}
      ${opts.remarks ? `<td><input class="r" value="${esc(line.remarks || "")}" placeholder="${opts.prior ? "e.g. bal 5, 25 pcs served" : ""}"></td>` : ""}
      <td class="row-actions"><button type="button" class="btn btn-sm del" title="Remove line" ${line.lockItem ? "disabled" : ""}>Remove</button></td>`;
    tb.appendChild(tr);
    if (line.item) setItem(tr, line.item);
    const code = tr.querySelector(".code");
    code.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => suggest(code.value), 250); });
    code.addEventListener("change", () => resolve(tr));
    tr.querySelector(".del").onclick = () => { tr.remove(); total(); };
    const upd = () => {
      if (opts.cost) tr.querySelector(".amt").textContent = money(Number(tr.querySelector(".q").value || 0) * Number(tr.querySelector(".c").value || 0));
      total();
    };
    tr.querySelectorAll("input.q, input.c").forEach((i) => i.addEventListener("input", upd));
    if (opts.prior) {
      // ticking "Served?" fills in the full quantity; typing a qty served ticks it
      const ps = tr.querySelector(".ps"), pq = tr.querySelector(".pq"), pd = tr.querySelector(".pd");
      ps.addEventListener("change", () => {
        if (ps.checked && !pq.value) pq.value = tr.querySelector(".q").value;
        if (ps.checked && !pd.value) pd.value = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
        if (!ps.checked) { pq.value = ""; }
      });
      pq.addEventListener("input", () => (ps.checked = Number(pq.value) > 0));
    }
    upd();
    if (!line.item) code.focus();
    return tr;
  }

  $(".addline", el).onclick = () => add();
  (opts.lines || []).forEach(add);
  if (!(opts.lines || []).length) setTimeout(() => add(), 0);

  // Waits for any item code still being looked up, then returns the lines.
  async function get() {
    await Promise.all($$("tr", tb).map((tr) => tr._pending));
    const out = [];
    $$("tr", tb).forEach((tr, i) => {
      const code = tr.querySelector(".code").value.trim();
      const q = Number(tr.querySelector(".q").value || 0);
      if (!code && !q) return; // empty row
      if (!tr._item) throw new Error(`Line ${i + 1}: ${code ? notHere(code) : "enter an item code"}.`);
      if (!(q > 0)) throw new Error(`Line ${i + 1} (${tr._item.code}): enter a quantity.`);
      const row = { item_id: tr._item.id, qty: q, ...tr._extra };
      if (opts.cost) row.unit_cost = Number(tr.querySelector(".c").value || 0);
      if (opts.remarks) row.remarks = tr.querySelector(".r").value.trim();
      if (opts.prior) {
        const pq = tr.querySelector(".ps").checked ? Number(tr.querySelector(".pq").value || 0) : 0;
        if (pq > q) throw new Error(`Line ${i + 1} (${tr._item.code}): qty served can't be more than the qty requested.`);
        if (pq > 0 && !tr.querySelector(".pd").value) throw new Error(`Line ${i + 1} (${tr._item.code}): enter the date issued.`);
        Object.assign(row, { prior_qty: pq, prior_ws_no: pq > 0 ? tr.querySelector(".pw").value.trim() : "", prior_date: pq > 0 ? tr.querySelector(".pd").value : null });
      }
      out.push(row);
    });
    if (!out.length) throw new Error("Add at least one item.");
    const seen = new Set();
    for (const r of out) {
      if (!r.rs_line_id && !r.id && seen.has(r.item_id)) throw new Error("The same item is listed twice. Combine the quantities on one line.");
      seen.add(r.item_id);
    }
    return out;
  }
  return { el, get, add, clear: () => (tb.innerHTML = "") };
}

// Item movement (stock card) for one item in one warehouse, with running balance.
export async function stockCard(item, warehouse) {
  const { dialog } = await import("./lib.js");
  const d = dialog(`<h2>Item movement: ${esc(item.code)}</h2>
    <p class="muted" style="margin-top:-6px">${esc(item.description)} · ${esc(warehouse.code)}</p>
    <div id="sc"><p class="muted">Loading…</p></div>
    <div class="actions"><button class="btn" id="scx">Export to Excel</button><button class="btn btn-primary" data-close>Close</button></div>`, { wide: true });
  const { data, error } = await sb.from("stock_moves").select("doc_date,doc_type,doc_no,qty,unit_cost,amount,at")
    .eq("item_id", item.id).eq("warehouse_id", warehouse.id).order("doc_date").order("id").limit(5000);
  const box = $("#sc", d);
  if (error) return (box.innerHTML = `<p class="note note-bad">${esc(error.message)}</p>`);
  if (!data.length) return (box.innerHTML = `<p class="empty">No movement yet in ${esc(warehouse.code)}.</p>`);
  // merge FIFO layer splits of the same document into one line
  const rows = [];
  for (const m of data) {
    const last = rows[rows.length - 1];
    if (last && last.doc_no === m.doc_no && last.doc_type === m.doc_type && Math.sign(last.qty) === Math.sign(m.qty)) {
      last.qty += Number(m.qty); last.amount += Number(m.amount);
    } else rows.push({ ...m, qty: Number(m.qty), amount: Number(m.amount) });
  }
  let bal = 0, val = 0;
  rows.forEach((r) => { bal += r.qty; val += r.amount; r.bal = bal; r.val = val; });
  box.innerHTML = `<div class="table-wrap" style="max-height:60vh"><table>
    <thead><tr><th>Date</th><th>Document</th><th class="n">In</th><th class="n">Out</th><th class="n">Unit cost</th><th class="n">Balance</th><th class="n">Value</th></tr></thead>
    <tbody>${rows.map((r) => `<tr><td>${esc(r.doc_date)}</td><td>${esc(r.doc_no)}</td>
      <td class="n">${r.qty > 0 ? qty(r.qty) : ""}</td><td class="n">${r.qty < 0 ? qty(-r.qty) : ""}</td>
      <td class="n">${money(Math.abs(r.amount / r.qty))}</td><td class="n"><b>${qty(r.bal)}</b></td><td class="n">${money(r.val)}</td></tr>`).join("")}</tbody></table></div>`;
  $("#scx", d).onclick = async () => {
    const { exportXlsx } = await import("./lib.js");
    exportXlsx(`movement-${item.code}-${warehouse.code}.xlsx`, "Movement", rows.map((r) => ({
      Date: r.doc_date, Document: r.doc_no, In: r.qty > 0 ? r.qty : "", Out: r.qty < 0 ? -r.qty : "",
      "Unit cost": Math.abs(r.amount / r.qty), Balance: r.bal, Value: Math.round(r.val * 100) / 100 })));
  };
}
