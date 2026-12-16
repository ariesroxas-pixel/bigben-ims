// Receiving register: every PO delivery (RR) posted in this warehouse, with a printable Receiving Report.
import { sb, state, esc, $, $$, qty, money, errText, fmtDate, exportXlsx, searchTerm, printForm, when } from "./lib.js";

let view = { q: "" };

export async function render(el, [id] = []) {
  if (id) return detail(el, id);
  const w = state.warehouse;
  el.innerHTML = `
    <div class="page-head"><div><h1>Receiving</h1>
      <p>Deliveries received in <b>${esc(w.code)}</b>. To receive a delivery, open its PO and press <b>Receive delivery</b>.</p></div>
      <div class="actions" style="margin:0"><a class="btn btn-primary" href="#/po">Go to POs</a></div></div>
    <section class="panel">
      <div class="toolbar">
        <label class="grow">Find<input id="q" type="search" placeholder="RR, DR, SI number or supplier" value="${esc(view.q)}"></label>
        <button class="btn" id="exp">Export to Excel</button>
      </div>
      <div id="list"><p class="muted">Loading…</p></div>
    </section>`;
  let t;
  $("#q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { view.q = e.target.value; load(); }, 300); });
  $("#exp").onclick = async () => {
    const { data } = await sb.from("document_lines").select("qty,unit_cost,amount,items(code,description,uom),documents!inner(doc_no,doc_date,dr_no,si_no,supplier,warehouse_id,doc_type,purchase_orders(po_no))")
      .eq("documents.warehouse_id", w.id).eq("documents.doc_type", "RR").limit(10000);
    exportXlsx(`receiving-${w.code}.xlsx`, "Receiving", (data || []).map((l) => ({ "RR no.": l.documents.doc_no, Date: l.documents.doc_date,
      "PO no.": l.documents.purchase_orders?.po_no, DR: l.documents.dr_no, SI: l.documents.si_no, Supplier: l.documents.supplier,
      Code: l.items.code, Description: l.items.description, "U/M": l.items.uom, Qty: Number(l.qty), "Unit cost": Number(l.unit_cost), Amount: Number(l.amount) })));
  };
  await load();
}

async function load() {
  let q = sb.from("documents").select("id,doc_no,doc_date,dr_no,si_no,supplier,received_by,purchase_orders(po_no,kind)")
    .eq("warehouse_id", state.warehouse.id).eq("doc_type", "RR").order("doc_date", { ascending: false }).order("created_at", { ascending: false }).limit(300);
  const s = searchTerm(view.q);
  if (s) q = q.or(`doc_no.ilike.%${s}%,dr_no.ilike.%${s}%,si_no.ilike.%${s}%,supplier.ilike.%${s}%`);
  const { data, error } = await q;
  const box = $("#list");
  if (!box) return;
  if (error) { box.innerHTML = `<p class="note note-bad">${esc(errText(error))}</p>`; return; }
  if (!data.length) { box.innerHTML = `<p class="empty">No deliveries received yet.</p>`; return; }
  box.innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>RR no.</th><th>Date</th><th>PO no.</th><th>Supplier</th><th>DR no.</th><th>SI no.</th><th>Received by</th></tr></thead>
    <tbody>${data.map((r) => `<tr class="clickable" data-id="${r.id}"><td class="code">${esc(r.doc_no)}</td><td>${fmtDate(r.doc_date)}</td>
      <td>${esc(r.purchase_orders?.po_no || "")}</td><td>${esc(r.supplier || "")}</td><td>${esc(r.dr_no || "")}</td><td>${esc(r.si_no || "")}</td>
      <td>${esc(r.received_by || "")}</td></tr>`).join("")}</tbody></table></div>`;
  $$("tr[data-id]", box).forEach((tr) => (tr.onclick = () => (location.hash = "#/receiving/" + tr.dataset.id)));
}

async function detail(el, id) {
  const [{ data: d, error }, { data: lines }] = await Promise.all([
    sb.from("documents").select("*,purchase_orders(id,po_no,kind),warehouses!documents_warehouse_id_fkey(code,name),profiles!documents_posted_by_fkey(full_name)").eq("id", id).maybeSingle(),
    sb.from("document_lines").select("qty,unit_cost,amount,items(code,description,uom)").eq("doc_id", id).order("sort"),
  ]);
  if (error || !d) { el.innerHTML = `<p class="note note-bad">${esc(error ? errText(error) : "Not found.")}</p>`; return; }
  const total = lines.reduce((a, l) => a + Number(l.amount), 0);
  const table = `<table><thead><tr><th>#</th><th>Code</th><th>Description</th><th>U/M</th><th class="n">Qty</th><th class="n">Unit cost</th><th class="n">Amount</th></tr></thead>
    <tbody>${lines.map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.items.code)}</td><td>${esc(l.items.description)}</td><td>${esc(l.items.uom)}</td>
      <td class="n">${qty(l.qty)}</td><td class="n">${money(l.unit_cost)}</td><td class="n">${money(l.amount)}</td></tr>`).join("")}</tbody>
    <tfoot><tr><td colspan="6" class="n"><b>Total</b></td><td class="n"><b>${money(total)}</b></td></tr></tfoot></table>`;
  el.innerHTML = `
    <div class="page-head"><div><p><a href="#/receiving">← Receiving</a></p><h1>Receiving Report ${esc(d.doc_no)}</h1></div>
      <div class="actions" style="margin:0"><button class="btn btn-primary" id="print">Print RR</button></div></div>
    <section class="panel">
      <div class="detail">
        <div><small>Date received</small><b>${fmtDate(d.doc_date)}</b></div>
        <div><small>PO</small><b>${d.purchase_orders ? `<a href="#/po/${d.purchase_orders.id}">${esc(d.purchase_orders.po_no)}</a>` : "—"}</b></div>
        <div><small>Supplier</small><b>${esc(d.supplier || "—")}</b></div>
        <div><small>DR no.</small><b>${esc(d.dr_no || "—")}</b></div>
        <div><small>SI no.</small><b>${esc(d.si_no || "—")}</b></div>
        <div><small>Received by</small><b>${esc(d.received_by || "—")}</b></div>
        <div><small>Delivered by</small><b>${esc(d.delivered_by || "—")}</b></div>
        <div><small>Posted</small><b>${esc(d.profiles?.full_name || "")} · ${when(d.posted_at)}</b></div>
        ${d.remarks ? `<div><small>Remarks</small><b>${esc(d.remarks)}</b></div>` : ""}
      </div>
      <div class="table-wrap">${table}</div>
    </section>`;
  $("#print").onclick = () => printForm("Receiving Report " + d.doc_no, `
    <div class="meta">
      <div><b>RR no.:</b> ${esc(d.doc_no)}</div><div><b>Date:</b> ${fmtDate(d.doc_date)}</div><div><b>Warehouse:</b> ${esc(d.warehouses.code)}</div>
      <div><b>PO no.:</b> ${esc(d.purchase_orders?.po_no || "")}</div><div><b>DR no.:</b> ${esc(d.dr_no || "")}</div><div><b>SI no.:</b> ${esc(d.si_no || "")}</div>
      <div><b>Supplier:</b> ${esc(d.supplier || "")}</div><div><b>Delivered by:</b> ${esc(d.delivered_by || "")}</div><div></div>
    </div>${table}
    ${d.remarks ? `<p><b>Remarks:</b> ${esc(d.remarks)}</p>` : ""}
    <div class="sign"><div>Received / inspected by<br>${esc(d.received_by || "")}</div><div>Checked by</div><div>Verified by</div></div>`);
}
