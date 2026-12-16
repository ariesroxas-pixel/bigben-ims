// Return / Backload (D60): items coming back to the warehouse from a project, site or department.
// Prepared by the warehouse, approved by the IM Head or the warehouse's approver. On approval, Good items go back
// to stock at the cost they went out with; Damaged items go to Damaged items (page-damaged.js), not to stock.
import { sb, state, esc, $, $$, qty, money, toast, errText, dialog, confirmBox, isAdmin, role, canEdit, today, fmtDate, when,
  projectName, projectOptions, exportXlsx, searchTerm, printForm, statusPill } from "./lib.js";
import { linesEditor } from "./lines.js";
import { canVoid, voidDialog, voidNote, voidStamp, historyPanel } from "./edits.js";

let view = { q: "", status: "", from: "", to: "" };
const REF_TYPES = ["WS", "MDR", "TS"];

export const canApproveHere = (d) => isAdmin() || (role() === "approver" && state.warehouses.some((w) => w.id === d.warehouse_id));

// Ask for the reason and reject a return or disposal.
export function rejectDialog(d, onDone) {
  const dl = dialog(`<h2>Reject ${esc(d.doc_type)} ${esc(d.doc_no)}</h2><p>Nothing changes in stock. The warehouse can edit it and send it again.</p>
    <form id="rf"><label>Reason *<textarea name="reason" rows="3" required></textarea></label><p class="note note-bad hidden" id="rerr"></p>
    <div class="actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-danger">Reject</button></div></form>`);
  $("#rf", dl).addEventListener("submit", async (e) => {
    e.preventDefault();
    const { error } = await sb.rpc("decide_return", { p_id: d.id, p_approve: false, p_reason: e.target.reason.value.trim() });
    if (error) { $("#rerr", dl).textContent = errText(error); return $("#rerr", dl).classList.remove("hidden"); }
    dl.close(); toast(`${d.doc_type} ${d.doc_no} rejected.`); onDone();
  });
}

export async function render(el, [id, sub] = []) {
  if (id === "new") return form(el);
  if (id && sub === "edit") return form(el, id);
  if (id) return detail(el, id);
  const w = state.warehouse;
  el.innerHTML = `
    <div class="page-head"><div><h1>Return / Backload</h1>
      <p>Items returned to <b>${esc(w.code)}</b> from projects, sites and departments. Good items go back to stock once approved; damaged ones go to <a href="#/damaged">Damaged items</a>.</p></div>
      <div class="actions" style="margin:0">${canEdit() ? `<a class="btn btn-primary" href="#/returns/new">Record return</a>` : ""}</div></div>
    <section class="panel">
      <div class="toolbar">
        <label class="grow">Find<input id="q" type="search" placeholder="Return no., returned from, WS / MDR / TS no." value="${esc(view.q)}"></label>
        <label>Status<select id="st">${[["", "All"], ["for_approval", "For approval"], ["posted", "Approved"], ["rejected", "Rejected"], ["cancelled", "Cancelled"], ["voided", "Voided"]]
          .map(([v, l]) => `<option value="${v}" ${view.status === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
        <label>From<input id="from" type="date" value="${esc(view.from)}"></label>
        <label>To<input id="to" type="date" value="${esc(view.to)}"></label>
        <button class="btn" id="exp">Export to Excel</button>
      </div>
      <div id="list"><p class="muted">Loading…</p></div>
    </section>`;
  let t;
  $("#q", el).addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { view.q = e.target.value; load(); }, 300); });
  $("#st", el).onchange = (e) => { view.status = e.target.value; load(); };
  $("#from", el).onchange = (e) => { view.from = e.target.value; load(); };
  $("#to", el).onchange = (e) => { view.to = e.target.value; load(); };
  $("#exp", el).onclick = async () => {
    const data = await query();
    const rows = [];
    data.forEach((d) => (d.document_lines || []).forEach((l) => rows.push({ "Return no.": d.doc_no, Date: d.doc_date, Status: d.status, "Returned from": d.issued_to,
      Ref: d.ref_no ? `${d.ref_type} ${d.ref_no}` : "", Project: projectName(d.project_id), Code: l.items?.code, Description: l.items?.description, "U/M": l.items?.uom,
      Qty: Number(l.qty), Condition: l.condition, "Unit cost": Number(l.unit_cost), Amount: Number(l.amount), Remarks: l.remarks || "" })));
    exportXlsx(`returns-${w.code}.xlsx`, "Returns", rows);
  };
  await load();
}

async function query() {
  let q = sb.from("documents").select("id,doc_no,doc_date,status,issued_to,ref_type,ref_no,project_id,document_lines(qty,unit_cost,amount,condition,remarks,items(code,description,uom))")
    .eq("warehouse_id", state.warehouse.id).eq("doc_type", "RET").is("archived_at", null).order("doc_date", { ascending: false }).order("created_at", { ascending: false }).limit(500);
  if (view.status) q = q.eq("status", view.status);
  if (view.from) q = q.gte("doc_date", view.from);
  if (view.to) q = q.lte("doc_date", view.to);
  const s = searchTerm(view.q);
  if (s) q = q.or(`doc_no.ilike.%${s}%,issued_to.ilike.%${s}%,ref_no.ilike.%${s}%`);
  const { data, error } = await q;
  if (error) throw error;
  return data;
}

async function load() {
  const box = $("#list");
  let data;
  try { data = await query(); } catch (e) { if (box) box.innerHTML = `<p class="note note-bad">${esc(errText(e))}</p>`; return; }
  if (!$("#list")) return;
  if (!data.length) { box.innerHTML = `<p class="empty">No returns${view.status || view.q || view.from || view.to ? " for these filters" : " yet"}.</p>`; return; }
  const cnt = (d, c) => (d.document_lines || []).filter((l) => l.condition === c).reduce((a, l) => a + Number(l.qty), 0);
  box.innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>Return no.</th><th>Date</th><th>Returned from</th><th>Ref</th><th>Project</th><th class="n">Good</th><th class="n">Damaged</th><th class="n">Amount</th><th>Status</th></tr></thead>
    <tbody>${data.map((d) => `<tr class="clickable" data-id="${d.id}"><td class="code">${esc(d.doc_no)}</td><td>${fmtDate(d.doc_date)}</td><td>${esc(d.issued_to || "")}</td>
      <td>${d.ref_no ? `${esc(d.ref_type)} ${esc(d.ref_no)}` : ""}</td><td>${esc(projectName(d.project_id))}</td><td class="n">${qty(cnt(d, "Good")) || ""}</td><td class="n">${qty(cnt(d, "Damaged")) || ""}</td>
      <td class="n">${money((d.document_lines || []).reduce((a, l) => a + Number(l.amount), 0))}</td><td>${statusPill(d.status)}</td></tr>`).join("")}</tbody></table></div>`;
  $$("tr[data-id]", box).forEach((tr) => (tr.onclick = () => (location.hash = "#/returns/" + tr.dataset.id)));
}

// lines of a released slip, with how much of each can still be returned
async function slipLines(type, no, exceptId) {
  const { data: o } = await sb.from("documents").select("id,doc_no,doc_type,status,issued_to,project_id,to_wh:warehouses!documents_to_warehouse_id_fkey(code,name)")
    .eq("warehouse_id", state.warehouse.id).eq("doc_type", type).ilike("doc_no", no.trim()).maybeSingle();
  if (!o) throw new Error(`${type} ${no} was not issued by ${state.warehouse.code}.`);
  if (!["posted", "in_transit", "received"].includes(o.status)) throw new Error(`${type} ${o.doc_no} is not released (${o.status}).`);
  const { data: ls } = await sb.from("document_lines").select("id,item_id,qty,unit_cost,items(id,code,description,uom,unit_cost)").eq("doc_id", o.id).order("sort");
  const { data: back } = await sb.from("document_lines").select("qty,orig_line_id,documents!inner(id,status,doc_type)").in("orig_line_id", ls.map((l) => l.id));
  const used = {};
  (back || []).filter((b) => b.documents.doc_type === "RET" && ["for_approval", "posted"].includes(b.documents.status) && b.documents.id !== exceptId)
    .forEach((b) => (used[b.orig_line_id] = (used[b.orig_line_id] || 0) + Number(b.qty)));
  return { o, lines: ls.map((l) => ({ ...l, left: Number(l.qty) - (used[l.id] || 0) })) };
}

async function form(el, id) {
  if (!canEdit()) { el.innerHTML = `<p class="note note-bad">You can't record returns.</p>`; return; }
  const w = state.warehouse;
  let d = null, old = [];
  if (id) {
    const [{ data: doc }, { data: ls }] = await Promise.all([sb.from("documents").select("*").eq("id", id).maybeSingle(),
      sb.from("document_lines").select("item_id,qty,condition,remarks,items(id,code,description,uom,unit_cost)").eq("doc_id", id).order("sort")]);
    if (!doc || doc.doc_type !== "RET") { el.innerHTML = `<p class="note note-bad">Return not found.</p>`; return; }
    if (!["for_approval", "rejected"].includes(doc.status)) { location.hash = "#/returns/" + id; return; }
    d = doc; old = ls || [];
  }
  const { data: next } = id ? { data: d.doc_no } : await sb.rpc("peek_doc_no", { p_wh: w.id, p_type: "RET" });
  el.innerHTML = `
    <div class="page-head"><div><p><a href="${id ? "#/returns/" + id : "#/returns"}">← ${id ? "Return " + esc(d.doc_no) : "Return / Backload"}</a></p><h1>${id ? "Edit return" : "Record return / backload"}</h1>
      <p>Saved returns go to the IM Head or ${esc(w.code)}'s approver. Stock changes only when it is approved.</p></div>
      <div style="text-align:right"><small class="muted">Return no.${id ? "" : " (assigned on save)"}</small><div class="rrno">${esc(next || "")}</div></div></div>
    <section class="panel">
      <form id="f" autocomplete="off">
        <div class="grid4">
          <label>Date returned *<input name="doc_date" type="date" required max="${today()}" value="${esc(d?.doc_date || today())}"></label>
          <label class="span2">Returned from (project / site / department) *<input name="returned_from" required value="${esc(d?.issued_to || "")}"></label>
          <label>Project<select name="project_id">${projectOptions(d?.project_id || null)}</select></label>
          <label>Issued on<select name="ref_type"><option value="">No slip (not known)</option>${REF_TYPES.map((t) => `<option ${d?.ref_type === t ? "selected" : ""}>${t}</option>`).join("")}</select></label>
          <label>Slip no.<input name="ref_no" value="${esc(d?.ref_no || "")}" placeholder="e.g. WS-CW-36850"></label>
          <label style="align-self:end"><button type="button" class="btn" id="loadRef">Load items of the slip</button></label>
          <label>Returned by<input name="delivered_by" value="${esc(d?.delivered_by || "")}"></label>
          <label>Received by<input name="received_by" value="${esc(d?.received_by || state.profile.full_name)}"></label>
          <label>Plate no.<input name="plate_no" value="${esc(d?.plate_no || "")}"></label>
          <label class="span2">Remarks<input name="remarks" value="${esc(d?.remarks || "")}"></label>
        </div>
        <p class="muted" id="refInfo" style="font-size:13px">With a slip no., each item can be returned up to what was issued on it, at the cost it went out with. Without one, the item's latest cost is used.</p>
        <div id="lines" style="margin-top:8px"></div>
        <p class="note note-bad hidden" id="err"></p>
        <div class="actions"><a class="btn" href="${id ? "#/returns/" + id : "#/returns"}">Cancel</a><button class="btn btn-primary">${id ? "Save and send for approval" : "Save and send for approval"}</button></div>
      </form>
    </section>`;
  const f = $("#f", el);
  let ed;
  const mount = (lines) => {
    ed = linesEditor({ remarks: true, condition: true, allowRepeat: true, maxText: "can still be returned on the slip", lines });
    $("#lines", el).replaceChildren(ed.el);
  };
  mount(old.map((l) => ({ item: l.items, qty: l.qty, condition: l.condition, remarks: l.remarks })));
  f.ref_type.onchange = () => { if (!f.ref_type.value) f.ref_no.value = ""; };
  $("#loadRef", el).onclick = async () => {
    const err = $("#err", el); err.classList.add("hidden");
    if (!f.ref_type.value || !f.ref_no.value.trim()) { err.textContent = "Pick WS, MDR or TS and enter the slip no."; return err.classList.remove("hidden"); }
    try {
      const { o, lines } = await slipLines(f.ref_type.value, f.ref_no.value, id);
      f.ref_no.value = o.doc_no;
      if (!f.returned_from.value) f.returned_from.value = o.to_wh ? `${o.to_wh.code} · ${o.to_wh.name}` : o.issued_to || "";
      if (o.project_id && !f.project_id.value) f.project_id.value = o.project_id;
      const open = lines.filter((l) => l.left > 0);
      $("#refInfo", el).innerHTML = `<b>${esc(o.doc_type)} ${esc(o.doc_no)}</b>: ${lines.length} item(s), ${open.length} can still be returned. Enter the quantity actually returned and its condition; remove lines that were not returned.`;
      if (!open.length) { err.textContent = `Everything on ${o.doc_type} ${o.doc_no} was already returned.`; err.classList.remove("hidden"); }
      mount(open.map((l) => ({ item: l.items, qty: l.left, condition: "Good", extra: { max: l.left, hint: `issued ${qty(l.qty)}, ${qty(l.left)} can be returned` } })));
    } catch (x) { err.textContent = x.message; err.classList.remove("hidden"); }
  };
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#err", el); err.classList.add("hidden");
    let ls;
    try { ls = await ed.get(); } catch (x) { err.textContent = x.message; return err.classList.remove("hidden"); }
    if (f.ref_no.value.trim() && !f.ref_type.value) { err.textContent = "Pick whether the slip is a WS, MDR or TS."; return err.classList.remove("hidden"); }
    const btn = f.querySelector(".btn-primary"); btn.disabled = true;
    const { data, error } = await sb.rpc("save_return", { p: { id: id || null, warehouse_id: w.id, doc_date: f.doc_date.value, returned_from: f.returned_from.value,
      project_id: f.project_id.value || null, ref_type: f.ref_type.value || null, ref_no: f.ref_type.value ? f.ref_no.value : null, delivered_by: f.delivered_by.value,
      received_by: f.received_by.value, plate_no: f.plate_no.value, remarks: f.remarks.value,
      lines: ls.map((l) => ({ item_id: l.item_id, qty: l.qty, condition: l.condition, remarks: l.remarks })) } });
    btn.disabled = false;
    if (error) { err.textContent = errText(error); return err.classList.remove("hidden"); }
    toast("Return saved and sent for approval.");
    location.hash = "#/returns/" + data;
  });
}

async function detail(el, id) {
  const [{ data: d, error }, { data: lines }] = await Promise.all([
    sb.from("documents").select("*,wh:warehouses!documents_warehouse_id_fkey(code,name),appr:profiles!documents_approved_by_fkey(full_name),maker:profiles!documents_created_by_fkey(full_name)").eq("id", id).maybeSingle(),
    sb.from("document_lines").select("id,qty,unit_cost,amount,condition,remarks,items(code,description,uom)").eq("doc_id", id).order("sort"),
  ]);
  if (error || !d || d.doc_type !== "RET") { el.innerHTML = `<p class="note note-bad">${esc(error ? errText(error) : "Return not found.")}</p>`; return; }
  const tot = lines.reduce((a, l) => a + Number(l.amount), 0);
  const waiting = ["for_approval", "rejected"].includes(d.status) && !d.archived_at;
  el.innerHTML = `
    <div class="page-head"><div><p><a href="#/returns">← Return / Backload</a></p><h1>Return ${esc(d.doc_no)} ${statusPill(d.status)}</h1></div>
      <div class="actions" style="margin:0">
        ${waiting && canEdit() ? `<button class="btn" id="cancel">Cancel return</button><a class="btn" href="#/returns/${d.id}/edit">Edit</a>` : ""}
        ${d.status === "for_approval" && canApproveHere(d) ? `<button class="btn" id="reject">Reject</button><button class="btn btn-primary" id="approve">Approve</button>` : ""}
        ${canVoid(d) ? `<button class="btn btn-danger" id="void">Void</button>` : ""}
        <button class="btn" id="print">Print</button></div></div>
    ${voidNote(d)}
    ${d.status === "rejected" ? `<p class="note note-bad"><b>Rejected:</b> ${esc(d.reject_reason || "")}. Edit the return and save it to send it for approval again.</p>` : ""}
    ${d.status === "for_approval" ? `<p class="note">Waiting for approval. On approval, Good items go back to ${esc(d.wh.code)}'s stock and Damaged items go to Damaged items.</p>` : ""}
    <section class="panel">
      <div class="detail">
        <div><small>Date returned</small><b>${fmtDate(d.doc_date)}</b></div><div><small>Returned from</small><b>${esc(d.issued_to || "")}</b></div>
        <div><small>Issued on</small><b>${d.ref_no ? `${esc(d.ref_type)} ${esc(d.ref_no)}` : "—"}</b></div><div><small>Project</small><b>${esc(projectName(d.project_id) || "—")}</b></div>
        <div><small>Returned by</small><b>${esc(d.delivered_by || "—")}</b></div><div><small>Received by</small><b>${esc(d.received_by || "—")}</b></div>
        ${d.plate_no ? `<div><small>Plate no.</small><b>${esc(d.plate_no)}</b></div>` : ""}
        <div><small>Prepared</small><b>${esc(d.maker?.full_name || "")} · ${when(d.created_at)}</b></div>
        ${d.approved_at ? `<div><small>${d.status === "rejected" ? "Rejected" : "Approved"}</small><b>${esc(d.appr?.full_name || "")} · ${when(d.approved_at)}</b></div>` : ""}
        ${d.remarks ? `<div><small>Remarks</small><b>${esc(d.remarks)}</b></div>` : ""}
      </div>
      <div class="table-wrap"><table><thead><tr><th>Code</th><th>Description</th><th>U/M</th><th class="n">Qty</th><th>Condition</th><th class="n">Unit cost</th><th class="n">Amount</th><th>Remarks</th></tr></thead>
        <tbody>${lines.map((l) => `<tr><td class="code">${esc(l.items.code)}</td><td>${esc(l.items.description)}</td><td>${esc(l.items.uom)}</td><td class="n">${qty(l.qty)}</td>
          <td><span class="pill ${l.condition === "Damaged" ? "pill-bad" : "pill-ok"}">${esc(l.condition || "Good")}</span></td><td class="n">${money(l.unit_cost)}</td><td class="n">${money(l.amount)}</td><td>${esc(l.remarks || "")}</td></tr>`).join("")}</tbody>
        <tfoot><tr><td colspan="6" class="n"><b>Total</b></td><td class="n"><b>${money(tot)}</b></td><td></td></tr></tfoot></table></div>
    </section>
    <div id="hist"></div>`;
  historyPanel(d.id).then((h) => { const x = $("#hist", el); if (x) x.innerHTML = h; });
  const again = () => detail(el, id);
  $("#approve", el)?.addEventListener("click", async () => {
    const g = lines.filter((l) => l.condition !== "Damaged").length, b = lines.length - g;
    if (!(await confirmBox(`Approve return ${d.doc_no}?`, `${g} item(s) go back to ${d.wh.code}'s stock${b ? `; ${b} damaged item(s) go to Damaged items` : ""}.`, "Approve"))) return;
    const { error: e } = await sb.rpc("decide_return", { p_id: d.id, p_approve: true });
    if (e) return toast(errText(e), "bad");
    toast(`Return ${d.doc_no} approved.`); again();
  });
  $("#reject", el)?.addEventListener("click", () => rejectDialog(d, again));
  $("#cancel", el)?.addEventListener("click", async () => {
    if (!(await confirmBox("Cancel this return?", `Return ${d.doc_no} will be cancelled. Its number is not reused.`, "Cancel return"))) return;
    const { error: e } = await sb.rpc("cancel_return", { p_id: d.id });
    if (e) return toast(errText(e), "bad");
    toast("Return cancelled."); again();
  });
  $("#void", el)?.addEventListener("click", () => voidDialog(d, again));
  $("#print", el).onclick = () => printReturn(d, lines, tot);
}

function printReturn(d, lines, tot) {
  const copy = (label) => `${voidStamp(d)}<div class="meta">
      <div><b>Return no.:</b> ${esc(d.doc_no)}</div><div><b>Date:</b> ${fmtDate(d.doc_date)}</div><div><b>Warehouse:</b> ${esc(d.wh.code)} · ${esc(d.wh.name)}</div>
      <div><b>Returned from:</b> ${esc(d.issued_to || "")}</div><div><b>Issued on:</b> ${d.ref_no ? `${esc(d.ref_type)} ${esc(d.ref_no)}` : ""}</div><div><b>Project:</b> ${esc(projectName(d.project_id))}</div>
      ${d.plate_no ? `<div><b>Plate no.:</b> ${esc(d.plate_no)}</div>` : ""}<div><b>Status:</b> ${d.status === "posted" ? "Approved" : esc(d.status.replace("_", " "))}</div><div style="text-align:right"><i>${label}</i></div></div>
    <table><thead><tr><th>#</th><th>Code</th><th>Description</th><th>U/M</th><th class="n">Qty</th><th>Condition</th><th class="n">Unit cost</th><th class="n">Amount</th><th>Remarks</th></tr></thead>
      <tbody>${lines.map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.items.code)}</td><td>${esc(l.items.description)}</td><td>${esc(l.items.uom)}</td><td class="n">${qty(l.qty)}</td>
        <td>${esc(l.condition || "Good")}</td><td class="n">${money(l.unit_cost)}</td><td class="n">${money(l.amount)}</td><td>${esc(l.remarks || "")}</td></tr>`).join("")}</tbody>
      <tfoot><tr><td colspan="7" class="n"><b>Total</b></td><td class="n"><b>${money(tot)}</b></td><td></td></tr></tfoot></table>
    ${d.remarks ? `<p><b>Remarks:</b> ${esc(d.remarks)}</p>` : ""}
    <div class="sign" style="grid-template-columns:repeat(4,1fr)"><div>Returned by<br>${esc(d.delivered_by || "")}</div><div>Received by<br>${esc(d.received_by || "")}</div>
      <div>Prepared by<br>${esc(d.maker?.full_name || "")}</div><div>Approved by<br>${esc(d.appr?.full_name || "")}</div></div>`;
  printForm(`Return / Backload Slip ${d.doc_no}`, copy("Warehouse copy") + `<div style="page-break-before:always"></div>` + copy("Returning party's copy"));
}
