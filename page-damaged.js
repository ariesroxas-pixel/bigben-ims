// Damaged items (D60): stock tagged damaged (DMG, out of stock at once) and items returned damaged (from Return / Backload).
// They stay here, out of usable stock, until a disposal (DSP) is approved: scrap, thrown away, returned to supplier,
// or back to stock once repaired.
import { sb, state, esc, $, $$, qty, money, toast, errText, confirmBox, canEdit, today, fmtDate, when, exportXlsx, searchTerm, printForm, statusPill } from "./lib.js";
import { linesEditor } from "./lines.js";
import { canVoid, voidDialog, voidNote, voidStamp, historyPanel } from "./edits.js";
import { canApproveHere, rejectDialog } from "./page-returns.js";

export const REASONS = ["Damaged in storage", "Damaged in handling", "Defective from supplier", "Expired", "Wet / rusted", "Other"];
export const METHODS = ["Scrap / sold as scrap", "Thrown away", "Returned to supplier", "Back to stock (repaired)"];
let view = { q: "", all: false, dq: "", dstatus: "" };
let picked = [];   // damaged rows chosen for a new disposal

const tabs = (cur) => `<nav class="tabs">${[["", "Damaged items", true], ["tag", "Tag damaged stock", canEdit()], ["dsp", "Disposals", true]]
  .filter((x) => x[2]).map(([k, l]) => `<a href="#/damaged${k ? "/" + k : ""}" class="${cur === k ? "on" : ""}">${l}</a>`).join("")}</nav>`;

export async function render(el, [a, b, c] = []) {
  if (a === "dmg" && b) return dmgDetail(el, b);
  if (a === "dsp" && b === "new") return dspForm(el);
  if (a === "dsp" && b && c === "edit") return dspForm(el, b);
  if (a === "dsp" && b) return dspDetail(el, b);
  const tab = a === "tag" && canEdit() ? "tag" : a === "dsp" ? "dsp" : "";
  el.innerHTML = `<div class="page-head"><div><h1>Damaged items</h1>
    <p>Items in <b>${esc(state.warehouse.code)}</b> that can't be used: tagged damaged from stock, or returned damaged. They are not part of stock on hand until a disposal brings them back.</p></div></div>
    ${tabs(tab)}<div id="pane"><p class="muted">Loading…</p></div>`;
  const pane = $("#pane", el);
  if (tab === "tag") return tagForm(pane);
  if (tab === "dsp") return disposals(pane);
  return list(pane);
}

// ---------- Damaged items ----------
async function list(pane) {
  let q = sb.from("damaged_list").select("*,items(code,description,uom)").eq("warehouse_id", state.warehouse.id).order("created_at", { ascending: false }).limit(2000);
  if (!view.all) q = q.gt("qty_left", 0);
  const { data, error } = await q;
  if (error) { pane.innerHTML = `<p class="note note-bad">${esc(errText(error))}</p>`; return; }
  const s = searchTerm(view.q).toLowerCase();
  const rows = data.filter((x) => !s || [x.items.code, x.items.description, x.doc_no, x.reason, x.returned_from].some((v) => String(v || "").toLowerCase().includes(s)));
  const val = rows.reduce((a, x) => a + Number(x.value), 0);
  const free = (x) => Number(x.qty_left) - Number(x.pending);
  pane.innerHTML = `<section class="panel">
    <div class="toolbar">
      <label class="grow">Find<input id="q" type="search" value="${esc(view.q)}" placeholder="Code, description, slip no., reason"></label>
      <label class="check" style="align-self:end"><input type="checkbox" id="all" ${view.all ? "checked" : ""}> Show disposed too</label>
      <button class="btn" id="ex">Export to Excel</button>
      ${canEdit() ? `<button class="btn btn-primary" id="dispose" disabled>Dispose selected</button>` : ""}
    </div>
    <div class="stats"><div class="stat"><b>${rows.filter((x) => x.qty_left > 0).length}</b><span>Damaged lines</span></div><div class="stat"><b>₱${money(val)}</b><span>Value (at cost)</span></div></div>
    ${rows.length ? `<div class="table-wrap"><table><thead><tr>${canEdit() ? "<th></th>" : ""}<th>Date</th><th>Slip</th><th>Code</th><th>Description</th><th>U/M</th><th class="n">Qty</th>
      <th class="n">Left</th><th class="n">On disposals waiting</th><th class="n">Unit cost</th><th class="n">Value</th><th>Source / reason</th><th>Remarks</th></tr></thead>
      <tbody>${rows.map((x) => `<tr>${canEdit() ? `<td>${free(x) > 0 ? `<input type="checkbox" data-pick="${x.id}" ${picked.some((p) => p.id === x.id) ? "checked" : ""} aria-label="Select ${esc(x.items.code)}">` : ""}</td>` : ""}
        <td style="white-space:nowrap">${fmtDate(x.doc_date)}</td><td style="white-space:nowrap"><a href="${x.doc_type === "RET" ? "#/returns/" + x.doc_id : "#/damaged/dmg/" + x.doc_id}">${esc(x.doc_no)}</a></td>
        <td class="code">${esc(x.items.code)}</td><td>${esc(x.items.description)}</td><td>${esc(x.items.uom)}</td><td class="n">${qty(x.qty)}</td><td class="n"><b>${qty(x.qty_left)}</b></td>
        <td class="n">${Number(x.pending) ? qty(x.pending) : ""}</td><td class="n">${money(x.unit_cost)}</td><td class="n">${money(x.value)}</td>
        <td>${x.source === "return" ? `Returned from ${esc(x.returned_from || "")}` : esc(x.reason || "")}</td><td>${esc(x.remarks || "")}</td></tr>`).join("")}</tbody></table></div>`
      : `<p class="empty">${view.q ? "Nothing matches." : "No damaged items in " + esc(state.warehouse.code) + "."}</p>`}</section>`;
  let t; $("#q", pane).oninput = (e) => { clearTimeout(t); t = setTimeout(() => { view.q = e.target.value; list(pane).then(() => $("#q", pane)?.focus()); }, 350); };
  $("#all", pane).onchange = (e) => { view.all = e.target.checked; list(pane); };
  $("#ex", pane).onclick = () => exportXlsx(`damaged-items-${state.warehouse.code}.xlsx`, "Damaged items", rows.map((x) => ({ Date: x.doc_date, Slip: x.doc_no, Code: x.items.code,
    Description: x.items.description, "U/M": x.items.uom, Qty: Number(x.qty), Left: Number(x.qty_left), "On disposals waiting": Number(x.pending), "Unit cost": Number(x.unit_cost),
    Value: Number(x.value), Source: x.source === "return" ? "Returned damaged" : "Tagged from stock", Reason: x.source === "return" ? `Returned from ${x.returned_from || ""}` : x.reason, Remarks: x.remarks || "" })));
  const btn = $("#dispose", pane);
  const sync = () => { if (btn) { btn.disabled = !picked.length; btn.textContent = picked.length ? `Dispose selected (${picked.length})` : "Dispose selected"; } };
  picked = picked.filter((p) => rows.some((x) => x.id === p.id && free(x) > 0));
  $$("[data-pick]", pane).forEach((cb) => (cb.onchange = () => {
    const x = rows.find((r) => String(r.id) === cb.dataset.pick);
    picked = cb.checked ? [...picked.filter((p) => p.id !== x.id), x] : picked.filter((p) => p.id !== x.id);
    sync();
  }));
  sync();
  if (btn) btn.onclick = () => (location.hash = "#/damaged/dsp/new");
}

// ---------- Tag damaged stock ----------
async function tagForm(pane) {
  const w = state.warehouse;
  const { data: next } = await sb.rpc("peek_doc_no", { p_wh: w.id, p_type: "DMG" });
  pane.innerHTML = `<section class="panel"><form id="f" autocomplete="off">
    <div class="page-head" style="margin-bottom:8px"><div><h2 style="margin:0">Tag damaged stock</h2><p class="muted" style="margin:4px 0 0">The items leave stock on hand now (at their FIFO cost) and are listed under Damaged items. The IM Head is notified.</p></div>
      <div style="text-align:right"><small class="muted">Damaged tag no. (assigned on save)</small><div class="rrno">${esc(next || "")}</div></div></div>
    <div class="grid4">
      <label>Date *<input name="doc_date" type="date" required max="${today()}" value="${today()}"></label>
      <label>Reason *<select name="reason">${REASONS.map((r) => `<option>${r}</option>`).join("")}</select></label>
      <label class="span2">Remarks<input name="remarks" placeholder="What happened, who found it"></label>
    </div>
    <div id="lines" style="margin-top:12px"></div>
    <p class="note note-bad hidden" id="err"></p>
    <div class="actions"><button class="btn btn-primary">Tag as damaged</button></div></form></section>`;
  const ed = linesEditor({ onhand: true, remarks: true });
  $("#lines", pane).appendChild(ed.el);
  const f = $("#f", pane);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#err", pane); err.classList.add("hidden");
    let ls;
    try { ls = await ed.get(); } catch (x) { err.textContent = x.message; return err.classList.remove("hidden"); }
    if (!(await confirmBox("Tag these items as damaged?", `${ls.length} item(s) leave ${w.code}'s stock on hand now. Only an admin can undo it (void).`, "Tag as damaged"))) return;
    const btn = f.querySelector(".btn-primary"); btn.disabled = true;
    const { data, error } = await sb.rpc("tag_damaged", { p: { warehouse_id: w.id, doc_date: f.doc_date.value, reason: f.reason.value, remarks: f.remarks.value,
      lines: ls.map((l) => ({ item_id: l.item_id, qty: l.qty, remarks: l.remarks })) } });
    btn.disabled = false;
    if (error) { err.textContent = errText(error); return err.classList.remove("hidden"); }
    toast("Items tagged as damaged and taken out of stock.");
    location.hash = "#/damaged/dmg/" + data;
  });
}

async function dmgDetail(el, id) {
  const [{ data: d, error }, { data: lines }, { data: dmg }] = await Promise.all([
    sb.from("documents").select("*,wh:warehouses!documents_warehouse_id_fkey(code,name),maker:profiles!documents_created_by_fkey(full_name)").eq("id", id).maybeSingle(),
    sb.from("document_lines").select("id,qty,unit_cost,amount,remarks,items(code,description,uom)").eq("doc_id", id).order("sort"),
    sb.from("damaged_items").select("line_id,qty_left").eq("doc_id", id)]);
  if (error || !d || d.doc_type !== "DMG") { el.innerHTML = `<p class="note note-bad">${esc(error ? errText(error) : "Not found.")}</p>`; return; }
  const left = (l) => dmg?.find((x) => x.line_id === l.id)?.qty_left;
  const tot = lines.reduce((a, l) => a + Number(l.amount), 0);
  el.innerHTML = `<div class="page-head"><div><p><a href="#/damaged">← Damaged items</a></p><h1>Damaged tag ${esc(d.doc_no)} ${statusPill(d.status)}</h1></div>
      <div class="actions" style="margin:0">${canVoid(d) ? `<button class="btn btn-danger" id="void">Void</button>` : ""}<button class="btn" id="print">Print</button></div></div>
    ${voidNote(d)}
    <section class="panel"><div class="detail">
      <div><small>Date</small><b>${fmtDate(d.doc_date)}</b></div><div><small>Reason</small><b>${esc(d.purpose || "")}</b></div>
      <div><small>Tagged by</small><b>${esc(d.maker?.full_name || "")} · ${when(d.created_at)}</b></div>${d.remarks ? `<div><small>Remarks</small><b>${esc(d.remarks)}</b></div>` : ""}</div>
      <div class="table-wrap"><table><thead><tr><th>Code</th><th>Description</th><th>U/M</th><th class="n">Qty</th><th class="n">Still damaged</th><th class="n">Unit cost (FIFO)</th><th class="n">Amount</th><th>Remarks</th></tr></thead>
      <tbody>${lines.map((l) => `<tr><td class="code">${esc(l.items.code)}</td><td>${esc(l.items.description)}</td><td>${esc(l.items.uom)}</td><td class="n">${qty(l.qty)}</td>
        <td class="n">${left(l) != null ? qty(left(l)) : ""}</td><td class="n">${money(l.unit_cost)}</td><td class="n">${money(l.amount)}</td><td>${esc(l.remarks || "")}</td></tr>`).join("")}</tbody>
      <tfoot><tr><td colspan="6" class="n"><b>Total</b></td><td class="n"><b>${money(tot)}</b></td><td></td></tr></tfoot></table></div></section><div id="hist"></div>`;
  historyPanel(d.id).then((h) => { const x = $("#hist", el); if (x) x.innerHTML = h; });
  $("#void", el)?.addEventListener("click", () => voidDialog(d, () => dmgDetail(el, id)));
  $("#print", el).onclick = () => printForm(`Damaged Items Report ${d.doc_no}`, `${voidStamp(d)}<div class="meta"><div><b>No.:</b> ${esc(d.doc_no)}</div><div><b>Date:</b> ${fmtDate(d.doc_date)}</div>
      <div><b>Warehouse:</b> ${esc(d.wh.code)} · ${esc(d.wh.name)}</div><div><b>Reason:</b> ${esc(d.purpose || "")}</div></div>
    <table><thead><tr><th>#</th><th>Code</th><th>Description</th><th>U/M</th><th class="n">Qty</th><th class="n">Unit cost</th><th class="n">Amount</th><th>Remarks</th></tr></thead>
    <tbody>${lines.map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.items.code)}</td><td>${esc(l.items.description)}</td><td>${esc(l.items.uom)}</td><td class="n">${qty(l.qty)}</td>
      <td class="n">${money(l.unit_cost)}</td><td class="n">${money(l.amount)}</td><td>${esc(l.remarks || "")}</td></tr>`).join("")}</tbody>
    <tfoot><tr><td colspan="6" class="n"><b>Total</b></td><td class="n"><b>${money(tot)}</b></td><td></td></tr></tfoot></table>
    ${d.remarks ? `<p><b>Remarks:</b> ${esc(d.remarks)}</p>` : ""}
    <div class="sign"><div>Prepared by<br>${esc(d.maker?.full_name || "")}</div><div>Checked by<br>&nbsp;</div><div>Noted by<br><b>${esc(state.settings.notedBy || "")}</b></div></div>`);
}

// ---------- Disposals ----------
async function disposals(pane) {
  let q = sb.from("documents").select("id,doc_no,doc_date,status,purpose,remarks,document_lines(qty,amount)").eq("warehouse_id", state.warehouse.id).eq("doc_type", "DSP")
    .is("archived_at", null).order("doc_date", { ascending: false }).order("created_at", { ascending: false }).limit(500);
  if (view.dstatus) q = q.eq("status", view.dstatus);
  const s = searchTerm(view.dq);
  if (s) q = q.or(`doc_no.ilike.%${s}%,purpose.ilike.%${s}%,remarks.ilike.%${s}%`);
  const { data, error } = await q;
  if (error) { pane.innerHTML = `<p class="note note-bad">${esc(errText(error))}</p>`; return; }
  const amt = (d) => d.document_lines.reduce((a, l) => a + Number(l.amount), 0);
  pane.innerHTML = `<section class="panel"><div class="toolbar">
      <label class="grow">Find<input id="dq" type="search" value="${esc(view.dq)}" placeholder="Disposal no., method, remarks"></label>
      <label>Status<select id="dst">${[["", "All"], ["for_approval", "For approval"], ["posted", "Approved"], ["rejected", "Rejected"], ["cancelled", "Cancelled"], ["voided", "Voided"]]
        .map(([v, l]) => `<option value="${v}" ${view.dstatus === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <button class="btn" id="dx">Export to Excel</button></div>
    <p class="muted">To dispose, tick the items under <a href="#/damaged">Damaged items</a> and choose <b>Dispose selected</b>.</p>
    ${data.length ? `<div class="table-wrap"><table><thead><tr><th>Disposal no.</th><th>Date</th><th>What happens</th><th class="n">Lines</th><th class="n">Value</th><th>Remarks</th><th>Status</th></tr></thead>
      <tbody>${data.map((d) => `<tr class="clickable" data-id="${d.id}"><td class="code">${esc(d.doc_no)}</td><td>${fmtDate(d.doc_date)}</td><td>${esc(d.purpose || "")}</td>
        <td class="n">${d.document_lines.length}</td><td class="n">${money(amt(d))}</td><td>${esc(d.remarks || "")}</td><td>${statusPill(d.status)}</td></tr>`).join("")}</tbody></table></div>`
      : `<p class="empty">No disposals${view.dq || view.dstatus ? " for these filters" : " yet"}.</p>`}</section>`;
  let t; $("#dq", pane).oninput = (e) => { clearTimeout(t); t = setTimeout(() => { view.dq = e.target.value; disposals(pane).then(() => $("#dq", pane)?.focus()); }, 350); };
  $("#dst", pane).onchange = (e) => { view.dstatus = e.target.value; disposals(pane); };
  $("#dx", pane).onclick = () => exportXlsx(`disposals-${state.warehouse.code}.xlsx`, "Disposals", data.map((d) => ({ "Disposal no.": d.doc_no, Date: d.doc_date,
    "What happens": d.purpose, Lines: d.document_lines.length, Value: amt(d), Remarks: d.remarks || "", Status: d.status })));
  $$("tr[data-id]", pane).forEach((tr) => (tr.onclick = () => (location.hash = "#/damaged/dsp/" + tr.dataset.id)));
}

async function dspForm(el, id) {
  if (!canEdit()) { el.innerHTML = `<p class="note note-bad">You can't prepare disposals.</p>`; return; }
  const w = state.warehouse;
  let d = null, rows;
  if (id) {
    const [{ data: doc }, { data: ls }] = await Promise.all([sb.from("documents").select("*").eq("id", id).maybeSingle(),
      sb.from("document_lines").select("dmg_id,qty,remarks").eq("doc_id", id).order("sort")]);
    if (!doc || doc.doc_type !== "DSP") { el.innerHTML = `<p class="note note-bad">Disposal not found.</p>`; return; }
    if (!["for_approval", "rejected"].includes(doc.status)) { location.hash = "#/damaged/dsp/" + id; return; }
    d = doc;
    const { data: dm } = await sb.from("damaged_list").select("*,items(code,description,uom)").in("id", ls.map((l) => l.dmg_id));
    rows = ls.map((l) => { const x = dm.find((m) => m.id === l.dmg_id); return { ...x, want: l.qty, note: l.remarks || "",
      free: Number(x.qty_left) - Number(x.pending) + (doc.status === "for_approval" ? Number(l.qty) : 0) }; });
  } else {
    if (!picked.length) { location.hash = "#/damaged"; return; }
    const { data: dm } = await sb.from("damaged_list").select("*,items(code,description,uom)").in("id", picked.map((p) => p.id));
    rows = dm.map((x) => ({ ...x, free: Number(x.qty_left) - Number(x.pending), note: "" })).map((x) => ({ ...x, want: x.free }));
  }
  const { data: next } = id ? { data: d.doc_no } : await sb.rpc("peek_doc_no", { p_wh: w.id, p_type: "DSP" });
  const back = id ? "#/damaged/dsp/" + id : "#/damaged";
  el.innerHTML = `<div class="page-head"><div><p><a href="${back}">← ${id ? "Disposal " + esc(d.doc_no) : "Damaged items"}</a></p><h1>${id ? "Edit disposal" : "Dispose damaged items"}</h1>
      <p>Goes to the IM Head or ${esc(w.code)}'s approver. Nothing changes until it is approved.</p></div>
      <div style="text-align:right"><small class="muted">Disposal no.${id ? "" : " (assigned on save)"}</small><div class="rrno">${esc(next || "")}</div></div></div>
    <section class="panel"><form id="f" autocomplete="off">
      <div class="grid4">
        <label>Date *<input name="doc_date" type="date" required max="${today()}" value="${esc(d?.doc_date || today())}"></label>
        <label class="span2">What happens to the items *<select name="method">${METHODS.map((m) => `<option ${d?.purpose === m ? "selected" : ""}>${m}</option>`).join("")}</select></label>
        <label>Remarks<input name="remarks" value="${esc(d?.remarks || "")}" placeholder="e.g. buyer, OR no., supplier RTS no."></label>
      </div>
      <p class="muted" id="mnote" style="font-size:13px"></p>
      <div class="table-wrap"><table><thead><tr><th>Slip</th><th>Code</th><th>Description</th><th>U/M</th><th class="n">Can dispose</th><th class="n" style="width:110px">Qty</th><th class="n">Unit cost</th><th>Remarks</th><th></th></tr></thead>
        <tbody>${rows.map((x) => `<tr data-id="${x.id}"><td>${esc(x.doc_no)}</td><td class="code">${esc(x.items.code)}</td><td>${esc(x.items.description)}</td><td>${esc(x.items.uom)}</td>
          <td class="n">${qty(x.free)}</td><td><input class="q n" type="number" min="0" step="any" max="${x.free}" value="${x.want}"></td><td class="n">${money(x.unit_cost)}</td>
          <td><input class="r" value="${esc(x.note)}"></td><td><button type="button" class="btn btn-sm del">Remove</button></td></tr>`).join("")}</tbody></table></div>
      <p class="note note-bad hidden" id="err"></p>
      <div class="actions"><a class="btn" href="${back}">Cancel</a><button class="btn btn-primary">Save and send for approval</button></div></form></section>`;
  const f = $("#f", el);
  const note = () => ($("#mnote", el).textContent = f.method.value === "Back to stock (repaired)"
    ? "On approval the items go back to stock on hand at their cost." : "On approval the items leave Damaged items for good. Their value was already taken out of stock when they were tagged / returned damaged.");
  f.method.onchange = note; note();
  $$(".del", el).forEach((b) => (b.onclick = () => b.closest("tr").remove()));
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#err", el); err.classList.add("hidden");
    const ls = $$("tbody tr", el).map((tr) => ({ x: rows.find((r) => String(r.id) === tr.dataset.id), qty: Number(tr.querySelector(".q").value || 0), remarks: tr.querySelector(".r").value.trim() }));
    const bad = ls.find((l) => !(l.qty > 0) || l.qty > l.x.free);
    if (!ls.length) { err.textContent = "Keep at least one item."; return err.classList.remove("hidden"); }
    if (bad) { err.textContent = `${bad.x.items.code}: enter a quantity from 1 up to ${qty(bad.x.free)}.`; return err.classList.remove("hidden"); }
    const btn = f.querySelector(".btn-primary"); btn.disabled = true;
    const { data, error } = await sb.rpc("save_disposal", { p: { id: id || null, warehouse_id: w.id, doc_date: f.doc_date.value, method: f.method.value, remarks: f.remarks.value,
      lines: ls.map((l) => ({ dmg_id: l.x.id, qty: l.qty, remarks: l.remarks })) } });
    btn.disabled = false;
    if (error) { err.textContent = errText(error); return err.classList.remove("hidden"); }
    picked = [];
    toast("Disposal saved and sent for approval.");
    location.hash = "#/damaged/dsp/" + data;
  });
}

async function dspDetail(el, id) {
  const [{ data: d, error }, { data: lines }] = await Promise.all([
    sb.from("documents").select("*,wh:warehouses!documents_warehouse_id_fkey(code,name),appr:profiles!documents_approved_by_fkey(full_name),maker:profiles!documents_created_by_fkey(full_name)").eq("id", id).maybeSingle(),
    sb.from("document_lines").select("id,qty,unit_cost,amount,remarks,dmg_id,items(code,description,uom),dmg:damaged_items!document_lines_dmg_fk(doc_id,source,reason,documents(doc_no))").eq("doc_id", id).order("sort")]);
  if (error || !d || d.doc_type !== "DSP") { el.innerHTML = `<p class="note note-bad">${esc(error ? errText(error) : "Disposal not found.")}</p>`; return; }
  const tot = lines.reduce((a, l) => a + Number(l.amount), 0);
  const waiting = ["for_approval", "rejected"].includes(d.status) && !d.archived_at;
  el.innerHTML = `<div class="page-head"><div><p><a href="#/damaged/dsp">← Disposals</a></p><h1>Disposal ${esc(d.doc_no)} ${statusPill(d.status)}</h1></div>
      <div class="actions" style="margin:0">
        ${waiting && canEdit() ? `<button class="btn" id="cancel">Cancel disposal</button><a class="btn" href="#/damaged/dsp/${d.id}/edit">Edit</a>` : ""}
        ${d.status === "for_approval" && canApproveHere(d) ? `<button class="btn" id="reject">Reject</button><button class="btn btn-primary" id="approve">Approve</button>` : ""}
        ${canVoid(d) ? `<button class="btn btn-danger" id="void">Void</button>` : ""}<button class="btn" id="print">Print</button></div></div>
    ${voidNote(d)}
    ${d.status === "rejected" ? `<p class="note note-bad"><b>Rejected:</b> ${esc(d.reject_reason || "")}. Edit the disposal and save it to send it again.</p>` : ""}
    <section class="panel"><div class="detail">
      <div><small>Date</small><b>${fmtDate(d.doc_date)}</b></div><div><small>What happens</small><b>${esc(d.purpose || "")}</b></div>
      <div><small>Prepared</small><b>${esc(d.maker?.full_name || "")} · ${when(d.created_at)}</b></div>
      ${d.approved_at ? `<div><small>${d.status === "rejected" ? "Rejected" : "Approved"}</small><b>${esc(d.appr?.full_name || "")} · ${when(d.approved_at)}</b></div>` : ""}
      ${d.remarks ? `<div><small>Remarks</small><b>${esc(d.remarks)}</b></div>` : ""}</div>
      <div class="table-wrap"><table><thead><tr><th>From</th><th>Code</th><th>Description</th><th>U/M</th><th class="n">Qty</th><th class="n">Unit cost</th><th class="n">Amount</th><th>Remarks</th></tr></thead>
      <tbody>${lines.map((l) => `<tr><td>${esc(l.dmg?.documents?.doc_no || "")}</td><td class="code">${esc(l.items.code)}</td><td>${esc(l.items.description)}</td><td>${esc(l.items.uom)}</td>
        <td class="n">${qty(l.qty)}</td><td class="n">${money(l.unit_cost)}</td><td class="n">${money(l.amount)}</td><td>${esc(l.remarks || "")}</td></tr>`).join("")}</tbody>
      <tfoot><tr><td colspan="6" class="n"><b>Total</b></td><td class="n"><b>${money(tot)}</b></td><td></td></tr></tfoot></table></div></section><div id="hist"></div>`;
  historyPanel(d.id).then((h) => { const x = $("#hist", el); if (x) x.innerHTML = h; });
  const again = () => dspDetail(el, id);
  $("#approve", el)?.addEventListener("click", async () => {
    if (!(await confirmBox(`Approve disposal ${d.doc_no}?`, d.purpose === "Back to stock (repaired)" ? `The items go back to ${d.wh.code}'s stock on hand.` : `The items leave Damaged items (${d.purpose}).`, "Approve"))) return;
    const { error: e } = await sb.rpc("decide_return", { p_id: d.id, p_approve: true });
    if (e) return toast(errText(e), "bad");
    toast(`Disposal ${d.doc_no} approved.`); again();
  });
  $("#reject", el)?.addEventListener("click", () => rejectDialog(d, again));
  $("#cancel", el)?.addEventListener("click", async () => {
    if (!(await confirmBox("Cancel this disposal?", `Disposal ${d.doc_no} will be cancelled. The items stay in Damaged items.`, "Cancel disposal"))) return;
    const { error: e } = await sb.rpc("cancel_return", { p_id: d.id });
    if (e) return toast(errText(e), "bad");
    toast("Disposal cancelled."); again();
  });
  $("#void", el)?.addEventListener("click", () => voidDialog(d, again));
  $("#print", el).onclick = () => printForm(`Disposal of Damaged Items ${d.doc_no}`, `${voidStamp(d)}<div class="meta"><div><b>No.:</b> ${esc(d.doc_no)}</div><div><b>Date:</b> ${fmtDate(d.doc_date)}</div>
      <div><b>Warehouse:</b> ${esc(d.wh.code)} · ${esc(d.wh.name)}</div><div><b>Disposal:</b> ${esc(d.purpose || "")}</div><div><b>Status:</b> ${d.status === "posted" ? "Approved" : esc(d.status.replace("_", " "))}</div></div>
    <table><thead><tr><th>#</th><th>From</th><th>Code</th><th>Description</th><th>U/M</th><th class="n">Qty</th><th class="n">Unit cost</th><th class="n">Amount</th><th>Remarks</th></tr></thead>
    <tbody>${lines.map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.dmg?.documents?.doc_no || "")}</td><td>${esc(l.items.code)}</td><td>${esc(l.items.description)}</td><td>${esc(l.items.uom)}</td>
      <td class="n">${qty(l.qty)}</td><td class="n">${money(l.unit_cost)}</td><td class="n">${money(l.amount)}</td><td>${esc(l.remarks || "")}</td></tr>`).join("")}</tbody>
    <tfoot><tr><td colspan="7" class="n"><b>Total</b></td><td class="n"><b>${money(tot)}</b></td><td></td></tr></tfoot></table>
    ${d.remarks ? `<p><b>Remarks:</b> ${esc(d.remarks)}</p>` : ""}
    <div class="sign"><div>Prepared by<br>${esc(d.maker?.full_name || "")}</div><div>Approved by<br>${esc(d.appr?.full_name || "")}</div><div>Noted by<br><b>${esc(state.settings.notedBy || "")}</b></div></div>`);
}
