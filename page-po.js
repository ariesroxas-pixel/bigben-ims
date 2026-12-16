// Purchase Orders (Stock PO and Special PO) and receiving deliveries against them.
import { sb, state, esc, $, $$, qty, money, toast, errText, confirmBox, canEdit, today, fmtDate, statusPill,
  projectName, projectOptions, exportXlsx, searchTerm, whCatNames } from "./lib.js";
import { linesEditor } from "./lines.js";

let view = { q: "", status: "open", kind: "" };
const KIND = { stock: "Stock PO", special: "Special PO" };
const BU = ["BUILDERS", "CONSTRUCTION"];
const CATS = ["Construction", "Maintenance", "Office Supplies"];

export async function render(el, [id, sub] = []) {
  if (id === "new") return newFromRs(el, sub);
  if (id && sub === "edit") return form(el, id);
  if (id) return detail(el, id);
  const w = state.warehouse;
  el.innerHTML = `
    <div class="page-head"><div><h1>Purchase Orders (PO)</h1>
      <p>POs received at <b>${esc(w.code)}</b>. <b>Stock PO</b> goes into stock. <b>Special PO</b> is for a project and is delivered with an MDR or TS.</p></div>
      <div class="actions" style="margin:0">${canEdit() ? `<a class="btn btn-primary" href="#/po/new">Encode PO</a>` : ""}</div></div>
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
  $("#exp").onclick = async () => {
    const data = await query();
    exportXlsx(`po-${w.code}.xlsx`, "PO", data.map((p) => ({ "PO no.": p.po_no, Type: KIND[p.kind], Date: p.po_date, Supplier: p.supplier,
      Project: projectName(p.project_id), Lines: p.lines, Amount: Number(p.amount), Status: p.status })));
  };
  await load();
}

async function query() {
  let q = sb.from("po_summary").select("*").eq("warehouse_id", state.warehouse.id).is("archived_at", null).order("po_date", { ascending: false }).order("created_at", { ascending: false }).limit(500);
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
    sb.from("po_lines").select("id,qty,unit_cost,qty_received,rs_line_id,item_id,remarks,items(id,code,description,uom)").eq("po_id", id).order("sort"),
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
        ${mine && open ? `<a class="btn" href="#/po/${p.id}/edit">Edit</a><a class="btn btn-primary" href="#/receiving/new/${p.id}">Receive delivery</a>` : ""}
      </div></div>
    <section class="panel">
      <div class="detail">
        <div><small>Type</small><b>${KIND[p.kind]}</b></div>
        <div><small>PO date</small><b>${fmtDate(p.po_date)}</b></div>
        <div><small>Supplier</small><b>${esc(p.supplier || "—")}</b></div>
        <div><small>RS</small><b>${p.rs_id ? `<a href="#/rs/${p.rs_id}">${esc(rsNo)}</a>` : "—"}</b></div>
        <div><small>Project</small><b>${esc(projectName(p.project_id) || "—")}</b></div>
        <div><small>Business unit</small><b>${esc(p.business_unit || "—")}</b></div>
        <div><small>Category</small><b>${esc(p.category || "—")}</b></div>
        <div><small>Terms</small><b>${esc(p.terms || "—")}</b></div>
        ${p.remarks ? `<div><small>Remarks</small><b>${esc(p.remarks)}</b></div>` : ""}
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Code</th><th>Description</th><th>U/M</th><th class="n">Ordered</th><th class="n">Received</th><th class="n">Balance</th><th class="n">Unit cost</th><th class="n">Amount</th><th>Remarks</th></tr></thead>
        <tbody>${lines.map((l) => `<tr><td class="code">${esc(l.items.code)}</td><td>${esc(l.items.description)}</td><td>${esc(l.items.uom)}</td>
          <td class="n">${qty(l.qty)}</td><td class="n">${qty(l.qty_received)}</td><td class="n"><b>${qty(l.qty - l.qty_received)}</b></td>
          <td class="n">${money(l.unit_cost)}</td><td class="n">${money(l.qty * l.unit_cost)}</td><td>${esc(l.remarks || "")}</td></tr>`).join("")}</tbody>
        <tfoot><tr><td colspan="7" class="n"><b>Total</b></td><td class="n"><b>${money(p.amount)}</b></td><td></td></tr></tfoot></table></div>
    </section>
    <section class="panel"><h2 style="font-size:17px;margin:0 0 10px">Deliveries received</h2>
      ${rrs.length ? `<div class="table-wrap"><table><thead><tr><th>RR no.</th><th>Date</th><th>DR no.</th><th>SI no.</th><th>Received by</th></tr></thead>
        <tbody>${rrs.map((r) => `<tr class="clickable" data-rr="${r.id}"><td class="code">${esc(r.doc_no)}</td><td>${fmtDate(r.doc_date)}</td>
          <td>${esc(r.dr_no || "")}</td><td>${esc(r.si_no || "")}</td><td>${esc(r.received_by || "")}</td></tr>`).join("")}</tbody></table></div>`
        : `<p class="empty">No deliveries yet.</p>`}
    </section>`;
  $$("[data-rr]", el).forEach((tr) => (tr.onclick = () => (location.hash = "#/receiving/" + tr.dataset.rr)));
  $("#cancel")?.addEventListener("click", async () => {
    if (!(await confirmBox("Cancel this PO?", `PO ${p.po_no} will be marked cancelled. This can't be undone.`, "Cancel PO"))) return;
    const { error: e2 } = await sb.rpc("cancel_po", { p_id: p.id });
    if (e2) return toast(errText(e2), "bad");
    toast("PO cancelled."); render(el, [id]);
  });
}

// "Make PO from this RS": open the form with the RS balance filled in
async function newFromRs(el, rsId) {
  let rsNo = "";
  if (rsId) rsNo = (await sb.from("requisitions").select("rs_no").eq("id", rsId).maybeSingle()).data?.rs_no || "";
  return form(el, null, rsNo);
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

// Full-page "Encode purchase order" form (same fields as the current CW app)
async function form(el, id, rsNo = "") {
  if (!canEdit()) { el.innerHTML = `<p class="note note-bad">You can't encode POs.</p>`; return; }
  let p = null, lines = [];
  if (id) {
    const [a, b] = await Promise.all([
      sb.from("purchase_orders").select("*,requisitions(rs_no)").eq("id", id).maybeSingle(),
      sb.from("po_lines").select("id,qty,unit_cost,qty_received,rs_line_id,remarks,items(id,code,description,uom,unit_cost)").eq("po_id", id).order("sort"),
    ]);
    p = a.data; lines = b.data || [];
    if (!p) { el.innerHTML = `<p class="note note-bad">PO not found.</p>`; return; }
    rsNo = p.requisitions?.rs_no || "";
  }
  const opt = (list, v) => `<option value="">Select…</option>` + list.map((x) => `<option ${x === v ? "selected" : ""}>${esc(x)}</option>`).join("");
  const back = id ? "#/po/" + id : "#/po";
  el.innerHTML = `
    <div class="page-head"><div><p><a href="${back}">← ${id ? "Back to PO" : "All POs"}</a></p>
      <h1>${id ? "Edit PO " + esc(p.po_no) : "Encode purchase order"}</h1>
      <p>Encode the PO once with the quantities ordered. Each delivery is then received against it (Receiving → Receive delivery), and the PO shows what is still to come.</p></div></div>
    <section class="panel">
      <form id="f" autocomplete="off">
        <div class="grid4">
          <label>PO# *<input name="po_no" required value="${esc(p?.po_no)}"></label>
          <label>PO date *<input name="po_date" type="date" required value="${esc(p?.po_date || today())}"></label>
          <label class="span2">Supplier *<input name="supplier" required value="${esc(p?.supplier)}"></label>
          <label>Type<select name="kind"><option value="stock">Stock PO (goes into stock)</option><option value="special">Special PO (for a project)</option></select></label>
          <label>RS#<input name="rs_no" value="${esc(rsNo)}" placeholder="Optional: fills in the items"></label>
          <label class="span2">Project <span id="projReq"></span><select name="project_id">${projectOptions(p?.project_id)}</select></label>
          <label>Business unit<select name="business_unit">${opt(BU, p?.business_unit)}</select></label>
          <label>Category (intended for)<select name="category">${opt(whCatNames().length ? whCatNames() : CATS, p?.category)}</select></label>
          <label>Terms<input name="terms" value="${esc(p?.terms)}" placeholder="e.g. 30 days"></label>
          <label>Remarks<input name="remarks" value="${esc(p?.remarks)}"></label>
        </div>
        <p class="note hidden" id="rsnote"></p>
        <div id="lines" style="margin-top:12px"></div>
        <p class="note note-bad hidden" id="err"></p>
        <div class="actions"><a class="btn" href="${back}">Cancel</a>
          ${id ? "" : `<button type="button" class="btn" id="clear">Clear form</button>`}
          <button class="btn btn-primary">Save purchase order</button></div>
      </form>
    </section>`;
  const f = $("#f", el), note = $("#rsnote", el);
  f.kind.value = p?.kind || "stock";
  const kindHint = () => ($("#projReq", el).textContent = f.kind.value === "special" ? "*" : "");
  f.kind.addEventListener("change", kindHint); kindHint();
  $("#clear", el)?.addEventListener("click", () => form(el, null));
  let rsId = p?.rs_id || null, ed;
  const mount = (ls) => {
    $("#lines", el).innerHTML = "";
    ed = linesEditor({ cost: true, remarks: true, delivered: true, qtyLabel: "Qty ordered *", amountLabel: "Total", totalLabel: "PO total", lines: ls });
    $("#lines", el).appendChild(ed.el);
  };
  mount(lines.map((l) => ({ item: l.items, qty: l.qty, unit_cost: l.unit_cost, remarks: l.remarks, delivered: l.qty_received,
    lockItem: l.qty_received > 0, extra: { id: l.id, rs_line_id: l.rs_line_id } })));

  async function fillFromRs() {
    note.className = "note hidden";
    const v = f.rs_no.value.trim();
    if (!v) { rsId = null; return; }
    const res = await rsLines(v);
    if (!el.isConnected) return;
    if (res.error) { rsId = null; note.textContent = res.error; note.className = "note note-bad"; return; }
    rsId = res.rs.id;
    f.rs_no.value = res.rs.rs_no;
    if (res.rs.project_id) f.project_id.value = res.rs.project_id;
    if (p) { note.textContent = `Linked to RS ${res.rs.rs_no}.`; note.className = "note note-ok"; return; }
    const open = res.lines.filter((l) => l.left > 0);
    mount(open.map((l) => ({ item: l.items, qty: l.left, unit_cost: l.items.unit_cost || "", extra: { rs_line_id: l.id } })));
    note.textContent = open.length ? `Filled in ${open.length} item(s) from RS ${res.rs.rs_no} (balance not yet served or ordered). Adjust the quantities and costs as needed.`
      : `Everything on RS ${res.rs.rs_no} is already served or ordered.`;
    note.className = "note note-ok";
  }
  f.rs_no.addEventListener("change", fillFromRs);
  if (rsNo && !p) fillFromRs(); else if (!id) f.po_no.focus();

  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#err", el);
    err.classList.add("hidden");
    const fail = (m) => { err.textContent = m; err.classList.remove("hidden"); };
    let ls;
    try { ls = await ed.get(); } catch (x) { return fail(x.message); }
    if (f.rs_no.value.trim() && !rsId) return fail("Fix the RS number first, or clear it.");
    if (f.kind.value === "special" && !f.project_id.value) return fail("A Special PO needs the project it is for.");
    if (f.kind.value === "special" && !f.business_unit.value) return fail("A Special PO needs the business unit.");
    if (f.kind.value === "special" && !f.category.value) return fail("A Special PO needs the category it is intended for.");
    const btn = f.querySelector(".btn-primary"); btn.disabled = true;
    const { data, error } = await sb.rpc("save_po", { p: {
      id: p?.id || null, warehouse_id: state.warehouse.id, po_no: f.po_no.value, kind: f.kind.value, supplier: f.supplier.value,
      po_date: f.po_date.value, rs_id: rsId, project_id: f.project_id.value, business_unit: f.business_unit.value, category: f.category.value,
      terms: f.terms.value, remarks: f.remarks.value, lines: ls } });
    btn.disabled = false;
    if (error) return fail(/purchase_orders_warehouse_id_po_no_key/.test(error.message) ? "This PO number is already encoded." : errText(error));
    toast("Purchase order saved.");
    location.hash = "#/po/" + data;
  });
}
