// Receiving: receive a delivery (against an encoded PO, or a new PO recorded from the delivery) (same fields as the current Central Warehouse app),
// the register of every Receiving Report (RR), and a printable RR.
import { sb, state, esc, $, $$, qty, money, toast, errText, canEdit, today, fmtDate, exportXlsx, searchTerm, printForm, when, activeItems, fetchAll, catName, signBlock } from "./lib.js";
import { notHere } from "./lines.js";
import { projectOptions, projectName, statusPill } from "./lib.js";
import { canVoid, canCorrect, voidNote, voidStamp, historyPanel, voidDialog, correctDialog, statusFilterHtml, applyStatusFilter, editMark } from "./edits.js";

let view = { q: "", from: "", to: "", cat: "", st: "active" };
const STATUSES = ["Accepted", "Partially Accepted", "Rejected"];

export async function render(el, [id, poId] = []) {
  if (id === "new") return form(el, poId);
  if (id) return detail(el, id);
  const w = state.warehouse;
  const cats = [...new Set(state.categories.filter((c) => !w.item_categories?.length || w.item_categories.includes(c.id)).map((c) => c.name))];
  el.innerHTML = `
    <div class="page-head"><div><h1>Receiving</h1>
      <p>Deliveries received in <b>${esc(w.code)}</b>. Every delivery is received against its PO and needs a DR / SI number.</p></div>
      <div class="actions" style="margin:0">${canEdit() ? `<a class="btn btn-primary" href="#/receiving/new">Receive delivery</a>` : ""}</div></div>
    <section class="panel">
      <div class="toolbar" id="rrFilters">
        <label>From<input id="from" type="date" value="${view.from}"></label>
        <label>To<input id="to" type="date" value="${view.to}"></label>
        <label>Category<select id="cat"><option value="">All categories</option>${cats.map((c) => `<option ${c === view.cat ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></label>
        ${statusFilterHtml(view.st)}
        <label class="grow">Find<input id="q" type="search" placeholder="RR#, supplier, PO#, RS#, DR#, item, category, received by" value="${esc(view.q)}"></label>
        <button class="btn" id="prl">Print list</button>
        <button class="btn" id="exp">Export to Excel</button>
      </div>
      <p class="muted" id="rrCount"></p>
      <div id="list"><p class="muted">Loading…</p></div>
    </section>`;
  let t;
  $("#q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { view.q = e.target.value; load(); }, 300); });
  $("#from").onchange = (e) => { view.from = e.target.value; load(); };
  $("#to").onchange = (e) => { view.to = e.target.value; load(); };
  $("#cat").onchange = (e) => { view.cat = e.target.value; load(); };
  $("#stf").onchange = (e) => { view.st = e.target.value; load(); };
  // Print and Excel follow the filters; with a category chosen, only that category's lines (as in the CW app).
  const lines = async () => { const list = await load(); return list.flatMap((d) => d.lines.map((l) => ({ d, l }))); };
  $("#exp").onclick = async () => {
    const rows = await lines();
    if (!rows.length) return toast("No receiving reports in the list to export. Check the dates and filters.", "bad");
    exportXlsx(`receiving-${w.code}${view.cat ? "-" + view.cat : ""}${view.from ? "-" + view.from : ""}${view.to ? "-to-" + view.to : ""}.xlsx`, "Receiving", rows.map(({ d, l }) => ({
      "RR no.": d.doc_no, Date: d.doc_date, "RS no.": d.requisitions?.rs_no || "", "PO no.": d.purchase_orders?.po_no || "", "DR / SI": d.dr_no || d.si_no || "",
      Supplier: d.supplier || "", Code: l.items.code, Description: l.items.description, Category: l.cat, "U/M": l.items.uom,
      "Qty delivered": Number(l.qty_delivered ?? l.qty), Status: l.receive_status || "Accepted", "Qty accepted": Number(l.qty),
      "Unit price": Number(l.unit_cost), Amount: Number(l.amount), Remarks: l.remarks || "", "Received by": d.received_by || "", "Inspected by": d.inspected_by || "", "RR status": d.status === "voided" ? "Voided" : d.edit_count > 0 ? "Corrected" : "Posted" })));
  };
  $("#prl").onclick = async () => {
    const rows = await lines();
    if (!rows.length) return toast("No receiving reports in the list to print. Check the dates and filters.", "bad");
    const total = rows.reduce((a, { l }) => a + Number(l.amount || 0), 0);
    printForm(`Warehouse - Receiving${view.cat ? " - " + view.cat : ""}`, `<p>${esc(w.code)} · ${view.from ? fmtDate(view.from) : "Start"} to ${fmtDate(view.to || today())}${view.q ? ` · Find: ${esc(view.q)}` : ""}</p>
      <table class="small"><thead><tr><th>RR no.</th><th>Date</th><th>PO no.</th><th>Supplier</th><th>Code</th><th>Description</th><th>Category</th><th>U/M</th><th class="n">Delivered</th><th>Status</th><th class="n">Accepted</th><th class="n">Unit price</th><th class="n">Amount</th></tr></thead>
      <tbody>${rows.map(({ d, l }) => `<tr><td>${esc(d.doc_no)}</td><td>${fmtDate(d.doc_date)}</td><td>${esc(d.purchase_orders?.po_no || "")}</td><td>${esc(d.supplier || "")}</td>
        <td>${esc(l.items.code)}</td><td>${esc(l.items.description)}</td><td>${esc(l.cat)}</td><td>${esc(l.items.uom)}</td><td class="n">${qty(l.qty_delivered ?? l.qty)}</td>
        <td>${esc(l.receive_status || "Accepted")}</td><td class="n">${qty(l.qty)}</td><td class="n">${money(l.unit_cost)}</td><td class="n">${money(l.amount)}</td></tr>`).join("")}</tbody>
      <tfoot><tr><th colspan="12" style="text-align:right">Total</th><th class="n">${money(total)}</th></tr></tfoot></table>${signBlock({ name: state.profile?.full_name })}`, { landscape: true });
  };
  await load();
}

// The RR list for the filters. Returns the RRs shown, each with its lines (only the chosen category's lines when one is chosen).
async function load() {
  const w = state.warehouse;
  const sel = "id,doc_no,doc_date,status,edit_count,dr_no,si_no,supplier,received_by,inspected_by,purchase_orders(po_no),requisitions(rs_no),document_lines(qty,qty_delivered,receive_status,unit_cost,amount,remarks,items(code,description,uom,category_id))";
  const q = () => { let x = sb.from("documents").select(sel).eq("warehouse_id", w.id).eq("doc_type", "RR").is("archived_at", null);
    x = applyStatusFilter(x, view.st);
    if (view.from) x = x.gte("doc_date", view.from); if (view.to) x = x.lte("doc_date", view.to);
    return x.order("doc_date", { ascending: false }).order("created_at", { ascending: false }); };
  let data, error;
  try { data = await fetchAll(q); } catch (e) { error = e; }
  const box = $("#list");
  if (!box) return [];
  if (error) { box.innerHTML = `<p class="note note-bad">${esc(errText(error))}</p>`; return []; }
  const s = (searchTerm(view.q) || "").toLowerCase();
  let list = data.map((d) => ({ ...d, lines: d.document_lines.map((l) => ({ ...l, cat: catName(l.items.category_id) })) }));
  if (s) list = list.filter((d) => [d.doc_no, d.supplier, d.dr_no, d.si_no, d.received_by, d.inspected_by, d.purchase_orders?.po_no, d.requisitions?.rs_no,
    ...d.lines.map((l) => `${l.items.code} ${l.items.description} ${l.cat}`)].some((v) => (v || "").toLowerCase().includes(s)));
  if (view.cat) list = list.filter((d) => d.lines.some((l) => l.cat === view.cat)).map((d) => ({ ...d, lines: d.lines.filter((l) => l.cat === view.cat) }));
  const total = list.reduce((a, d) => a + d.lines.reduce((b, l) => b + Number(l.amount || 0), 0), 0);
  $("#rrCount").textContent = list.length ? `${list.length} receiving report${list.length === 1 ? "" : "s"}${view.cat ? " · " + view.cat + " lines only" : ""} · ₱${money(total)}` : "";
  if (!list.length) { box.innerHTML = `<p class="empty">${data.length || s ? "No receiving reports match the filters." : "No deliveries received yet."}</p>`; return []; }
  box.innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>RR no.</th><th>Date</th><th>RS no.</th><th>PO no.</th><th>Supplier</th><th>Category</th><th>DR / SI no.</th><th class="n">Lines</th><th class="n">Amount</th><th>Received by</th><th>Status</th></tr></thead>
    <tbody>${list.map((r) => `<tr class="clickable" data-id="${r.id}"><td class="code">${esc(r.doc_no)}</td><td>${fmtDate(r.doc_date)}</td>
      <td>${esc(r.requisitions?.rs_no || "")}</td><td>${esc(r.purchase_orders?.po_no || "")}</td><td>${esc(r.supplier || "")}</td>
      <td>${esc([...new Set(r.lines.map((l) => l.cat).filter(Boolean))].join(", "))}</td>
      <td>${esc(r.dr_no || r.si_no || "")}</td><td class="n">${r.lines.length}</td><td class="n">${money(r.lines.reduce((b, l) => b + Number(l.amount || 0), 0))}</td>
      <td>${esc(r.received_by || "")}</td><td>${r.status === "voided" ? statusPill("voided") : statusPill("posted")}${r.edit_count > 0 ? editMark({ edit_count: r.edit_count }) : ""}</td></tr>`).join("")}</tbody></table></div>`;
  $$("tr[data-id]", box).forEach((tr) => (tr.onclick = () => (location.hash = "#/receiving/" + tr.dataset.id)));
  return list;
}

// ---------------------------------------------------------------- Receive delivery form
async function form(el, poId) {
  if (!canEdit()) { el.innerHTML = `<p class="note note-bad">You can't receive deliveries.</p>`; return; }
  const w = state.warehouse;
  const startSpecial = poId === "special";
  if (startSpecial) poId = null;
  const cats = state.categories.filter((c) => !w.item_categories?.length || w.item_categories.includes(c.id));
  const bus = state.settings.businessUnits || ["BUILDERS", "CONSTRUCTION"];
  const { data: rrNo } = await sb.rpc("peek_doc_no", { p_wh: w.id, p_type: "RR" });
  el.innerHTML = `
    <div class="page-head"><div><p><a href="#/receiving">← Receiving</a></p><h1>Receive delivery</h1>
      <p id="kindHint">Stock goes up by the <b>accepted</b> quantity only. The unit price becomes the item's latest cost.</p></div>
      <div style="text-align:right"><small class="muted">Receiving report no.</small><div class="rrno">${esc(rrNo || "")}</div></div></div>
    <section class="panel">
      <form id="f" autocomplete="off">
        <div class="grid4">
          <label class="span2">PO type<select name="kind"><option value="stock">Stock PO (goes into stock)</option>
            <option value="special">Special PO (held for a project, released on MDR / TS)</option></select></label>
          <label>Date received<input name="doc_date" type="date" required max="${today()}" value="${today()}"></label>
          <label>Requisition slip no.<input name="rs_no" placeholder="RS# (optional)"></label>
          <label>Purchase order no. *<input name="po_no" required placeholder="Type the PO no."></label>
          <label>DR / SI / CI / invoice # *<input name="dr_no" required placeholder="e.g. DR#1234 or SI#5804"></label>
          <label class="span2">Supplier *<input name="supplier" required></label>
          <label>Name of requestor<input name="requestor"></label>
          <label>Approver<input name="approver"></label>
          <label>Received by<input name="received_by" value="${esc(state.profile.full_name)}"></label>
          <label>Inspected by<input name="inspected_by" placeholder="Name of inspector" list="inspList"><datalist id="inspList">${(state.settings.inspectors || []).map((x) => `<option value="${esc(x)}">`).join("")}</datalist></label>
          <label>Plate #<input name="plate_no" placeholder="If delivered by vehicle"></label>
          <label>Remarks<input name="remarks"></label>
        </div>
        <div class="grid4 hidden" id="spf" style="margin-top:10px">
          <label class="span2">Project the PO is for *<select name="project_id">${projectOptions("")}</select></label>
          <label>Business unit *<select name="business_unit"><option value="">Select…</option>${bus.map((b) => `<option>${esc(b)}</option>`).join("")}</select></label>
          <label>Category <small class="muted">intended for</small> *<select name="category_id"><option value="">Select…</option>${cats.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("")}</select></label>
        </div>
        <p class="note hidden" id="ponote"></p>
        <datalist id="rrItems"></datalist>
        <div class="table-wrap" style="margin-top:12px"><table id="rrTable">
          <thead><tr><th style="min-width:240px">Item description</th><th>U/M</th><th class="n po-col">PO balance</th><th class="n" style="width:110px">Qty delivered</th>
            <th style="width:170px">Status when received</th><th class="n" style="width:110px">Qty accepted</th><th class="n" style="width:120px">Unit price</th>
            <th class="n">Total price</th><th>Remarks</th><th></th></tr></thead>
          <tbody id="rows"></tbody>
          <tfoot><tr><td colspan="3"><button type="button" class="btn btn-sm" id="addrow">Add item</button></td><td class="n"><b id="tDel">0</b></td><td></td>
            <td class="n"><b id="tAcc">0</b></td><td></td><td class="n"><b id="tAmt">₱0.00</b></td><td colspan="2"></td></tr></tfoot>
        </table></div>
        <p class="muted" style="font-size:13px">Item missing from the list? Add it under <a href="#/items">Items</a> first.</p>
        <p class="note note-bad hidden" id="err"></p>
        <div class="actions"><a class="btn" href="#/receiving">Cancel</a><button type="button" class="btn" id="clear">Clear form</button>
          <button class="btn btn-primary" id="save">Save receiving report</button></div>
      </form>
    </section>`;
  const f = $("#f", el), tb = $("#rows", el), note = $("#ponote", el), dl = $("#rrItems", el);
  let po = null;      // an encoded PO that was loaded; null = new PO made from this delivery
  let rsReq = 0;
  const syncKind = () => {
    const sp = f.kind.value === "special";
    $("#spf", el).classList.toggle("hidden", !sp);
    $("#kindHint", el).innerHTML = sp
      ? "Special PO items are <b>not added to stock</b>. The accepted items wait in the warehouse until they are released to the project on an MDR or TS (Special PO → Release)."
      : "Stock goes up by the <b>accepted</b> quantity only. The unit price becomes the item's latest cost.";
  };
  f.kind.addEventListener("change", syncKind);
  if (startSpecial) f.kind.value = "special";
  syncKind();
  $("#clear", el).onclick = () => form(el, null);

  const totals = () => {
    let d = 0, a = 0, m = 0;
    $$("tr", tb).forEach((tr) => {
      const dq = Number(tr.querySelector(".dq").value || 0), st = tr.querySelector(".st").value;
      const aqI = tr.querySelector(".aq");
      if (st === "Accepted") aqI.value = dq || "";
      if (st === "Rejected") aqI.value = dq ? 0 : "";
      aqI.readOnly = st !== "Partially Accepted";
      const aq = Number(aqI.value || 0), uc = Number(tr.querySelector(".uc").value || 0);
      tr.querySelector(".amt").textContent = money(aq * uc);
      d += dq; a += aq; m += aq * uc;
    });
    $("#tDel", el).textContent = qty(d); $("#tAcc", el).textContent = qty(a); $("#tAmt", el).textContent = "₱" + money(m);
  };

  // one delivery line; l = PO line (encoded PO) or nothing (typed item)
  let timer;
  function addRow(l) {
    const tr = document.createElement("tr");
    const bal = l ? Number(l.qty) - Number(l.qty_received) : null;
    if (l) { tr.dataset.line = l.id; tr.dataset.bal = bal; tr._item = l.items; }
    tr.innerHTML = `
      <td>${l ? `<b class="code">${esc(l.items.code)}</b> ${esc(l.items.description)}`
        : `<input class="it" list="rrItems" placeholder="Type code or description" spellcheck="false"><div class="desc muted" style="font-size:12px"></div>`}</td>
      <td class="uom">${l ? esc(l.items.uom) : ""}</td><td class="n po-col">${l ? qty(bal) : ""}</td>
      <td><input class="dq n" type="number" min="0" step="any" placeholder="0"></td>
      <td><select class="st">${STATUSES.map((s) => `<option>${s}</option>`).join("")}</select></td>
      <td><input class="aq n" type="number" min="0" step="any" readonly></td>
      <td><input class="uc n" type="number" min="0" step="any" value="${l ? Number(l.unit_cost) : ""}"></td>
      <td class="n amt">0.00</td><td><input class="rm" placeholder="e.g. 2 pcs damaged"></td>
      <td>${l ? "" : `<button type="button" class="btn btn-sm del" title="Remove line">×</button>`}</td>`;
    tb.appendChild(tr);
    tr.querySelectorAll("input, select").forEach((i) => { i.addEventListener("input", totals); i.addEventListener("change", totals); });
    tr.querySelector(".del")?.addEventListener("click", () => { tr.remove(); totals(); });
    const it = tr.querySelector(".it");
    if (it) {
      it.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => suggest(it.value), 250); });
      it.addEventListener("change", () => (tr._pending = lookup(tr)));
    }
    totals();
    return tr;
  }
  async function suggest(text) {
    const s = searchTerm(text);
    if (s.length < 2) return;
    const { data } = await activeItems("code,description,uom")
      .or(`code.ilike.%${s}%,description.ilike.%${s}%`).order("code").limit(20);
    dl.innerHTML = (data || []).map((i) => `<option value="${esc(i.code)}">${esc(i.description)} (${esc(i.uom)})</option>`).join("");
  }
  async function lookup(tr) {
    const code = tr.querySelector(".it").value.trim();
    if (tr._item && tr._item.code.toUpperCase() === code.toUpperCase()) return;
    tr._item = null; tr.querySelector(".desc").textContent = ""; tr.querySelector(".uom").textContent = "";
    if (!code) return;
    const { data } = await activeItems("id,code,description,uom,unit_cost").ilike("code", code).limit(1);
    const i = data?.[0];
    if (!i) { tr.querySelector(".desc").innerHTML = `<span class="bad-text">${esc(notHere(code))}</span>`; return; }
    tr._item = i;
    tr.querySelector(".it").value = i.code;
    tr.querySelector(".desc").textContent = i.description;
    tr.querySelector(".uom").textContent = i.uom;
    if (!tr.querySelector(".uc").value) tr.querySelector(".uc").value = Number(i.unit_cost) || "";
    totals();
  }
  const freeMode = (msg) => {
    po = null;
    f.rs_no.readOnly = false;
    for (const n of ["kind", "project_id", "business_unit", "category_id"]) f[n].disabled = false;
    $("#addrow", el).hidden = false;
    $("#rrTable", el).classList.add("free"); $("#rrTable tfoot td", el).colSpan = 2;
    if (!tb.querySelector("tr:not([data-line])")) { tb.innerHTML = ""; addRow(); }
    if (msg) { note.textContent = msg; note.className = "note"; } else note.className = "note hidden";
  };

  async function loadPo(where) {
    note.className = "note hidden";
    let q = sb.from("purchase_orders").select("*,requisitions(rs_no,requested_by)").eq("warehouse_id", w.id);
    q = where.id ? q.eq("id", where.id) : q.ilike("po_no", where.no.trim());
    const { data } = await q.maybeSingle();
    if (!el.isConnected) return;
    if (!data) {
      if (po) tb.innerHTML = "";   // leaving an encoded PO: start typed lines fresh
      return freeMode(where.no.trim() ? `PO ${where.no.trim().toUpperCase()} is not encoded yet. Type the items below; the PO is recorded from this delivery.` : "");
    }
    if (data.is_cancelled) { freeMode(); note.textContent = `PO ${data.po_no} is cancelled.`; note.className = "note note-bad"; return; }
    const { data: lines } = await sb.from("po_lines").select("id,qty,qty_received,unit_cost,items(id,code,description,uom)").eq("po_id", data.id).order("sort");
    const open = (lines || []).filter((l) => Number(l.qty_received) < Number(l.qty));
    f.po_no.value = data.po_no;
    f.rs_no.value = data.requisitions?.rs_no || "";
    f.rs_no.readOnly = true;
    if (!f.supplier.value) f.supplier.value = data.supplier || "";
    if (!f.requestor.value) f.requestor.value = data.requisitions?.requested_by || "";
    $("#addrow", el).hidden = true;
    $("#rrTable", el).classList.remove("free"); $("#rrTable tfoot td", el).colSpan = 3;
    tb.innerHTML = "";
    if (!open.length) { po = null; note.textContent = `Everything on PO ${data.po_no} has been received.`; note.className = "note note-bad"; return totals(); }
    po = data;
    f.kind.value = data.kind; f.kind.disabled = true;
    if (data.kind === "special") {
      f.project_id.value = data.project_id || ""; f.project_id.disabled = !!data.project_id;
      f.business_unit.value = data.business_unit || ""; f.business_unit.disabled = !!data.business_unit;
      const pc = state.categories.find((c) => c.name === data.category);
      f.category_id.value = pc?.id || ""; f.category_id.disabled = !!pc;
    }
    syncKind();
    open.forEach((l) => addRow(l));
    note.textContent = `PO ${data.po_no} is encoded: its items and balances are loaded. Enter the qty delivered.`; note.className = "note note-ok";
    tb.querySelector(".dq")?.focus();
  }
  f.po_no.addEventListener("change", () => loadPo({ no: f.po_no.value }));
  f.rs_no.addEventListener("change", async () => {
    if (po) return;
    const v = f.rs_no.value.trim(), n = ++rsReq;
    if (!v) return;
    const { data } = await sb.from("requisitions").select("rs_no,requested_by,is_cancelled").eq("warehouse_id", w.id).ilike("rs_no", v).maybeSingle();
    if (n !== rsReq) return;
    if (!data || data.is_cancelled) { note.textContent = `RS ${v} is not encoded in ${w.code}. Encode the RS first, or leave the RS no. blank.`; note.className = "note note-bad"; return; }
    f.rs_no.value = data.rs_no;
    if (!f.requestor.value) f.requestor.value = data.requested_by || "";
    if (note.classList.contains("note-bad")) note.className = "note hidden";
  });
  $("#addrow", el).onclick = () => addRow().querySelector(".it").focus();
  freeMode();
  if (poId) loadPo({ id: poId });
  else f.po_no.focus();

  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#err", el);
    err.classList.add("hidden");
    const fail = (m) => { err.textContent = m; err.classList.remove("hidden"); };
    if (!f.dr_no.value.trim()) return fail("Every delivery needs a DR, SI, CI or invoice number.");
    await Promise.all($$("tr", tb).map((tr) => tr._pending));
    const lines = [], seen = new Set();
    for (const [i, tr] of $$("tr", tb).entries()) {
      const dq = Number(tr.querySelector(".dq").value || 0);
      const typed = tr.querySelector(".it")?.value.trim();
      if (dq <= 0) { if (typed && !po) return fail(`Line ${i + 1}: enter the qty delivered, or remove the line.`); continue; }
      if (!tr._item) return fail(`Line ${i + 1}: ${typed ? notHere(typed) : "enter an item code"}.`);
      const code = tr._item.code;
      if (!po) { if (seen.has(code)) return fail(`${code} is listed twice. Combine the quantities on one line.`); seen.add(code); }
      const st = tr.querySelector(".st").value, aq = Number(tr.querySelector(".aq").value || 0);
      if (st === "Partially Accepted" && (aq <= 0 || aq >= dq)) return fail(`${code}: for Partially Accepted, enter a qty accepted more than 0 and less than the qty delivered.`);
      if (po && aq > Number(tr.dataset.bal)) return fail(`${code}: only ${qty(Number(tr.dataset.bal))} left to receive on this PO.`);
      const row = { qty_delivered: dq, status: st, qty_accepted: aq, unit_cost: Number(tr.querySelector(".uc").value || 0), remarks: tr.querySelector(".rm").value };
      if (po) row.po_line_id = tr.dataset.line; else row.item_id = tr._item.id;
      lines.push(row);
    }
    if (!lines.length) return fail("Enter the qty delivered for at least one item.");
    const sp = f.kind.value === "special";
    if (sp && !f.project_id.value) return fail("Pick the project the Special PO is for.");
    if (sp && !f.business_unit.value) return fail(`Pick the business unit: ${bus.join(" or ")}.`);
    if (sp && !f.category_id.value) return fail("Pick the category the PO is for.");
    const head = { doc_date: f.doc_date.value, dr_no: f.dr_no.value, supplier: f.supplier.value,
      requestor: f.requestor.value, approver: f.approver.value, received_by: f.received_by.value, inspected_by: f.inspected_by.value,
      plate_no: f.plate_no.value, remarks: f.remarks.value, lines };
    const btn = $("#save", el); btn.disabled = true;
    if (po && sp && (!po.business_unit || !state.categories.some((c) => c.name === po.category))) {
      const { error: e1 } = await sb.rpc("set_po_bu", { p_po: po.id, p_bu: f.business_unit.value, p_cat: Number(f.category_id.value) });
      if (e1) { btn.disabled = false; return fail(errText(e1)); }
    }
    const { data, error } = po
      ? await sb.rpc("receive_po", { p: { ...head, po_id: po.id } })
      : await sb.rpc("receive_delivery", { p: { ...head, warehouse_id: w.id, po_no: f.po_no.value, rs_no: f.rs_no.value,
          kind: f.kind.value, project_id: f.project_id.value || null, business_unit: f.business_unit.value, category_id: f.category_id.value || null } });
    btn.disabled = false;
    if (error) return fail(errText(error));
    toast(sp ? "Receiving report saved. The accepted Special PO items are waiting for release on an MDR / TS." : "Receiving report saved. Accepted items were added to stock, and the Supervisor and IM Head were notified.");
    location.hash = "#/receiving/" + data;
  });
}

// ---------------------------------------------------------------- RR detail and print
async function detail(el, id) {
  const [{ data: d, error }, { data: lines }] = await Promise.all([
    sb.from("documents").select("*,purchase_orders(id,po_no,kind),requisitions(id,rs_no),warehouses!documents_warehouse_id_fkey(code,name),profiles!documents_posted_by_fkey(full_name)").eq("id", id).maybeSingle(),
    sb.from("document_lines").select("id,qty,qty_delivered,receive_status,unit_cost,amount,remarks,qty_released,items(id,code,description,uom)").eq("doc_id", id).order("sort"),
  ]);
  if (error || !d) { el.innerHTML = `<p class="note note-bad">${esc(error ? errText(error) : "Not found.")}</p>`; return; }
  const total = lines.reduce((a, l) => a + Number(l.amount), 0);
  const table = `<table><thead><tr><th>#</th><th>Code</th><th>Item description</th><th>U/M</th><th class="n">Qty delivered</th><th>Status</th>
      <th class="n">Qty accepted</th><th class="n">Unit price</th><th class="n">Total price</th><th>Remarks</th></tr></thead>
    <tbody>${lines.map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.items.code)}</td><td>${esc(l.items.description)}</td><td>${esc(l.items.uom)}</td>
      <td class="n">${qty(l.qty_delivered ?? l.qty)}</td><td>${esc(l.receive_status || "Accepted")}</td><td class="n">${qty(l.qty)}</td>
      <td class="n">${money(l.unit_cost)}</td><td class="n">${money(l.amount)}</td><td>${esc(l.remarks || "")}</td></tr>`).join("")}</tbody>
    <tfoot><tr><td colspan="8" class="n"><b>Total</b></td><td class="n"><b>${money(total)}</b></td><td></td></tr></tfoot></table>`;
  const f = (label, v) => `<div><small>${label}</small><b>${v || "—"}</b></div>`;
  el.innerHTML = `
    <div class="page-head"><div><p><a href="#/receiving">← Receiving</a></p><h1>Receiving Report ${esc(d.doc_no)} ${d.status === "voided" ? statusPill("voided") : ""}${d.edit_count > 0 ? editMark({ edit_count: d.edit_count }) : ""}</h1></div>
      <div class="actions" style="margin:0">${canCorrect(d) ? `<button class="btn" id="corr">Correct</button>` : ""}${canVoid(d) ? `<button class="btn btn-danger" id="void">Void</button>` : ""}<button class="btn btn-primary" id="print">Print RR</button></div></div>
    ${voidNote(d)}
    ${d.special ? `<p class="note note-warn"><b>Special PO.</b> These items are not in stock: they wait here until released to ${esc(projectName(d.project_id) || "the project")} on an MDR / TS.
      Released so far: ${lines.map((l) => `${esc(l.items.code)} ${qty(l.qty_released)} of ${qty(l.qty)}`).join(" · ")}. <a href="#/special/release">Release items</a></p>` : ""}
    <section class="panel">
      <div class="detail">
        ${f("Date received", fmtDate(d.doc_date))}
        ${d.special ? f("PO type", "Special PO") + f("Project", esc(projectName(d.project_id))) + f("Business unit", esc(d.business_unit)) + f("Category", esc(catName(d.category_id))) : ""}
        ${f("Requisition slip no.", d.requisitions ? `<a href="#/rs/${d.requisitions.id}">${esc(d.requisitions.rs_no)}</a>` : "")}
        ${f("Purchase order no.", d.purchase_orders ? `<a href="#/po/${d.purchase_orders.id}">${esc(d.purchase_orders.po_no)}</a>` : "")}
        ${f("DR / SI no.", esc(d.dr_no || d.si_no))}${f("Supplier", esc(d.supplier))}${f("Name of requestor", esc(d.requestor))}
        ${f("Approver", esc(d.approver))}${f("Received by", esc(d.received_by))}${f("Inspected by", esc(d.inspected_by))}
        ${f("Plate #", esc(d.plate_no))}${f("Posted", `${esc(d.profiles?.full_name || "")} · ${when(d.posted_at)}`)}
        ${d.remarks ? f("Remarks", esc(d.remarks)) : ""}
      </div>
      <div class="table-wrap">${table}</div>
    </section><div id="hist"></div>`;
  historyPanel(d.id).then((h) => { const b = $("#hist", el); if (b) b.innerHTML = h; });
  const again = () => detail(el, id);
  if ($("#void", el)) $("#void", el).onclick = () => voidDialog(d, again);
  if ($("#corr", el)) $("#corr", el).onclick = () => correctDialog(d, lines, again);
  $("#print").onclick = () => printForm("Receiving Report " + d.doc_no, `${voidStamp(d)}
    <div class="meta">
      <div><b>RR no.:</b> ${esc(d.doc_no)}</div><div><b>Date received:</b> ${fmtDate(d.doc_date)}</div><div><b>Warehouse:</b> ${esc(d.warehouses.code)}</div>
      <div><b>RS no.:</b> ${esc(d.requisitions?.rs_no || "")}</div><div><b>PO no.:</b> ${esc(d.purchase_orders?.po_no || "")}</div><div><b>DR / SI no.:</b> ${esc(d.dr_no || d.si_no || "")}</div>
      <div><b>Supplier:</b> ${esc(d.supplier || "")}</div><div><b>Requestor:</b> ${esc(d.requestor || "")}</div><div><b>Plate #:</b> ${esc(d.plate_no || "")}</div>
    </div>${table}
    ${d.remarks ? `<p><b>Remarks:</b> ${esc(d.remarks)}</p>` : ""}
    <div class="sign"><div>Received by<br>${esc(d.received_by || "")}</div><div>Inspected by<br>${esc(d.inspected_by || "")}</div><div>Approved by<br>${esc(d.approver || "")}</div></div>`);
}
