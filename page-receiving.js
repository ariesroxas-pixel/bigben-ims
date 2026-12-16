// Receiving: receive a delivery (against an encoded PO, or a new PO recorded from the delivery) (same fields as the current Central Warehouse app),
// the register of every Receiving Report (RR), and a printable RR.
import { sb, state, esc, $, $$, qty, money, toast, errText, canEdit, today, fmtDate, exportXlsx, searchTerm, printForm, when } from "./lib.js";

let view = { q: "" };
const STATUSES = ["Accepted", "Partially Accepted", "Rejected"];

export async function render(el, [id, poId] = []) {
  if (id === "new") return form(el, poId);
  if (id) return detail(el, id);
  const w = state.warehouse;
  el.innerHTML = `
    <div class="page-head"><div><h1>Receiving</h1>
      <p>Deliveries received in <b>${esc(w.code)}</b>. Every delivery is received against its PO and needs a DR / SI number.</p></div>
      <div class="actions" style="margin:0">${canEdit() ? `<a class="btn btn-primary" href="#/receiving/new">Receive delivery</a>` : ""}</div></div>
    <section class="panel">
      <div class="toolbar">
        <label class="grow">Find<input id="q" type="search" placeholder="RR, DR / SI number or supplier" value="${esc(view.q)}"></label>
        <button class="btn" id="exp">Export to Excel</button>
      </div>
      <div id="list"><p class="muted">Loading…</p></div>
    </section>`;
  let t;
  $("#q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { view.q = e.target.value; load(); }, 300); });
  $("#exp").onclick = async () => {
    const { data } = await sb.from("document_lines").select("qty,qty_delivered,receive_status,unit_cost,amount,remarks,items(code,description,uom),documents!inner(doc_no,doc_date,dr_no,si_no,supplier,warehouse_id,doc_type,received_by,inspected_by,purchase_orders(po_no),requisitions(rs_no))")
      .eq("documents.warehouse_id", w.id).eq("documents.doc_type", "RR").limit(10000);
    exportXlsx(`receiving-${w.code}.xlsx`, "Receiving", (data || []).map((l) => ({ "RR no.": l.documents.doc_no, Date: l.documents.doc_date,
      "RS no.": l.documents.requisitions?.rs_no, "PO no.": l.documents.purchase_orders?.po_no, "DR / SI": l.documents.dr_no || l.documents.si_no,
      Supplier: l.documents.supplier, Code: l.items.code, Description: l.items.description, "U/M": l.items.uom,
      "Qty delivered": Number(l.qty_delivered ?? l.qty), Status: l.receive_status || "Accepted", "Qty accepted": Number(l.qty),
      "Unit price": Number(l.unit_cost), Amount: Number(l.amount), Remarks: l.remarks, "Received by": l.documents.received_by, "Inspected by": l.documents.inspected_by })));
  };
  await load();
}

async function load() {
  let q = sb.from("documents").select("id,doc_no,doc_date,dr_no,si_no,supplier,received_by,purchase_orders(po_no),requisitions(rs_no)")
    .eq("warehouse_id", state.warehouse.id).eq("doc_type", "RR").order("doc_date", { ascending: false }).order("created_at", { ascending: false }).limit(300);
  const s = searchTerm(view.q);
  if (s) q = q.or(`doc_no.ilike.%${s}%,dr_no.ilike.%${s}%,si_no.ilike.%${s}%,supplier.ilike.%${s}%`);
  const { data, error } = await q;
  const box = $("#list");
  if (!box) return;
  if (error) { box.innerHTML = `<p class="note note-bad">${esc(errText(error))}</p>`; return; }
  if (!data.length) { box.innerHTML = `<p class="empty">No deliveries received yet.</p>`; return; }
  box.innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>RR no.</th><th>Date</th><th>RS no.</th><th>PO no.</th><th>Supplier</th><th>DR / SI no.</th><th>Received by</th></tr></thead>
    <tbody>${data.map((r) => `<tr class="clickable" data-id="${r.id}"><td class="code">${esc(r.doc_no)}</td><td>${fmtDate(r.doc_date)}</td>
      <td>${esc(r.requisitions?.rs_no || "")}</td><td>${esc(r.purchase_orders?.po_no || "")}</td><td>${esc(r.supplier || "")}</td>
      <td>${esc(r.dr_no || r.si_no || "")}</td><td>${esc(r.received_by || "")}</td></tr>`).join("")}</tbody></table></div>`;
  $$("tr[data-id]", box).forEach((tr) => (tr.onclick = () => (location.hash = "#/receiving/" + tr.dataset.id)));
}

// ---------------------------------------------------------------- Receive delivery form
async function form(el, poId) {
  if (!canEdit()) { el.innerHTML = `<p class="note note-bad">You can't receive deliveries.</p>`; return; }
  const w = state.warehouse;
  const { data: rrNo } = await sb.rpc("peek_doc_no", { p_wh: w.id, p_type: "RR" });
  el.innerHTML = `
    <div class="page-head"><div><p><a href="#/receiving">← Receiving</a></p><h1>Receive delivery</h1>
      <p>Stock goes up by the <b>accepted</b> quantity only. The unit price becomes the item's latest cost.</p></div>
      <div style="text-align:right"><small class="muted">Receiving report no.</small><div class="rrno">${esc(rrNo || "")}</div></div></div>
    <section class="panel">
      <form id="f" autocomplete="off">
        <div class="grid4">
          <label>Date received<input name="doc_date" type="date" required value="${today()}"></label>
          <label>Requisition slip no.<input name="rs_no" placeholder="RS# (optional)"></label>
          <label>Purchase order no. *<input name="po_no" required placeholder="Type the PO no."></label>
          <label>DR / SI / CI / invoice # *<input name="dr_no" required placeholder="e.g. DR#1234 or SI#5804"></label>
          <label class="span2">Supplier *<input name="supplier" required></label>
          <label>Name of requestor<input name="requestor"></label>
          <label>Approver<input name="approver"></label>
          <label>Received by<input name="received_by" value="${esc(state.profile.full_name)}"></label>
          <label>Inspected by<input name="inspected_by" placeholder="Name of inspector"></label>
          <label>Plate #<input name="plate_no" placeholder="If delivered by vehicle"></label>
          <label>Remarks<input name="remarks"></label>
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
    const { data } = await sb.from("items").select("code,description,uom").eq("status", "active")
      .or(`code.ilike.%${s}%,description.ilike.%${s}%`).order("code").limit(20);
    dl.innerHTML = (data || []).map((i) => `<option value="${esc(i.code)}">${esc(i.description)} (${esc(i.uom)})</option>`).join("");
  }
  async function lookup(tr) {
    const code = tr.querySelector(".it").value.trim();
    if (tr._item && tr._item.code.toUpperCase() === code.toUpperCase()) return;
    tr._item = null; tr.querySelector(".desc").textContent = ""; tr.querySelector(".uom").textContent = "";
    if (!code) return;
    const { data } = await sb.from("items").select("id,code,description,uom,unit_cost").eq("status", "active").ilike("code", code).limit(1);
    const i = data?.[0];
    if (!i) { tr.querySelector(".desc").innerHTML = `<span class="bad-text">No active item with this code</span>`; return; }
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
      if (!tr._item) return fail(`Line ${i + 1}: "${typed || "(blank)"}" is not an active item code.`);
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
    const head = { doc_date: f.doc_date.value, dr_no: f.dr_no.value, supplier: f.supplier.value,
      requestor: f.requestor.value, approver: f.approver.value, received_by: f.received_by.value, inspected_by: f.inspected_by.value,
      plate_no: f.plate_no.value, remarks: f.remarks.value, lines };
    const btn = $("#save", el); btn.disabled = true;
    const { data, error } = po
      ? await sb.rpc("receive_po", { p: { ...head, po_id: po.id } })
      : await sb.rpc("receive_delivery", { p: { ...head, warehouse_id: w.id, po_no: f.po_no.value, rs_no: f.rs_no.value } });
    btn.disabled = false;
    if (error) return fail(errText(error));
    toast("Receiving report saved. Accepted items were added to stock, and the Supervisor and IM Head were notified.");
    location.hash = "#/receiving/" + data;
  });
}

// ---------------------------------------------------------------- RR detail and print
async function detail(el, id) {
  const [{ data: d, error }, { data: lines }] = await Promise.all([
    sb.from("documents").select("*,purchase_orders(id,po_no,kind),requisitions(id,rs_no),warehouses!documents_warehouse_id_fkey(code,name),profiles!documents_posted_by_fkey(full_name)").eq("id", id).maybeSingle(),
    sb.from("document_lines").select("qty,qty_delivered,receive_status,unit_cost,amount,remarks,items(code,description,uom)").eq("doc_id", id).order("sort"),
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
    <div class="page-head"><div><p><a href="#/receiving">← Receiving</a></p><h1>Receiving Report ${esc(d.doc_no)}</h1></div>
      <div class="actions" style="margin:0"><button class="btn btn-primary" id="print">Print RR</button></div></div>
    <section class="panel">
      <div class="detail">
        ${f("Date received", fmtDate(d.doc_date))}
        ${f("Requisition slip no.", d.requisitions ? `<a href="#/rs/${d.requisitions.id}">${esc(d.requisitions.rs_no)}</a>` : "")}
        ${f("Purchase order no.", d.purchase_orders ? `<a href="#/po/${d.purchase_orders.id}">${esc(d.purchase_orders.po_no)}</a>` : "")}
        ${f("DR / SI no.", esc(d.dr_no || d.si_no))}${f("Supplier", esc(d.supplier))}${f("Name of requestor", esc(d.requestor))}
        ${f("Approver", esc(d.approver))}${f("Received by", esc(d.received_by))}${f("Inspected by", esc(d.inspected_by))}
        ${f("Plate #", esc(d.plate_no))}${f("Posted", `${esc(d.profiles?.full_name || "")} · ${when(d.posted_at)}`)}
        ${d.remarks ? f("Remarks", esc(d.remarks)) : ""}
      </div>
      <div class="table-wrap">${table}</div>
    </section>`;
  $("#print").onclick = () => printForm("Receiving Report " + d.doc_no, `
    <div class="meta">
      <div><b>RR no.:</b> ${esc(d.doc_no)}</div><div><b>Date received:</b> ${fmtDate(d.doc_date)}</div><div><b>Warehouse:</b> ${esc(d.warehouses.code)}</div>
      <div><b>RS no.:</b> ${esc(d.requisitions?.rs_no || "")}</div><div><b>PO no.:</b> ${esc(d.purchase_orders?.po_no || "")}</div><div><b>DR / SI no.:</b> ${esc(d.dr_no || d.si_no || "")}</div>
      <div><b>Supplier:</b> ${esc(d.supplier || "")}</div><div><b>Requestor:</b> ${esc(d.requestor || "")}</div><div><b>Plate #:</b> ${esc(d.plate_no || "")}</div>
    </div>${table}
    ${d.remarks ? `<p><b>Remarks:</b> ${esc(d.remarks)}</p>` : ""}
    <div class="sign"><div>Received by<br>${esc(d.received_by || "")}</div><div>Inspected by<br>${esc(d.inspected_by || "")}</div><div>Approved by<br>${esc(d.approver || "")}</div></div>`);
}
