// Receiving: receive a delivery against a PO (same fields as the current Central Warehouse app),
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
      <form id="f">
        <div class="grid4">
          <label>Date received<input name="doc_date" type="date" required value="${today()}"></label>
          <label>Requisition slip no.<input name="rs_no" readonly placeholder="Filled in from the PO"></label>
          <label>Purchase order no. *<input name="po_no" required autocomplete="off" placeholder="Type the PO no."></label>
          <label>DR / SI / CI / invoice # *<input name="dr_no" required placeholder="e.g. DR#1234 or SI#5804"></label>
          <label class="span2">Supplier<input name="supplier"></label>
          <label>Name of requestor<input name="requestor"></label>
          <label>Approver<input name="approver"></label>
          <label>Received by<input name="received_by" value="${esc(state.profile.full_name)}"></label>
          <label>Inspected by<input name="inspected_by" placeholder="Name of inspector"></label>
          <label>Plate #<input name="plate_no" placeholder="If delivered by vehicle"></label>
          <label>Remarks<input name="remarks"></label>
        </div>
        <p class="note hidden" id="ponote"></p>
        <div class="table-wrap" style="margin-top:12px"><table>
          <thead><tr><th>Item description</th><th>U/M</th><th class="n">PO balance</th><th class="n" style="width:110px">Qty delivered</th>
            <th style="width:170px">Status when received</th><th class="n" style="width:110px">Qty accepted</th><th class="n" style="width:120px">Unit price</th>
            <th class="n">Total price</th><th>Remarks</th></tr></thead>
          <tbody id="rows"><tr><td colspan="9" class="empty">Type the PO no. to load its items.</td></tr></tbody>
          <tfoot><tr><td colspan="3" class="n"><b>Total</b></td><td class="n"><b id="tDel">0</b></td><td></td><td class="n"><b id="tAcc">0</b></td><td></td><td class="n"><b id="tAmt">₱0.00</b></td><td></td></tr></tfoot>
        </table></div>
        <p class="muted" style="font-size:13px">Item missing from the list? It must be on the PO first (edit the PO), or add it to the item master.</p>
        <p class="note note-bad hidden" id="err"></p>
        <div class="actions"><a class="btn" href="#/receiving">Cancel</a><button type="button" class="btn" id="clear">Clear form</button>
          <button class="btn btn-primary" id="save" disabled>Save receiving report</button></div>
      </form>
    </section>`;
  const f = $("#f", el);
  let po = null;
  $("#clear", el).onclick = () => form(el, null);

  const totals = () => {
    let d = 0, a = 0, m = 0;
    $$("#rows tr[data-line]", el).forEach((tr) => {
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

  async function loadPo(where) {
    const note = $("#ponote", el), tb = $("#rows", el);
    note.className = "note hidden"; po = null; $("#save", el).disabled = true;
    let q = sb.from("purchase_orders").select("*,requisitions(rs_no,requested_by)").eq("warehouse_id", w.id);
    q = where.id ? q.eq("id", where.id) : q.ilike("po_no", where.no.trim());
    const { data } = await q.maybeSingle();
    if (!data) {
      tb.innerHTML = `<tr><td colspan="9" class="empty">Type the PO no. to load its items.</td></tr>`;
      if (where.no) { note.textContent = `PO ${where.no} is not encoded in ${w.code}. Encode it first under Purchase Orders.`; note.className = "note note-bad"; }
      return totals();
    }
    if (data.is_cancelled) { note.textContent = `PO ${data.po_no} is cancelled.`; note.className = "note note-bad"; return; }
    const { data: lines } = await sb.from("po_lines").select("id,qty,qty_received,unit_cost,items(code,description,uom)").eq("po_id", data.id).order("sort");
    const open = (lines || []).filter((l) => Number(l.qty_received) < Number(l.qty));
    f.po_no.value = data.po_no;
    f.rs_no.value = data.requisitions?.rs_no || "";
    if (!f.supplier.value) f.supplier.value = data.supplier || "";
    if (!f.requestor.value) f.requestor.value = data.requisitions?.requested_by || "";
    if (!open.length) {
      tb.innerHTML = `<tr><td colspan="9" class="empty">Everything on PO ${esc(data.po_no)} has been received.</td></tr>`;
      return totals();
    }
    po = data;
    tb.innerHTML = open.map((l) => {
      const bal = Number(l.qty) - Number(l.qty_received);
      return `<tr data-line="${l.id}" data-bal="${bal}">
        <td><b class="code">${esc(l.items.code)}</b> ${esc(l.items.description)}</td><td>${esc(l.items.uom)}</td><td class="n">${qty(bal)}</td>
        <td><input class="dq n" type="number" min="0" step="any" placeholder="0"></td>
        <td><select class="st">${STATUSES.map((s) => `<option>${s}</option>`).join("")}</select></td>
        <td><input class="aq n" type="number" min="0" step="any" readonly></td>
        <td><input class="uc n" type="number" min="0" step="any" value="${Number(l.unit_cost)}"></td>
        <td class="n amt">0.00</td><td><input class="rm" placeholder="e.g. 2 pcs damaged"></td></tr>`;
    }).join("");
    $$("#rows input, #rows select", el).forEach((i) => i.addEventListener("input", totals));
    $$("#rows select", el).forEach((i) => i.addEventListener("change", totals));
    $("#save", el).disabled = false;
    totals();
    $("#rows .dq", el)?.focus();
  }
  f.po_no.addEventListener("change", () => loadPo({ no: f.po_no.value }));
  if (poId) loadPo({ id: poId });
  else f.po_no.focus();

  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#err", el);
    err.classList.add("hidden");
    const fail = (m) => { err.textContent = m; err.classList.remove("hidden"); };
    if (!po) return fail("Type a PO no. that has items left to receive.");
    if (!f.dr_no.value.trim()) return fail("Every delivery needs a DR, SI, CI or invoice number.");
    const lines = [];
    for (const tr of $$("#rows tr[data-line]", el)) {
      const dq = Number(tr.querySelector(".dq").value || 0);
      if (dq <= 0) continue;
      const st = tr.querySelector(".st").value, aq = Number(tr.querySelector(".aq").value || 0), bal = Number(tr.dataset.bal);
      const code = tr.querySelector(".code").textContent;
      if (st === "Partially Accepted" && (aq <= 0 || aq >= dq)) return fail(`${code}: for Partially Accepted, enter a qty accepted more than 0 and less than the qty delivered.`);
      if (aq > bal) return fail(`${code}: only ${qty(bal)} left to receive on this PO.`);
      lines.push({ po_line_id: tr.dataset.line, qty_delivered: dq, status: st, qty_accepted: aq,
        unit_cost: Number(tr.querySelector(".uc").value || 0), remarks: tr.querySelector(".rm").value });
    }
    if (!lines.length) return fail("Enter the qty delivered for at least one item.");
    const btn = $("#save", el); btn.disabled = true;
    const { data, error } = await sb.rpc("receive_po", { p: { po_id: po.id, doc_date: f.doc_date.value, dr_no: f.dr_no.value, supplier: f.supplier.value,
      requestor: f.requestor.value, approver: f.approver.value, received_by: f.received_by.value, inspected_by: f.inspected_by.value,
      plate_no: f.plate_no.value, remarks: f.remarks.value, lines } });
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
