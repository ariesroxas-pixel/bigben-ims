// Purchase Orders (Stock PO and Special PO) and receiving deliveries against them.
import { sb, state, esc, $, $$, qty, money, toast, errText, dialog, confirmBox, canEdit, today, fmtDate, statusPill,
  projectName, projectOptions, exportXlsx, searchTerm } from "./lib.js";
import { linesEditor } from "./lines.js";

let view = { q: "", status: "open", kind: "" };
const KIND = { stock: "Stock PO", special: "Special PO" };

export async function render(el, [id, rsId] = []) {
  if (id === "new") return newFromRs(el, rsId);
  if (id) return detail(el, id);
  const w = state.warehouse;
  el.innerHTML = `
    <div class="page-head"><div><h1>Purchase Orders (PO)</h1>
      <p>POs received at <b>${esc(w.code)}</b>. <b>Stock PO</b> goes into stock. <b>Special PO</b> is for a project and is delivered with an MDR or TS.</p></div>
      <div class="actions" style="margin:0">${canEdit() ? `<button class="btn btn-primary" id="add">New PO</button>` : ""}</div></div>
    <section class="panel">
      <div class="toolbar">
        <label class="grow">Find<input id="q" type="search" placeholder="PO number or supplier" value="${esc(view.q)}"></label>
        <label>Type<select id="kind"><option value="">Stock and Special</option><option value="stock">Stock PO</option><option value="special">Special PO</option></select></label>
        <label>Status<select id="st">
          <option value="open">Pending and partially served</option><option value="pending">Pending</option>
          <option value="partial">Partially served</option><option value="served">Served</option>
          <option value="cancelled">Cancelled</option><option value="">All</option></select></label>
        <button class="btn" id="exp">Export to Excel</button>
      </div>
      <div id="list"><p class="muted">Loading…</p></div>
    </section>`;
  $("#st").value = view.status; $("#kind").value = view.kind;
  let t;
  $("#q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { view.q = e.target.value; load(); }, 300); });
  $("#st").addEventListener("change", (e) => { view.status = e.target.value; load(); });
  $("#kind").addEventListener("change", (e) => { view.kind = e.target.value; load(); });
  $("#add")?.addEventListener("click", () => editPo(null));
  $("#exp").onclick = async () => {
    const data = await query();
    exportXlsx(`po-${w.code}.xlsx`, "PO", data.map((p) => ({ "PO no.": p.po_no, Type: KIND[p.kind], Date: p.po_date, Supplier: p.supplier,
      Project: projectName(p.project_id), Lines: p.lines, Amount: Number(p.amount), Status: p.status })));
  };
  await load();
}

async function query() {
  let q = sb.from("po_summary").select("*").eq("warehouse_id", state.warehouse.id).order("po_date", { ascending: false }).order("created_at", { ascending: false }).limit(500);
  if (view.status === "open") q = q.in("status", ["pending", "partial"]);
  else if (view.status) q = q.eq("status", view.status);
  if (view.kind) q = q.eq("kind", view.kind);
  const s = searchTerm(view.q);
  if (s) q = q.or(`po_no.ilike.%${s}%,supplier.ilike.%${s}%`);
  const { data, error } = await q;
  if (error) throw error;
  return data;
}

async function load() {
  const box = $("#list");
  let data;
  try { data = await query(); } catch (e) { box.innerHTML = `<p class="note note-bad">${esc(errText(e))}</p>`; return; }
  if (!$("#list")) return;
  if (!data.length) { box.innerHTML = `<p class="empty">No PO here yet.</p>`; return; }
  box.innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>PO no.</th><th>Type</th><th>Date</th><th>Supplier</th><th>Project</th><th class="n">Items</th><th class="n">Amount</th><th>Status</th></tr></thead>
    <tbody>${data.map((p) => `<tr class="clickable" data-id="${p.id}">
      <td class="code">${esc(p.po_no)}</td><td>${KIND[p.kind]}</td><td>${fmtDate(p.po_date)}</td><td>${esc(p.supplier || "")}</td>
      <td>${esc(projectName(p.project_id))}</td><td class="n">${p.lines}</td><td class="n">${money(p.amount)}</td><td>${statusPill(p.status)}</td></tr>`).join("")}</tbody></table></div>`;
  $$("tr[data-id]", box).forEach((tr) => (tr.onclick = () => (location.hash = "#/po/" + tr.dataset.id)));
}

async function detail(el, id) {
  const [{ data: p, error }, { data: lines }, { data: rrs }] = await Promise.all([
    sb.from("po_summary").select("*").eq("id", id).maybeSingle(),
    sb.from("po_lines").select("id,qty,unit_cost,qty_received,rs_line_id,item_id,items(id,code,description,uom)").eq("po_id", id).order("sort"),
    sb.from("documents").select("id,doc_no,doc_date,dr_no,si_no,received_by").eq("po_id", id).eq("doc_type", "RR").order("created_at"),
  ]);
  if (error || !p) { el.innerHTML = `<p class="note note-bad">${esc(error ? errText(error) : "PO not found.")}</p>`; return; }
  let rsNo = "";
  if (p.rs_id) rsNo = (await sb.from("requisitions").select("rs_no").eq("id", p.rs_id).maybeSingle()).data?.rs_no || "";
  const mine = canEdit() && p.warehouse_id === state.warehouse.id;
  const open = p.status === "pending" || p.status === "partial";
  el.innerHTML = `
    <div class="page-head"><div><p><a href="#/po">← All POs</a></p><h1>PO ${esc(p.po_no)} ${statusPill(p.status)}</h1></div>
      <div class="actions" style="margin:0">
        ${mine && p.status === "pending" ? `<button class="btn" id="cancel">Cancel PO</button>` : ""}
        ${mine && open ? `<button class="btn" id="edit">Edit</button><button class="btn btn-primary" id="recv">Receive delivery</button>` : ""}
      </div></div>
    <section class="panel">
      <div class="detail">
        <div><small>Type</small><b>${KIND[p.kind]}</b></div>
        <div><small>PO date</small><b>${fmtDate(p.po_date)}</b></div>
        <div><small>Supplier</small><b>${esc(p.supplier || "—")}</b></div>
        <div><small>RS</small><b>${p.rs_id ? `<a href="#/rs/${p.rs_id}">${esc(rsNo)}</a>` : "—"}</b></div>
        <div><small>Project</small><b>${esc(projectName(p.project_id) || "—")}</b></div>
        ${p.remarks ? `<div><small>Remarks</small><b>${esc(p.remarks)}</b></div>` : ""}
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Code</th><th>Description</th><th>U/M</th><th class="n">Ordered</th><th class="n">Received</th><th class="n">Balance</th><th class="n">Unit cost</th><th class="n">Amount</th></tr></thead>
        <tbody>${lines.map((l) => `<tr><td class="code">${esc(l.items.code)}</td><td>${esc(l.items.description)}</td><td>${esc(l.items.uom)}</td>
          <td class="n">${qty(l.qty)}</td><td class="n">${qty(l.qty_received)}</td><td class="n"><b>${qty(l.qty - l.qty_received)}</b></td>
          <td class="n">${money(l.unit_cost)}</td><td class="n">${money(l.qty * l.unit_cost)}</td></tr>`).join("")}</tbody>
        <tfoot><tr><td colspan="7" class="n"><b>Total</b></td><td class="n"><b>${money(p.amount)}</b></td></tr></tfoot></table></div>
    </section>
    <section class="panel"><h2 style="font-size:17px;margin:0 0 10px">Deliveries received</h2>
      ${rrs.length ? `<div class="table-wrap"><table><thead><tr><th>RR no.</th><th>Date</th><th>DR no.</th><th>SI no.</th><th>Received by</th></tr></thead>
        <tbody>${rrs.map((r) => `<tr class="clickable" data-rr="${r.id}"><td class="code">${esc(r.doc_no)}</td><td>${fmtDate(r.doc_date)}</td>
          <td>${esc(r.dr_no || "")}</td><td>${esc(r.si_no || "")}</td><td>${esc(r.received_by || "")}</td></tr>`).join("")}</tbody></table></div>`
        : `<p class="empty">No deliveries yet.</p>`}
    </section>`;
  $$("[data-rr]", el).forEach((tr) => (tr.onclick = () => (location.hash = "#/receiving/" + tr.dataset.rr)));
  $("#edit")?.addEventListener("click", () => editPo(p, lines, rsNo));
  $("#recv")?.addEventListener("click", () => receive(p, lines));
  $("#cancel")?.addEventListener("click", async () => {
    if (!(await confirmBox("Cancel this PO?", `PO ${p.po_no} will be marked cancelled. This can't be undone.`, "Cancel PO"))) return;
    const { error: e2 } = await sb.rpc("cancel_po", { p_id: p.id });
    if (e2) return toast(errText(e2), "bad");
    toast("PO cancelled."); render(el, [id]);
  });
}

// "Make PO from this RS": open the editor with the RS balance filled in
async function newFromRs(el, rsId) {
  await render(el);
  if (!rsId) return editPo(null);
  const { data: r } = await sb.from("requisitions").select("id,rs_no").eq("id", rsId).maybeSingle();
  editPo(null, [], r?.rs_no || "");
}

async function rsLines(rsNo) {
  const { data: r } = await sb.from("requisitions").select("id,rs_no,project_id,is_cancelled").eq("warehouse_id", state.warehouse.id).ilike("rs_no", rsNo.trim()).maybeSingle();
  if (!r) return { error: `RS ${rsNo} is not encoded in ${state.warehouse.code}.` };
  if (r.is_cancelled) return { error: `RS ${r.rs_no} is cancelled.` };
  const { data: ls } = await sb.from("rs_lines").select("id,qty,qty_served,items(id,code,description,uom,unit_cost)").eq("rs_id", r.id).order("sort");
  const { data: pls } = await sb.from("po_lines").select("rs_line_id,qty,purchase_orders!inner(is_cancelled)").in("rs_line_id", ls.map((l) => l.id)).eq("purchase_orders.is_cancelled", false);
  const onPo = {};
  (pls || []).forEach((x) => (onPo[x.rs_line_id] = (onPo[x.rs_line_id] || 0) + Number(x.qty)));
  return { rs: r, lines: ls.map((l) => ({ ...l, left: Math.max(0, l.qty - l.qty_served - (onPo[l.id] || 0)) })) };
}

function editPo(p, lines = [], rsNo = "") {
  const d = dialog(`<h2>${p ? "Edit PO " + esc(p.po_no) : "New Purchase Order"}</h2>
    <form id="f" class="grid">
      <label>PO number<input name="po_no" required value="${esc(p?.po_no)}"></label>
      <label>PO date<input name="po_date" type="date" required value="${esc(p?.po_date || today())}"></label>
      <label>Type<select name="kind"><option value="stock">Stock PO (goes into stock)</option><option value="special">Special PO (for a project)</option></select></label>
      <label>Supplier<input name="supplier" value="${esc(p?.supplier)}"></label>
      <label>RS number (fills in the items)<input name="rs_no" value="${esc(rsNo)}" placeholder="Optional"></label>
      <label>Project<select name="project_id">${projectOptions(p?.project_id)}</select></label>
      <p class="note hidden span2" id="rsnote"></p>
      <div class="span2" id="lines"></div>
      <label class="span2">Remarks<input name="remarks" value="${esc(p?.remarks)}"></label>
      <p class="note note-bad hidden span2" id="err"></p>
      <div class="actions span2"><button type="button" class="btn" data-close>Close</button><button class="btn btn-primary">${p ? "Save" : "Save PO"}</button></div>
    </form>`, { wide: true });
  const f = $("#f", d);
  f.kind.value = p?.kind || "stock";
  let rsId = p?.rs_id || null;
  let ed;
  const mount = (ls) => {
    $("#lines", d).innerHTML = "";
    ed = linesEditor({ cost: true, lines: ls });
    $("#lines", d).appendChild(ed.el);
  };
  mount(lines.map((l) => ({ item: l.items, qty: l.qty, unit_cost: l.unit_cost, lockItem: l.qty_received > 0, extra: { id: l.id, rs_line_id: l.rs_line_id } })));

  const note = $("#rsnote", d);
  async function fillFromRs() {
    note.className = "note hidden span2";
    const v = f.rs_no.value.trim();
    if (!v) { rsId = null; return; }
    const res = await rsLines(v);
    if (res.error) { rsId = null; note.textContent = res.error; note.className = "note note-bad span2"; return; }
    rsId = res.rs.id;
    if (res.rs.project_id) f.project_id.value = res.rs.project_id;
    if (p) { note.textContent = `Linked to RS ${res.rs.rs_no}.`; note.className = "note note-ok span2"; return; }
    const open = res.lines.filter((l) => l.left > 0);
    mount(open.map((l) => ({ item: l.items, qty: l.left, unit_cost: l.items.unit_cost || "", extra: { rs_line_id: l.id } })));
    note.textContent = open.length ? `Filled in ${open.length} item(s) from RS ${res.rs.rs_no} (balance not yet served or ordered). Adjust the quantities and costs as needed.`
      : `Everything on RS ${res.rs.rs_no} is already served or ordered.`;
    note.className = "note note-ok span2";
  }
  f.rs_no.addEventListener("change", fillFromRs);
  if (rsNo && !p) fillFromRs();

  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#err", d);
    let ls;
    try { ls = await ed.get(); } catch (x) { err.textContent = x.message; return err.classList.remove("hidden"); }
    if (f.rs_no.value.trim() && !rsId) { err.textContent = "Fix the RS number first, or clear it."; return err.classList.remove("hidden"); }
    const btn = f.querySelector(".btn-primary"); btn.disabled = true;
    const { data, error } = await sb.rpc("save_po", { p: {
      id: p?.id || null, warehouse_id: state.warehouse.id, po_no: f.po_no.value, kind: f.kind.value, supplier: f.supplier.value,
      po_date: f.po_date.value, rs_id: rsId, project_id: f.project_id.value, remarks: f.remarks.value, lines: ls } });
    btn.disabled = false;
    if (error) {
      err.textContent = /purchase_orders_warehouse_id_po_no_key/.test(error.message) ? "This PO number is already encoded." : errText(error);
      return err.classList.remove("hidden");
    }
    d.close(); toast("PO saved.");
    if (location.hash === "#/po/" + data) render($("#page"), [data]); else location.hash = "#/po/" + data;
  });
}

function receive(p, lines) {
  const open = lines.filter((l) => l.qty_received < l.qty);
  const d = dialog(`<h2>Receive delivery: PO ${esc(p.po_no)}</h2>
    <p class="muted" style="margin-top:-6px">Inspect the delivery, then enter what actually arrived. You can't receive more than the PO balance.</p>
    <form id="f" class="grid">
      <label>Date received<input name="doc_date" type="date" required value="${today()}"></label>
      <label>Received by<input name="received_by" value="${esc(state.profile.full_name)}"></label>
      <label>DR number<input name="dr_no"></label>
      <label>SI number<input name="si_no"></label>
      <label class="span2">Delivered by (driver / supplier)<input name="delivered_by"></label>
      <div class="span2 table-wrap"><table>
        <thead><tr><th>Code</th><th>Description</th><th class="n">Balance</th><th class="n" style="width:130px">Received now</th></tr></thead>
        <tbody>${open.map((l) => `<tr><td class="code">${esc(l.items.code)}</td><td>${esc(l.items.description)} (${esc(l.items.uom)})</td>
          <td class="n">${qty(l.qty - l.qty_received)}</td>
          <td><input class="n" type="number" min="0" step="any" max="${l.qty - l.qty_received}" data-line="${l.id}" value="${l.qty - l.qty_received}"></td></tr>`).join("")}</tbody></table></div>
      <label class="span2">Remarks<input name="remarks" placeholder="e.g. 2 pcs damaged, returned to supplier"></label>
      <p class="note note-bad hidden span2" id="err"></p>
      <div class="actions span2"><button type="button" class="btn" data-close>Close</button><button class="btn btn-primary">Post receiving</button></div>
    </form>`, { wide: true });
  const f = $("#f", d);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#err", d);
    if (!f.dr_no.value.trim() && !f.si_no.value.trim()) { err.textContent = "Every delivery needs a DR or SI number."; return err.classList.remove("hidden"); }
    const ls = $$("[data-line]", f).map((i) => ({ po_line_id: i.dataset.line, qty: Number(i.value || 0) })).filter((x) => x.qty > 0);
    if (!ls.length) { err.textContent = "Enter the quantity received for at least one item."; return err.classList.remove("hidden"); }
    const btn = f.querySelector(".btn-primary"); btn.disabled = true;
    const { data, error } = await sb.rpc("receive_po", { p: { po_id: p.id, doc_date: f.doc_date.value, dr_no: f.dr_no.value, si_no: f.si_no.value,
      received_by: f.received_by.value, delivered_by: f.delivered_by.value, remarks: f.remarks.value, lines: ls } });
    btn.disabled = false;
    if (error) { err.textContent = errText(error); return err.classList.remove("hidden"); }
    d.close(); toast("Delivery received and added to stock. The Supervisor and IM Head were notified.");
    location.hash = "#/receiving/" + data;
  });
}
