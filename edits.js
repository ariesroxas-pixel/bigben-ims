// Void and correct posted slips with a reason (as in the Central Warehouse app), and their edit history.
// Void (admin): the slip stays on record, marked VOIDED with the reason; its stock is taken back exactly.
// Correct (warehouse staff and admin): details, and the lines of an RR / WS (stock and FIFO costs are redone).
import { sb, state, esc, $, $$, qty, money, toast, errText, dialog, isAdmin, canEdit, today, when, projectOptions } from "./lib.js";
import { linesEditor } from "./lines.js";

const RR_STATUSES = ["Accepted", "Partially Accepted", "Rejected"];
const POSTED = ["posted", "in_transit", "received"];

const open = (d) => !d.archived_at && !(state.settings.archivedBefore && d.doc_date < state.settings.archivedBefore);
export const canVoid = (d) => isAdmin() && POSTED.includes(d.status) && open(d);
export const canCorrect = (d) => canEdit() && POSTED.includes(d.status) && open(d) && (isAdmin() || state.warehouse?.id === d.warehouse_id);

// Red note at the top of a voided slip.
export function voidNote(d) {
  const arc = d.archived_at ? `<p class="note"><b>Archived</b> ${esc(when(d.archived_at))}. This record can't be changed; it is kept for reference.</p>` : "";
  if (d.status !== "voided") return arc;
  return `<p class="note note-bad"><b>VOIDED</b> ${d.voided_at ? "on " + esc(when(d.voided_at)) : ""}. Reason: ${esc(d.void_reason || "")}. The stock of this slip was taken back; it no longer counts in stock or reports.</p>` + arc;
}
// Stamp for prints.
export const voidStamp = (d) => d.status === "voided"
  ? `<div style="border:3px solid #b00;color:#b00;font-weight:bold;font-size:20px;text-align:center;padding:6px;margin:0 0 10px">VOIDED — ${esc(d.void_reason || "")}</div>` : "";

// Edit history panel (corrections and void), newest first.
export async function historyPanel(docId) {
  const { data } = await sb.from("doc_edits").select("*").eq("doc_id", docId).order("at", { ascending: false });
  if (!data?.length) return "";
  return `<section class="panel"><h2>Corrections (${data.filter((x) => x.kind === "edit").length})${data.some((x) => x.kind === "void") ? " · Voided" : ""}</h2>
    <div class="table-wrap"><table><thead><tr><th>When</th><th>By</th><th>What</th><th>Reason</th><th>Changes</th></tr></thead>
    <tbody>${data.map((x) => `<tr><td>${esc(when(x.at))}</td><td>${esc(x.by_name || "")}</td><td>${x.kind === "void" ? '<span class="pill pill-bad">Void</span>' : '<span class="pill pill-gold">Correction</span>'}</td>
      <td>${esc(x.reason)}</td><td>${(x.changes || []).map((c) => esc(c)).join("<br>")}</td></tr>`).join("")}</tbody></table></div></section>`;
}

// Ask for the reason, then void. onDone() runs after it is voided.
export function voidDialog(d, onDone) {
  const dl = dialog(`<h2>Void ${esc(d.doc_type)} ${esc(d.doc_no)}</h2>
    <p>The slip stays on record marked <b>VOIDED</b>. ${d.doc_type === "RR" ? "The items it added to stock are taken out, and the PO quantities go back to waiting for delivery." : "The items it took out go back to stock at their FIFO costs, and RS quantities go back to pending."}
    ${d.doc_type === "RR" ? "If items of this RR were already issued, void those slips first (or correct the difference with an adjustment)." : ""}</p>
    <form id="vf"><label>Reason for voiding *<textarea name="reason" rows="3" required placeholder="e.g. Wrong supplier, duplicate entry"></textarea></label>
    <p class="note note-bad hidden" id="verr"></p>
    <div class="actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-danger" id="vok">Void slip</button></div></form>`);
  $("#vf", dl).addEventListener("submit", async (e) => {
    e.preventDefault();
    const reason = e.target.reason.value.trim();
    const err = $("#verr", dl);
    if (!reason) { err.textContent = "Enter the reason for voiding."; return err.classList.remove("hidden"); }
    $("#vok", dl).disabled = true;
    const { error } = await sb.rpc("void_document", { p_id: d.id, p_reason: reason });
    $("#vok", dl).disabled = false;
    if (error) { err.textContent = errText(error); return err.classList.remove("hidden"); }
    dl.close();
    toast(`${d.doc_type} ${d.doc_no} voided.`);
    onDone?.();
  });
}

const inp = (name, label, v, attrs = "") => `<label>${label}<input name="${name}" value="${esc(v ?? "")}" ${attrs}></label>`;

// Correction dialog. lines: the slip's lines as shown on its page (with id, item fields, qty, etc.).
export function correctDialog(d, lines, onDone) {
  const t = d.doc_type;
  const special = !!d.special;
  const issued = ["WS", "MDR", "TS"].includes(t);
  const linesEditable = t === "RR" || (issued && !special && d.status !== "received");
  const bus = state.settings.businessUnits || [];
  const dests = state.settings.destinations || [];
  let head;
  if (t === "RR") {
    head = `<div class="grid4">${inp("doc_date", "Date received", d.doc_date, `type="date" max="${today()}"`)}${inp("supplier", "Supplier", d.supplier)}
      ${inp("dr_no", "DR no.", d.dr_no)}${inp("si_no", "SI no.", d.si_no)}${inp("plate_no", "Plate #", d.plate_no)}${inp("requestor", "Name of requestor", d.requestor)}
      ${inp("approver", "Approver", d.approver)}${inp("received_by", "Received by", d.received_by)}${inp("inspected_by", "Inspected by", d.inspected_by)}
      ${special ? `<label>Business unit<select name="business_unit">${bus.map((b) => `<option ${b === d.business_unit ? "selected" : ""}>${esc(b)}</option>`).join("")}</select></label>` : ""}
      <label class="span2">Remarks<input name="remarks" value="${esc(d.remarks || "")}"></label></div>`;
  } else if (t === "LP") {
    head = `<div class="grid4">${inp("doc_date", "Date", d.doc_date, `type="date" max="${today()}"`)}${inp("supplier", "Supplier", d.supplier)}${inp("si_no", "SI / OR no.", d.si_no)}
      ${inp("purchased_by", "Purchased by", d.purchased_by)}<label>Project<select name="project_id">${projectOptions(d.project_id)}</select></label>
      <label class="span2">Remarks<input name="remarks" value="${esc(d.remarks || "")}"></label></div>`;
  } else {
    head = `<div class="grid4">${inp("doc_date", "Date", d.doc_date, `type="date" max="${today()}"`)}${inp("doc_time", "Time", (d.doc_time || "").slice(0, 5), 'type="time"')}
      ${d.to_warehouse_id ? "" : inp("issued_to", "Receiving warehouse / department", d.issued_to, `list="corrDest"`) + `<datalist id="corrDest">${dests.map((x) => `<option value="${esc(x)}">`).join("")}</datalist>`}
      <label>Business unit<select name="business_unit"><option value="">—</option>${bus.map((b) => `<option ${b === d.business_unit ? "selected" : ""}>${esc(b)}</option>`).join("")}</select></label>
      <label>Project<select name="project_id">${projectOptions(d.project_id)}</select></label>
      ${special ? inp("from_text", "From", d.from_text) : inp("ref_no", d.ref_type === "RS" ? "RS no." : "Reference no.", d.ref_no)}
      ${inp("plate_no", "Plate #", d.plate_no)}${inp("released_by", "Released by", d.released_by)}${inp("delivered_by", "Delivered by", d.delivered_by)}
      ${inp("received_by", "Received by", d.received_by)}${inp("approved_name", "Approved by", d.approved_name)}
      <label class="span2">Remarks<input name="remarks" value="${esc(d.remarks || "")}"></label></div>`;
  }
  let linesHtml = "";
  if (t === "RR") {
    linesHtml = `<h3>Items</h3><div class="table-wrap"><table id="crl"><thead><tr><th>Code</th><th>Description</th><th class="n">Qty delivered</th><th>Status</th><th class="n">Qty accepted</th><th class="n">Unit price</th><th>Remarks</th></tr></thead>
      <tbody>${lines.map((l) => `<tr data-id="${l.id}"><td>${esc(l.items.code)}</td><td>${esc(l.items.description)}</td>
        <td><input class="dq n" type="number" min="0" step="any" value="${Number(l.qty_delivered ?? l.qty)}"></td>
        <td><select class="st">${RR_STATUSES.map((s) => `<option ${s === (l.receive_status || "Accepted") ? "selected" : ""}>${s}</option>`).join("")}</select></td>
        <td><input class="aq n" type="number" min="0" step="any" value="${Number(l.qty)}"></td>
        <td><input class="uc n" type="number" min="0" step="any" value="${Number(l.unit_cost)}"></td>
        <td><input class="rm" value="${esc(l.remarks || "")}"></td></tr>`).join("")}</tbody></table></div>
      <p class="muted">To take out a wrong line, set it to Rejected. ${special ? "The qty accepted can't go below what was already released." : "Stock and FIFO costs are redone from the corrected lines."}</p>`;
  } else if (issued && special) {
    linesHtml = `<h3>Items</h3><p class="muted">Released Special PO items can't change here (void the slip to undo it); only the remarks.</p>
      <div class="table-wrap"><table id="crs"><thead><tr><th>Code</th><th>Description</th><th class="n">Qty</th><th>Remarks</th></tr></thead>
      <tbody>${lines.map((l) => `<tr data-id="${l.id}"><td>${esc(l.items.code)}</td><td>${esc(l.items.description)}</td><td class="n">${qty(l.qty)}</td><td><input class="rm" value="${esc(l.remarks || "")}"></td></tr>`).join("")}</tbody></table></div>`;
  } else if (issued && d.status === "received") {
    linesHtml = `<p class="note note-warn">This slip was already received at the site, so only the details can be corrected. To change the items, void it and prepare a new one.</p>`;
  } else if (t === "LP") {
    linesHtml = `<p class="muted">Local purchase items can't be corrected; void it and record it again.</p>`;
  }
  const dl = dialog(`<h2>Correct ${esc(t)} ${esc(d.doc_no)}</h2>
    <p class="muted">The number stays. Each correction is kept in the slip's history with the reason.</p>
    <form id="cf" autocomplete="off">${head}${linesHtml}<div id="wsl"></div>
      <label>Reason for the correction *<textarea name="reason" rows="2" required placeholder="e.g. Wrong qty encoded, wrong DR number"></textarea></label>
      <p class="note note-bad hidden" id="cerr"></p>
      <div class="actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-primary" id="cok">Save correction</button></div></form>`, { wide: true });
  let ed = null;
  if (issued && !special && linesEditable) {
    ed = linesEditor({ remarks: true, lines: lines.map((l) => ({ item: l.items, qty: Number(l.qty), remarks: l.remarks, extra: { line_id: l.id, ...(l.rs_line_id ? { hint: "RS line" } : {}) } })) });
    $("#wsl", dl).append(Object.assign(document.createElement("h3"), { textContent: "Items" }), ed.el,
      Object.assign(document.createElement("p"), { className: "muted", textContent: "Stock is put back and taken out again at FIFO costs. RS lines keep their link; quantities can't go over the RS balance." }));
  }
  // Partially Accepted needs a qty; Accepted = delivered; Rejected = 0
  $$("#crl tbody tr", dl).forEach((tr) => {
    const sync = () => { const st = tr.querySelector(".st").value, aq = tr.querySelector(".aq");
      aq.disabled = st !== "Partially Accepted";
      if (st === "Accepted") aq.value = tr.querySelector(".dq").value; if (st === "Rejected") aq.value = 0; };
    tr.querySelector(".st").onchange = sync; tr.querySelector(".dq").oninput = sync; sync();
  });
  const f = $("#cf", dl);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#cerr", dl);
    const fail = (m) => { err.textContent = m; err.classList.remove("hidden"); };
    err.classList.add("hidden");
    const reason = f.reason.value.trim();
    if (!reason) return fail("Enter the reason for the correction.");
    const header = {};
    $$("input[name], select[name]", f).forEach((i) => {
      if (i.name === "reason") return;
      const old = i.name === "doc_time" ? (d.doc_time || "").slice(0, 5) : (d[i.name] ?? "");
      if (String(i.value).trim() !== String(old)) header[i.name] = i.value;
    });
    const p = { doc_id: d.id, reason, header };
    if (t === "RR") {
      p.lines = $$("#crl tbody tr", dl).map((tr) => ({ line_id: tr.dataset.id, qty_delivered: tr.querySelector(".dq").value, status: tr.querySelector(".st").value,
        qty_accepted: tr.querySelector(".aq").value, unit_cost: tr.querySelector(".uc").value, remarks: tr.querySelector(".rm").value }));
      const same = p.lines.every((x) => { const l = lines.find((y) => y.id === x.line_id);
        return Number(x.qty_delivered) === Number(l.qty_delivered ?? l.qty) && x.status === (l.receive_status || "Accepted") && Number(x.qty_accepted) === Number(l.qty)
          && Number(x.unit_cost) === Number(l.unit_cost) && x.remarks.trim() === (l.remarks || ""); });
      if (same) delete p.lines;
    } else if (special && issued) {
      p.lines = $$("#crs tbody tr", dl).map((tr) => ({ line_id: tr.dataset.id, remarks: tr.querySelector(".rm").value }));
      if (p.lines.every((x) => x.remarks.trim() === (lines.find((y) => y.id === x.line_id).remarks || ""))) delete p.lines;
    } else if (ed) {
      let ls;
      try { ls = await ed.get(); } catch (x) { return fail(x.message); }
      const same = ls.length === lines.length && ls.every((x, i) => x.line_id === lines[i].id && x.item_id === lines[i].items.id && Number(x.qty) === Number(lines[i].qty) && (x.remarks || "") === (lines[i].remarks || ""));
      if (!same) p.lines = ls;
    }
    if (!Object.keys(header).length && !p.lines) return fail("Nothing was changed.");
    const btn = $("#cok", dl); btn.disabled = true;
    const { data, error } = await sb.rpc("correct_document", { p });
    btn.disabled = false;
    if (error) return fail(errText(error));
    dl.close();
    toast(`${t} ${d.doc_no} corrected: ${(data || []).length} change${(data || []).length === 1 ? "" : "s"} recorded.`);
    onDone?.();
  });
}

// Status filter for slip lists: Active / Voided / With corrections / All.
export const statusFilterHtml = (v) => `<label>Status<select id="stf">
  ${[["active", "Active"], ["voided", "Voided"], ["edited", "With corrections"], ["", "All"]].map(([k, l]) => `<option value="${k}" ${k === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>`;
export function applyStatusFilter(x, v) {
  if (v === "active") return x.neq("status", "voided");
  if (v === "voided") return x.eq("status", "voided");
  if (v === "edited") return x.gt("edit_count", 0);
  return x;
}
export const editMark = (d) => (d.status === "voided" ? ' <span class="pill pill-bad">Voided</span>' : "") + (d.edit_count > 0 ? ` <span class="pill pill-gold" title="Corrected">Edited ${d.edit_count}×</span>` : "");
