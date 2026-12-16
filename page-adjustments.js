// Adjustments (the CW app's Adjustments, D54): Adjust stock, Physical count sheet, Waiting for approval, Adjustment history.
// Admins and auditors adjust; an admin's adjustment applies at once, an auditor's waits for an admin.
import { sb, state, esc, $, $$, qty, money, toast, errText, confirmBox, isAdmin, role, today, fmtDate, fetchAll, exportXlsx,
  printForm, dialog, searchTerm, catName, monthRange } from "./lib.js";
import { load as loadStock } from "./page-stock.js";

export const REASONS = ["Physical count variance", "Damaged", "Expired", "Lost / missing", "Found / returned to stock", "Encoding correction", "Other"];
const canAdj = () => ["admin", "auditor"].includes(role()) && state.warehouse;
const ST = { pending: ["Pending", "pill-warn"], approved: ["Approved", "pill-ok"], rejected: ["Rejected", "pill-bad"] };
const pill = (s) => `<span class="pill ${ST[s][1]}">${ST[s][0]}</span>`;
const sign = (v) => (Number(v) > 0 ? "+" : "") + qty(v);
const SEL = "*,items(code,description,uom),req:profiles!adjustments_requested_by_fkey(full_name),dec:profiles!adjustments_decided_by_fkey(full_name)";
export const varCell = (v) => `<td class="n var" style="color:${v < 0 ? "var(--bad)" : v > 0 ? "var(--ok)" : ""}">${v ? sign(v) : v === 0 ? "0" : ""}</td>`;
const catOrder = (c) => ({ "Office Supplies": 0, Construction: 1, Maintenance: 2 }[c] ?? 9);

const tabs = (cur) => `<nav class="tabs">${[["single", "Adjust stock", canAdj()], ["count", "Physical count sheet", canAdj()], ["approval", "Waiting for approval", true], ["history", "Adjustment history", true]]
  .filter((x) => x[2]).map(([k, l]) => `<a href="#/adjustments/${k}" class="${cur === k ? "on" : ""}">${l}</a>`).join("")}</nav>`;

export async function render(el, [tab] = []) {
  tab = tab || (canAdj() ? "single" : "approval");
  if (!canAdj() && (tab === "single" || tab === "count")) tab = "approval";
  el.innerHTML = `<div class="page-head"><div><h1>Adjustments</h1><p>Stock corrections in <b>${esc(state.warehouse.code)}</b>.
    ${canAdj() ? (isAdmin() ? "As an admin, your adjustments apply right away." : "Adjustments wait for an admin's approval before stock changes.")
    : `Your access (${esc(role())}) can view adjustments but not record them. Ask an admin or auditor if you need one.`}</p></div></div>
    ${tabs(tab)}<div id="pane"><p class="muted">Loading…</p></div>`;
  const pane = $("#pane", el);
  if (tab === "single") return single(pane);
  if (tab === "count") return countSheet(pane);
  if (tab === "approval") return approval(pane);
  return history(pane);
}

// ---------- Adjust stock ----------
async function single(pane) {
  const w = state.warehouse;
  const [items, next] = await Promise.all([loadStock(w), sb.rpc("peek_doc_no", { p_wh: w.id, p_type: "ADJ" })]);
  pane.innerHTML = `<section class="panel"><form id="af" autocomplete="off">
    <div class="page-head" style="margin-bottom:8px"><h2 style="margin:0">Adjust stock</h2><div style="text-align:right"><small class="muted">Adjustment no.</small><div class="rrno">${esc(next.data || "")}</div></div></div>
    <div class="grid4">
      <label>Date *<input name="adj_date" type="date" required max="${today()}" value="${today()}"></label>
      <label class="span2">Item *<input name="item" list="adjItems" required placeholder="Code or description"></label>
      <label>Type<select name="mode"><option value="count">Physical count</option><option value="add">Add to stock</option><option value="deduct">Deduct from stock</option></select></label>
      <label>System quantity<input id="sys" readonly></label>
      <label id="qLbl">Actual count *<input name="qty" type="number" min="0" step="any" required></label>
      <label>Variance<input id="var" readonly></label>
      <label>Unit cost <small class="muted" id="ucHint">for stock added</small><input name="unit_cost" type="number" min="0" step="any"></label>
      <label class="span2">Cost basis<input id="basis" readonly></label>
      <label>Reason<select name="reason">${REASONS.map((r) => `<option>${r}</option>`).join("")}</select></label>
      <label>Remarks<input name="remarks" placeholder="What happened, who counted"></label>
    </div><datalist id="adjItems">${items.map((i) => `<option value="${esc(i.code)}">${esc(i.code)}  ${esc(i.description)}</option>`).join("")}</datalist>
    <p class="note note-bad hidden" id="err"></p>
    <div class="actions"><button class="btn btn-primary">${isAdmin() ? "Apply adjustment" : "Submit for approval"}</button></div></form></section>`;
  const f = $("#af", pane);
  let it = null, layers = [];
  const pick = async () => {
    const v = f.item.value.trim().split(/\s+/)[0].toUpperCase();
    it = items.find((i) => i.code.toUpperCase() === v) || null;
    layers = it ? (await sb.from("fifo_layers").select("qty_left,unit_cost").eq("item_id", it.id).eq("warehouse_id", w.id).gt("qty_left", 0).order("layer_date").order("id")).data || [] : [];
    if (it && !f.unit_cost.value) f.unit_cost.value = Number(it.unit_cost) || "";
    calc();
  };
  const calc = () => {
    $("#qLbl", pane).firstChild.textContent = f.mode.value === "count" ? "Actual count *" : "Quantity *";
    if (!it) { $("#sys", pane).value = ""; $("#var", pane).value = ""; $("#basis", pane).value = ""; return; }
    $("#sys", pane).value = `${qty(it.qty)} ${it.uom}`;
    const q = Number(f.qty.value);
    if (f.qty.value === "") { $("#var", pane).value = ""; $("#basis", pane).value = ""; return; }
    const v = f.mode.value === "count" ? q - it.qty : f.mode.value === "add" ? Math.abs(q) : -Math.abs(q);
    const varEl = $("#var", pane);
    let basis = "No change", val = 0;
    if (v > 0) { const c = Number(f.unit_cost.value || it.unit_cost || 0); val = v * c; basis = `New cost layer: ${qty(v)} ${it.uom} @ ₱${money(c)}`; }
    else if (v < 0) { let need = -v; const parts = []; for (const l of layers) { if (need <= 0) break; const t = Math.min(need, l.qty_left); parts.push(`${qty(t)} @ ${money(l.unit_cost)}`); val -= t * l.unit_cost; need -= t; } basis = "FIFO: " + parts.join(" + "); }
    varEl.value = `${sign(v)} (₱${money(val)})`;
    varEl.style.color = v < 0 ? "var(--bad)" : v > 0 ? "var(--ok)" : "";
    if (v < 0 && !f.unit_cost.disabled) { f.unit_cost.dataset.keep = f.unit_cost.value; f.unit_cost.value = ""; }
    if (v >= 0 && f.unit_cost.disabled && !f.unit_cost.value) f.unit_cost.value = f.unit_cost.dataset.keep || "";
    f.unit_cost.disabled = v < 0; f.unit_cost.placeholder = v < 0 ? "FIFO" : ""; $("#ucHint", pane).textContent = v < 0 ? "set by FIFO" : "for stock added";
    $("#basis", pane).value = basis;
  };
  f.item.addEventListener("change", pick); f.mode.onchange = calc; f.qty.oninput = calc; f.unit_cost.oninput = calc;
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#err", pane); err.classList.add("hidden");
    if (!it) { err.textContent = "Pick an item from the list."; err.classList.remove("hidden"); return; }
    const btn = f.querySelector(".btn-primary"); btn.disabled = true;
    const { data, error } = await sb.rpc("save_adjustment", { p: { warehouse_id: w.id, item_id: it.id, adj_date: f.adj_date.value, mode: f.mode.value, qty: f.qty.value,
      unit_cost: f.unit_cost.disabled ? null : f.unit_cost.value, reason: f.reason.value, remarks: f.remarks.value } });
    btn.disabled = false;
    if (error) { err.textContent = errText(error); err.classList.remove("hidden"); return; }
    toast(data.status === "approved" ? `${data.adj_no} applied. Stock updated.` : `${data.adj_no} submitted for approval.`);
    single(pane);
  });
}

// ---------- Physical count sheet ----------
let cs = { cat: "", loc: "", q: "", date: today(), counts: {} };
async function countSheet(pane) {
  const w = state.warehouse;
  const items = await loadStock(w);
  const cats = [...new Set(items.map((i) => i.category).filter(Boolean))].sort((a, b) => catOrder(a) - catOrder(b) || a.localeCompare(b));
  if (!cs.cat || !cats.includes(cs.cat)) cs.cat = cats[0] || "";
  const draw = () => {
    const inCat = items.filter((i) => i.category === cs.cat);
    const locs = [...new Set(inCat.map((i) => i.location).filter(Boolean))].sort();
    const s = searchTerm(cs.q).toLowerCase();
    const list = inCat.filter((i) => (!cs.loc || i.location === cs.loc) && (!s || i.code.toLowerCase().includes(s) || i.description.toLowerCase().includes(s)))
      .sort((a, b) => (a.location || "~").localeCompare(b.location || "~") || a.code.localeCompare(b.code));
    const sum = () => {
      const counted = list.filter((i) => cs.counts[i.id] !== undefined && cs.counts[i.id] !== "").length;
      const withVar = list.filter((i) => cs.counts[i.id] !== undefined && cs.counts[i.id] !== "" && Number(cs.counts[i.id]) !== i.qty).length;
      $("#sum", pane).innerHTML = `<b>${counted} of ${list.length}</b> ${esc(cs.cat)} items counted · ${withVar ? `<b>${withVar}</b> items with a variance` : "No variances entered yet"}`;
    };
    pane.innerHTML = `<section class="panel">
      <p class="muted">One category at a time, in the warehouse's counting order (by location, then code). Only rows with a variance become adjustments.</p>
      <div class="toolbar">
        <label>Category<select id="cat">${cats.map((c) => `<option ${c === cs.cat ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></label>
        <label>Date counted<input id="dt" type="date" max="${today()}" value="${cs.date}"></label>
        <label>Location<select id="loc"><option value="">All locations</option>${locs.map((l) => `<option ${l === cs.loc ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>
        <label class="grow">Find<input id="q" type="search" value="${esc(cs.q)}" placeholder="Code or description"></label>
        <button class="btn" id="pr">Print count sheet</button><button class="btn" id="ex">Export to Excel</button>
      </div>
      <p id="sum"></p>
      <div class="table-wrap tall"><table><thead><tr><th>#</th><th>Code</th><th>Description</th><th>U/M</th><th>Location</th><th class="n">System qty</th><th style="width:130px">Actual count</th><th class="n">Variance</th></tr></thead>
        <tbody>${list.map((i, k) => { const a = cs.counts[i.id]; const v = a === undefined || a === "" ? null : Number(a) - i.qty;
          return `<tr><td>${k + 1}</td><td class="code">${esc(i.code)}</td><td>${esc(i.description)}</td><td>${esc(i.uom)}</td><td>${esc(i.location)}</td><td class="n">${qty(i.qty)}</td>
          <td><input type="number" min="0" step="any" data-id="${i.id}" value="${a ?? ""}"></td>${varCell(v)}</tr>`; }).join("")}</tbody></table></div>
      <div class="actions"><button class="btn btn-primary" id="go">${isAdmin() ? "Apply count adjustments" : "Submit count for approval"}</button></div></section>`;
    $("#cat", pane).onchange = (e) => { cs.cat = e.target.value; cs.loc = ""; draw(); };
    $("#loc", pane).onchange = (e) => { cs.loc = e.target.value; draw(); };
    $("#dt", pane).onchange = (e) => { cs.date = e.target.value; };
    let t; $("#q", pane).oninput = (e) => { clearTimeout(t); t = setTimeout(() => { cs.q = e.target.value; draw(); $("#q", pane).focus(); }, 400); };
    sum();
    $$("input[data-id]", pane).forEach((inp) => (inp.oninput = () => {
      cs.counts[inp.dataset.id] = inp.value;
      const i = list.find((x) => x.id === inp.dataset.id);
      inp.closest("tr").querySelector("td.var").outerHTML = varCell(inp.value === "" ? null : Number(inp.value) - i.qty);
      sum();
    }));
    $("#ex", pane).onclick = () => exportXlsx(`count-sheet-${cs.cat}-${cs.date}.xlsx`, "Count sheet", list.map((i, k) => ({ "#": k + 1, Code: i.code, Description: i.description,
      "U/M": i.uom, Location: i.location, "System qty": i.qty, "Actual count": cs.counts[i.id] ?? "", Variance: cs.counts[i.id] ? Number(cs.counts[i.id]) - i.qty : "" })));
    $("#pr", pane).onclick = () => printForm("Physical Count Sheet", `<p><b>${esc(cs.cat)}</b> · ${esc(cs.loc || "All locations")} · Date counted: ${fmtDate(cs.date)} · Site location: ${esc(w.name)}</p>
      <table class="small"><thead><tr><th>#</th><th>Code</th><th>Item description</th><th>U/M</th><th class="n">MUR qty</th><th>Actual</th><th>Remarks</th></tr></thead>
      <tbody>${list.map((i, k) => `<tr><td>${k + 1}</td><td>${esc(i.code)}</td><td>${esc(i.description)}</td><td>${esc(i.uom)}</td><td class="n">${qty(i.qty)}</td><td>${cs.counts[i.id] ?? ""}</td><td style="width:120px"></td></tr>`).join("")}</tbody></table>
      <div class="sign"><div>Counted by</div><div>Verified by</div><div>Noted by<br><b>${esc(state.settings.notedBy || "")}</b></div></div>`);
    $("#go", pane).onclick = async () => {
      const rows = list.filter((i) => cs.counts[i.id] !== undefined && cs.counts[i.id] !== "" && Number(cs.counts[i.id]) !== i.qty).map((i) => ({ item_id: i.id, actual: Number(cs.counts[i.id]) }));
      if (!rows.length) return toast("Enter at least one actual count that differs from the system quantity.", "bad");
      if (!(await confirmBox("Save count adjustments?", `This creates ${rows.length} adjustment(s) ${isAdmin() ? "and updates stock now" : "for admin approval"}.`, "Save"))) return;
      const { data, error } = await sb.rpc("save_count_sheet", { p: { warehouse_id: w.id, adj_date: cs.date, rows } });
      if (error) return toast(errText(error), "bad");
      if (data.errors.length) dialog(`<h2>${data.saved} adjustments saved</h2><p>These were not saved:</p><ul>${data.errors.map((x) => `<li>${esc(x)}</li>`).join("")}</ul><div class="actions"><button class="btn btn-primary" data-close>Close</button></div>`);
      else toast(`${data.saved} adjustments saved.`);
      cs.counts = {}; countSheet(pane);
    };
  };
  draw();
}

// ---------- Waiting for approval ----------
async function approval(pane) {
  const { data, error } = await sb.from("adjustments").select(SEL).eq("warehouse_id", state.warehouse.id).eq("status", "pending").order("requested_at");
  if (error) { pane.innerHTML = `<p class="note note-bad">${esc(errText(error))}</p>`; return; }
  pane.innerHTML = `<section class="panel"><h2>Waiting for approval</h2>${data.length ? `<div class="table-wrap"><table><thead><tr><th>No.</th><th>Date</th><th>Item</th><th class="n">System</th>
    <th class="n">Variance</th><th class="n">Value</th><th>Reason</th><th>Requested by</th><th></th></tr></thead>
    <tbody>${data.map((a) => `<tr><td class="code">${esc(a.adj_no)}</td><td>${fmtDate(a.adj_date)}</td><td><b>${esc(a.items.code)}</b> ${esc(a.items.description)}</td>
      <td class="n">${qty(a.system_qty)}</td><td class="n">${sign(a.variance)}</td><td class="n">${a.variance > 0 ? "₱" + money(a.variance * (a.unit_cost || 0)) : "FIFO"}</td>
      <td>${esc(a.reason)}${a.remarks ? `<br><small class="muted">${esc(a.remarks)}</small>` : ""}</td><td>${esc(a.req?.full_name || "")}</td>
      <td style="white-space:nowrap">${isAdmin() ? `<button class="btn btn-sm btn-primary" data-ok="${a.id}">Approve</button> <button class="btn btn-sm" data-no="${a.id}">Reject</button>` : `<span class="pill pill-warn">Pending</span>`}</td></tr>`).join("")}</tbody></table></div>`
    : `<p class="empty">Nothing is waiting for approval.</p>`}</section>`;
  const decide = async (id, ok) => {
    const a = data.find((x) => x.id === id);
    let note = "";
    if (ok) {
      const { data: soh } = await sb.from("item_stock").select("qty").eq("item_id", a.item_id).eq("warehouse_id", a.warehouse_id).maybeSingle();
      const cur = Number(soh?.qty || 0), v = a.mode === "count" ? a.actual_qty - cur : Number(a.variance);
      const moved = a.mode === "count" && cur !== Number(a.system_qty);
      if (!(await confirmBox(`Approve ${a.adj_no}?`, `Stock of ${a.items.code} changes by ${sign(v)} ${a.items.uom}.` +
        (moved ? ` Counted ${qty(a.actual_qty)}; stock is now ${qty(cur)} (it was ${qty(a.system_qty)} when counted), so the change is ${sign(v)} instead of ${sign(a.variance)}.` : ""), "Approve"))) return;
    } else {
      note = prompt(`Reject ${a.adj_no}? Stock stays as it is. Note (optional):`, "");
      if (note === null) return;
    }
    const { error: e } = await sb.rpc("decide_adjustment", { p_id: id, p_approve: ok, p_note: note });
    if (e) return toast(errText(e), "bad");
    toast(`${a.adj_no} ${ok ? "approved. Stock updated." : "rejected."}`);
    approval(pane);
  };
  $$("[data-ok]", pane).forEach((b) => (b.onclick = () => decide(b.dataset.ok, true)));
  $$("[data-no]", pane).forEach((b) => (b.onclick = () => decide(b.dataset.no, false)));
}

// ---------- Adjustment history ----------
let hm = today().slice(0, 7);
async function history(pane) {
  const [from, to] = monthRange(hm);
  const { data, error } = await sb.from("adjustments").select(SEL).eq("warehouse_id", state.warehouse.id).is("archived_at", null).gte("adj_date", from).lte("adj_date", to).order("adj_date", { ascending: false }).order("adj_no", { ascending: false });
  if (error) { pane.innerHTML = `<p class="note note-bad">${esc(errText(error))}</p>`; return; }
  pane.innerHTML = `<section class="panel"><div class="toolbar"><h2 class="grow" style="margin:0">Adjustment history</h2><label>Month<input type="month" id="hm" value="${hm}"></label>
    <button class="btn" id="hx">Export to Excel</button></div>
    ${data.length ? `<div class="table-wrap"><table><thead><tr><th>No.</th><th>Date</th><th>Item</th><th class="n">Variance</th><th class="n">Value</th><th>Reason</th><th>Requested by</th><th>Status</th><th></th></tr></thead>
    <tbody>${data.map((a) => `<tr><td class="code">${esc(a.adj_no)}</td><td>${fmtDate(a.adj_date)}</td><td><b>${esc(a.items.code)}</b> ${esc(a.items.description)}</td>
      <td class="n">${sign(a.variance)}</td><td class="n">${a.status === "approved" ? "₱" + money(a.amount) : ""}</td><td>${esc(a.reason)}</td><td>${esc(a.req?.full_name || "")}</td>
      <td>${pill(a.status)}</td><td><button class="btn btn-sm" data-v="${a.id}">View</button></td></tr>`).join("")}</tbody></table></div>` : `<p class="empty">No adjustments this month.</p>`}</section>`;
  $("#hm", pane).onchange = (e) => { if (e.target.value) { hm = e.target.value; history(pane); } };
  $("#hx", pane).onclick = () => exportXlsx(`adjustments-${state.warehouse.code}-${hm}.xlsx`, "Adjustments", data.map((a) => ({ "No.": a.adj_no, Date: a.adj_date, Code: a.items.code,
    Description: a.items.description, "U/M": a.items.uom, Type: a.mode, "System qty": Number(a.system_qty), "Actual count": a.actual_qty ?? "", Variance: Number(a.variance),
    Value: Number(a.amount), Reason: a.reason, Remarks: a.remarks || "", "Requested by": a.req?.full_name || "", Status: ST[a.status][0], "Approved / rejected by": a.dec?.full_name || "", Note: a.decision_note || "" })));
  $$("[data-v]", pane).forEach((b) => (b.onclick = () => view(data.find((x) => x.id === b.dataset.v))));
}
function view(a) {
  const body = `<div class="meta"><div><b>No.</b> ${esc(a.adj_no)}</div><div><b>Date</b> ${fmtDate(a.adj_date)}</div><div><b>Warehouse</b> ${esc(state.warehouse.code)}</div>
    <div style="grid-column:1/-1"><b>Item</b> ${esc(a.items.code)} ${esc(a.items.description)}</div><div><b>Reason</b> ${esc(a.reason)}</div>
    <div><b>System qty</b> ${qty(a.system_qty)} ${esc(a.items.uom)}</div><div><b>Actual count</b> ${a.actual_qty != null ? qty(a.actual_qty) : "n/a"}</div>
    <div><b>Variance</b> ${sign(a.variance)} (₱${money(a.amount)}) ${a.variance > 0 ? `at ₱${money(a.unit_cost)}` : "FIFO"}</div>
    <div style="grid-column:1/-1"><b>Remarks</b> ${esc(a.remarks || "")}</div>${a.decision_note ? `<div style="grid-column:1/-1"><b>Note</b> ${esc(a.decision_note)}</div>` : ""}</div>
    <div class="sign"><div>Requested by<br><b>${esc(a.req?.full_name || "")}</b></div><div>${a.status === "rejected" ? "Rejected" : "Approved"} by<br><b>${esc(a.dec?.full_name || "")}</b></div><div>Status<br><b>${ST[a.status][0]}</b></div></div>`;
  const d = dialog(`<h2>Inventory Adjustment ${esc(a.adj_no)} ${pill(a.status)}</h2>${body}<div class="actions"><button class="btn" data-close>Close</button><button class="btn btn-primary" id="vp">Print</button></div>`, { wide: true });
  $("#vp", d).onclick = () => printForm("Inventory Adjustment", body);
}
