// Issuing: Withdrawal Slip (WS), Material Delivery Receipt (MDR) and Transfer Slip (TS).
// Prepare -> IM Head / Project Engineer / Plant GM approves -> warehouseman releases (stock out, FIFO) -> print (D19).
import { sb, state, esc, $, $$, qty, money, toast, errText, confirmBox, canEdit, isAdmin, role, today, fmtDate, when,
  projectName, projectOptions, exportXlsx, searchTerm, printForm, dialog, fetchAll } from "./lib.js";
import { linesEditor } from "./lines.js";
import { printMdr, printTs, printWs, slipPreviewHtml } from "./print-forms.js";
import { canVoid, canCorrect, voidNote, historyPanel, voidDialog, correctDialog, editMark } from "./edits.js";

export const TYPES = { WS: "Withdrawal Slip", MDR: "Material Delivery Receipt", TS: "Transfer Slip" };
const LABEL = { for_approval: ["For approval", "pill-warn"], approved: ["Approved, to release", "pill-gold"], posted: ["Released", "pill-ok"],
  in_transit: ["In transit", "pill-warn"], received: ["Received", "pill-ok"], rejected: ["Rejected", "pill-bad"], cancelled: ["Cancelled", "pill-bad"], voided: ["Voided", "pill-bad"] };
export const issuePill = (s) => `<span class="pill ${LABEL[s]?.[1] || ""}">${esc(LABEL[s]?.[0] || s)}</span>`;
const canApprove = () => isAdmin() || (role() === "approver");
let view = { q: "", status: "", type: "", from: "", to: "" };

export async function render(el, [id, sub, rsId] = []) {
  if (id === "new") return form(el, null, sub, rsId);
  if (id && sub === "edit") {
    const { data: x } = await sb.from("documents").select("special").eq("id", id).maybeSingle();
    if (x?.special) { location.hash = "#/special/release/" + id; return; }
    return form(el, id);
  }
  if (id) return detail(el, id);
  return issueItems(el);
}

// Issuance > Issue items: a new WS straight away (MDR / TS one click away), with the RS waiting for withdrawal below.
async function issueItems(el) {
  if (!canEdit()) { location.hash = "#/slips"; return; }
  await form(el, null, "WS");
  if (!el.isConnected) return;
  const rsq = document.createElement("section");
  rsq.className = "panel hidden"; rsq.id = "rsq"; rsq.style.marginTop = "16px";
  el.appendChild(rsq);
  pendingRs(rsq);
}

// Issuance > Withdrawal slips: every WS / MDR / TS of the warehouse (CW layout). View opens the slip as printed.
const monthAgo = () => { const [y, m, d] = today().split("-").map(Number); return new Date(Date.UTC(y, m - 2, Math.min(d, new Date(Date.UTC(y, m - 1, 0)).getUTCDate()))).toISOString().slice(0, 10); };
const hm12 = (t) => (t ? t.slice(0, 5) : "");
export async function renderSlips(el) {
  const w = state.warehouse;
  if (!view.status) view.status = canApprove() && !canEdit() ? "for_approval" : "all";
  if (!view.from) view.from = monthAgo();
  if (!view.to) view.to = today();
  el.innerHTML = `
    <div class="page-head"><div><h1>Issuance</h1></div></div>
    <section class="panel">
      <h2 style="margin:0 0 10px">Withdrawal slips</h2>
      <div class="toolbar">
        <label>Date from<input id="from" type="date" value="${view.from}"></label>
        <label>to<input id="to" type="date" value="${view.to}"></label>
        <label>Status<select id="st">
          <option value="all">All</option><option value="for_approval">For approval</option><option value="done">Released</option>
          <option value="in_transit">In transit</option><option value="rejected">Rejected</option><option value="cancelled">Cancelled</option>
          <option value="voided">Voided</option><option value="edited">With corrections</option></select></label>
        <label>Type<select id="type"><option value="">WS, MDR and TS</option>${Object.keys(TYPES).map((t) => `<option ${view.type === t ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        <label class="grow">Find<input id="q" type="search" placeholder="WS#, RS#, receiving warehouse, business unit, item, received by" value="${esc(view.q)}"></label>
        <button class="btn" id="exp">Export to Excel</button>
      </div>
      <p class="muted" id="wsCount" style="margin:0 0 6px"></p>
      <div id="list"><p class="muted">Loading…</p></div>
    </section>`;
  $("#st").value = view.status;
  let t;
  $("#q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { view.q = e.target.value; load(); }, 300); });
  $("#st").addEventListener("change", (e) => { view.status = e.target.value; load(); });
  $("#type").addEventListener("change", (e) => { view.type = e.target.value; load(); });
  $("#from").onchange = (e) => { view.from = e.target.value; load(); };
  $("#to").onchange = (e) => { view.to = e.target.value; load(); };
  $("#exp").onclick = async () => {
    const { list } = await query();
    const rows = [];
    list.forEach((d) => d.document_lines.forEach((l) => rows.push({ Type: d.doc_type, "Slip no.": d.doc_no, Date: d.doc_date, Time: hm12(d.doc_time),
      Ref: d.ref_no ? `${d.ref_type}# ${d.ref_no}` : "", "Receiving warehouse": d.to_wh ? `${d.to_wh.code} · ${d.to_wh.name}` : d.issued_to || "", "Business unit": d.business_unit || "",
      Project: projectName(d.project_id), Code: l.items?.code, Description: l.items?.description, "U/M": l.items?.uom, Qty: Number(l.qty), "Unit cost": Number(l.unit_cost || 0), Amount: Number(l.amount || 0),
      Remarks: l.remarks || "", Status: (LABEL[d.status]?.[0] || d.status) + (d.edit_count > 0 ? ` (corrected ${d.edit_count}x)` : ""), "Released by": d.released_by || "", "Received by": d.received_by || "" })));
    exportXlsx(`withdrawal-slips-${w.code}-${view.from}-to-${view.to}.xlsx`, "Withdrawal slips", rows);
  };
  await load();
}

async function query() {
  const build = () => {
    let q = sb.from("documents").select("id,doc_type,doc_no,doc_date,doc_time,status,edit_count,issued_to,business_unit,special,project_id,ref_type,ref_no,released_by,received_by,posted_at,to_wh:warehouses!documents_to_warehouse_id_fkey(code,name),document_lines(qty,unit_cost,amount,remarks,items(code,description,uom))")
      .eq("warehouse_id", state.warehouse.id).in("doc_type", ["WS", "MDR", "TS"]).is("archived_at", null).order("doc_date", { ascending: false }).order("created_at", { ascending: false });
    const st = { done: ["posted", "in_transit", "received"] }[view.status];
    if (st) q = q.in("status", st); else if (view.status === "edited") q = q.gt("edit_count", 0); else if (view.status && view.status !== "all") q = q.eq("status", view.status);
    if (view.type) q = q.eq("doc_type", view.type);
    // slips waiting for approval always show, whatever their date
    if (view.status !== "for_approval") { if (view.from) q = q.gte("doc_date", view.from); if (view.to) q = q.lte("doc_date", view.to); }
    return q;
  };
  const data = await fetchAll(build);
  const s = searchTerm(view.q).toLowerCase();
  const list = s ? data.filter((d) => [d.doc_no, d.ref_no, d.issued_to, d.business_unit, d.received_by, d.released_by, d.to_wh?.code, d.to_wh?.name,
    ...d.document_lines.map((l) => `${l.items?.code} ${l.items?.description}`)].some((v) => String(v || "").toLowerCase().includes(s))) : data;
  return { list, all: data.length };
}

async function load() {
  const box = $("#list");
  let r;
  try { r = await query(); } catch (e) { if (box) box.innerHTML = `<p class="note note-bad">${esc(errText(e))}</p>`; return; }
  if (!$("#list")) return;
  const { list, all } = r;
  $("#wsCount").textContent = `${list.length} of ${all} slips from ${fmtDate(view.from)} to ${fmtDate(view.to)}`;
  if (!list.length) { box.innerHTML = `<p class="empty">No slips for these filters.</p>`; return; }
  const out = ["posted", "in_transit", "received", "voided"];
  box.innerHTML = `<div class="table-wrap tall"><table>
    <thead><tr><th>${view.type || "WS"} no.</th><th>Date</th><th>Ref</th><th>Receiving warehouse</th><th class="n">Items</th><th class="n">Amount</th><th>Released by</th><th></th></tr></thead>
    <tbody>${list.map((d) => `<tr>
      <td>${d.doc_type !== "WS" ? `<span class="muted">${d.doc_type}</span> ` : ""}<span class="serial">${esc(d.doc_no)}</span>${d.special ? ` <span class="pill">Special PO</span>` : ""}
        ${d.status !== "posted" ? `<br>${issuePill(d.status)}` : ""}${d.edit_count > 0 ? editMark({ edit_count: d.edit_count }) : ""}</td>
      <td style="white-space:nowrap">${fmtDate(d.doc_date)} ${hm12(d.doc_time)}</td>
      <td style="white-space:nowrap">${d.ref_no ? `${esc(d.ref_type)}# ${esc(d.ref_no)}` : ""}</td>
      <td>${d.to_wh ? `${esc(d.to_wh.code)} · ${esc(d.to_wh.name)}` : esc(d.issued_to || "")}${d.business_unit ? `<br><b>${esc(d.business_unit)}</b>` : ""}</td>
      <td class="n">${d.document_lines.length}</td><td class="n">${out.includes(d.status) ? "₱" + money(d.document_lines.reduce((a, l) => a + Number(l.amount || 0), 0)) : ""}</td>
      <td>${esc(d.released_by || "")}</td>
      <td style="text-align:right"><button class="btn btn-sm" data-view="${d.id}" data-out="${out.includes(d.status) ? 1 : ""}">View</button></td></tr>`).join("")}</tbody></table></div>`;
  $$("[data-view]", box).forEach((b) => (b.onclick = () => (b.dataset.out ? slipModal(b.dataset.view, load) : (location.hash = "#/issue/" + b.dataset.view))));
}

// The released slip as printed, with Void / Edit (correct) / Close / Print (CW "View").
async function loadSlip(id) {
  const [{ data: d, error }, { data: lines }] = await Promise.all([
    sb.from("documents").select("*,wh:warehouses!documents_warehouse_id_fkey(code,name),to_wh:warehouses!documents_to_warehouse_id_fkey(code,name),appr:profiles!documents_approved_by_fkey(full_name),poster:profiles!documents_posted_by_fkey(full_name)").eq("id", id).maybeSingle(),
    sb.from("document_lines").select("id,qty,unit_cost,amount,qty_received,remarks,receive_remarks,src_line_id,rs_line_id,items(id,code,description,uom)").eq("doc_id", id).order("sort"),
  ]);
  if (error || !d) throw new Error(error ? errText(error) : "Slip not found.");
  return { d, lines: lines || [] };
}
export async function slipModal(id, onChange) {
  let s;
  try { s = await loadSlip(id); } catch (e) { return toast(e.message, "bad"); }
  const { d, lines } = s;
  const name = { WS: "withdrawal slip", MDR: "MDR", TS: "transfer slip" }[d.doc_type];
  const dl = dialog(`<iframe class="slip-frame" title="${esc(d.doc_type)} ${esc(d.doc_no)}"></iframe>
    <div class="actions" style="justify-content:space-between">
      <div>${canVoid(d) ? `<button class="btn btn-danger" id="mVoid">Void this ${name}</button> ` : ""}${canCorrect(d) ? `<button class="btn" id="mEdit">Edit</button> ` : ""}<a class="btn" href="#/issue/${d.id}" data-close>Details</a></div>
      <div><button class="btn" data-close>Close</button> <button class="btn btn-primary" id="mPrint">Print ${name}</button></div></div>`, { wide: true });
  const fr = $(".slip-frame", dl);
  fr.srcdoc = slipPreviewHtml(d, lines);
  fr.onload = () => { try { fr.style.height = fr.contentDocument.documentElement.scrollHeight + 4 + "px"; } catch { /* sized by CSS */ } };
  const again = () => { dl.close(); onChange?.(); };
  $("#mPrint", dl).onclick = () => (d.doc_type === "MDR" ? printMdr(d, lines) : d.doc_type === "TS" ? printTs(d, lines) : printWs(d, lines));
  $("#mVoid", dl)?.addEventListener("click", () => { dl.close(); voidDialog(d, () => onChange?.()); });
  $("#mEdit", dl)?.addEventListener("click", () => { dl.close(); correctDialog(d, lines, () => onChange?.()); });
}

// ---------------------------------------------------------------- prepare / edit
// Open RS of this warehouse that still have items to withdraw (D49).
async function openRs(docId = null) {
  const { data } = await sb.rpc("rs_open_for_issue", { p_wh: state.warehouse.id, p_doc: docId });
  return data || [];
}
const rsLabel = (r) => `RS ${r.rs_no} · ${projectName(r.project_id) || "no project"} · ${fmtDate(r.rs_date)} · ${r.lines.filter((l) => Number(l.available) > 0).length} item(s) to withdraw`;

async function pendingRs(box) {
  const rs = await openRs();
  if (!box.isConnected || !rs.length) return;
  box.classList.remove("hidden");
  box.innerHTML = `<h2>RS waiting for withdrawal <span class="pill pill-warn">${rs.length}</span></h2>
    <p class="muted">Every RS encoded in ${esc(state.warehouse.code)} with items not yet on a slip. Make the WS from the RS: its items and project come in by themselves.</p>
    <div class="table-wrap"><table><thead><tr><th>RS no.</th><th>Date</th><th>Project</th><th>Deliver to</th><th class="n">Items to withdraw</th><th></th></tr></thead><tbody>
    ${rs.map((r) => `<tr><td><a href="#/rs/${r.id}">${esc(r.rs_no)}</a></td><td>${fmtDate(r.rs_date)}</td><td>${esc(projectName(r.project_id))}</td>
      <td>${esc(r.delivery_location || "")}</td><td class="n">${r.lines.filter((l) => Number(l.available) > 0).length}</td>
      <td style="text-align:right;white-space:nowrap">${canEdit() ? `<a class="btn btn-primary" href="#/issue/new/WS/${r.id}">Make WS</a> <a class="btn" href="#/issue/new/MDR/${r.id}">MDR</a>` : ""}</td></tr>`).join("")}
    </tbody></table></div>`;
}

async function form(el, id, type = "WS", rsId = null) {
  if (!canEdit()) { el.innerHTML = `<p class="note note-bad">You can't prepare slips.</p>`; return; }
  const w = state.warehouse;
  let d = null, lines = [];
  if (id) {
    const [a, b] = await Promise.all([
      sb.from("documents").select("*").eq("id", id).maybeSingle(),
      sb.from("document_lines").select("qty,remarks,rs_line_id,items(id,code,description,uom)").eq("doc_id", id).order("sort"),
    ]);
    d = a.data; lines = b.data || [];
    if (!d) { el.innerHTML = `<p class="note note-bad">Slip not found.</p>`; return; }
    type = d.doc_type;
  }
  if (!TYPES[type]) type = "WS";
  const { data: next } = id ? { data: d.doc_no } : await sb.rpc("peek_doc_no", { p_wh: w.id, p_type: type });
  const [{ data: whs }, rsList] = await Promise.all([
    sb.from("warehouses").select("id,code,name").eq("is_active", true).neq("id", w.id).order("sort").order("code"),
    openRs(id || null)]);
  const whLabel = (x) => `${x.code} · ${x.name}`;
  const toWh = (whs || []).find((x) => x.id === d?.to_warehouse_id);
  const bus = [...new Set([...(state.settings.businessUnits || []), ...state.projects.map((p) => p.name)])];
  const back = id ? "#/issue/" + id : "#/slips";
  const kinds = id ? "" : `<nav class="tabs">${Object.keys(TYPES).map((t) => `<a href="#/issue/new/${t}" class="${t === type ? "on" : ""}">${TYPES[t]} (${t})</a>`).join("")}</nav>`;
  el.innerHTML = `
    <div class="page-head"><div><h1>Issuance</h1></div></div>${kinds}
    <section class="panel">
      <div class="page-head" style="margin-bottom:6px"><div>${id ? `<p><a href="${back}">← Back to slip</a></p>` : ""}
        <h2 style="margin:0">${id ? "Edit " + type + " " + esc(d.doc_no) : type === "WS" ? "Issue items" : "New " + TYPES[type]}</h2>
        <p class="muted" style="margin:4px 0 0">${id ? "" : `The ${TYPES[type].toLowerCase()} number is assigned when you save. `}Quantities can't exceed what's on hand.</p>
        <p class="muted" style="margin:2px 0 0;font-size:13px">Saved slips go to the IM Head / approver. Once approved, the items go out of stock and the slip can be printed.</p></div>
        <div style="text-align:right"><small class="muted">${esc(TYPES[type])} no.</small><div class="rrno">${esc(next || "")}</div></div></div>
      <form id="f" autocomplete="off">
        <div class="grid4">
          <label>Date *<input name="doc_date" type="date" required max="${today()}" value="${esc(d?.doc_date || today())}"></label>
          <label>Time<input name="doc_time" type="time" value="${esc((d?.doc_time || "").slice(0, 5) || new Date(Date.now() + 8 * 3600e3).toISOString().slice(11, 16))}"></label>
          <label class="span2">Issuing warehouse<input value="${esc(w.name)}" readonly></label>
          <label class="span2">Receiving warehouse / department * <small class="muted">who needs the items · <button type="button" class="linkbtn" id="addDest" title="Add what you typed to the list">add to list</button></small>
            <input name="issued_to" list="destList" value="${esc(toWh ? whLabel(toWh) : d?.issued_to || "")}" placeholder="Type or pick from the list">
            <datalist id="destList">${(whs || []).map((x) => `<option value="${esc(whLabel(x))}">Warehouse: stock goes in transit to it</option>`).join("")}${(state.settings.destinations || []).map((x) => `<option value="${esc(x)}">`).join("")}</datalist></label>
          <label class="span2">Business unit / project site <small class="muted">for reporting</small>
            <input name="business_unit" list="buList" value="${esc(d?.business_unit || "")}" placeholder="Type or pick from the list">
            <datalist id="buList">${bus.map((b) => `<option value="${esc(b)}">`).join("")}</datalist></label>
          <label>Ref type<select name="ref_type"><option value="RS">RS no.</option><option value="JO">JO no.</option></select></label>
          <label>Ref no. <small class="muted" id="refHint"></small><input name="ref_no" list="rsNos" value="${esc(d?.ref_no || "")}" placeholder="Type the RS no.">
            <datalist id="rsNos">${rsList.map((r) => `<option value="${esc(r.rs_no)}">${esc(projectName(r.project_id) || r.delivery_location || "")} · ${r.lines.filter((l) => Number(l.available) > 0).length} item(s) to withdraw</option>`).join("")}</datalist></label>
          <label>Plate number<input name="plate_no" value="${esc(d?.plate_no)}" placeholder="If delivered by vehicle"></label>
          <label>Released by<input name="released_by" value="${esc(d?.released_by || state.profile.full_name)}"><small class="muted">Signed-in user; type to change</small></label>
          <label>Delivered by<input name="delivered_by" value="${esc(d?.delivered_by)}"></label>
          <label>Received by<input name="received_by" value="${esc(d?.received_by)}"></label>
          <label>Approved by<input name="approved_name" value="${esc(d?.approved_name ?? state.settings.notedBy ?? "")}"></label>
          <label>Project (charged to)<select name="project_id">${projectOptions(d?.project_id)}</select></label>
          <label class="span2" style="grid-column:1/-1">Remarks<input name="remarks" value="${esc(d?.remarks)}"></label>
        </div>
        <p class="note hidden" id="rsnote"></p>
        <div id="lines" style="margin-top:12px"></div>
        <p class="note note-bad hidden" id="err"></p>
        <div class="actions">${id ? `<a class="btn" href="${back}">Cancel</a>` : `<button type="button" class="btn" id="clear">Clear form</button>`}
          <button class="btn btn-primary">Save and send for approval</button></div>
      </form>
    </section>`;
  const f = $("#f", el), note = $("#rsnote", el);
  f.ref_type.value = d?.ref_type || "RS";
  const syncRef = () => { f.ref_no.placeholder = f.ref_type.value === "RS" ? "Type the RS no." : "JO no. (optional)"; f.ref_no.setAttribute("list", f.ref_type.value === "RS" ? "rsNos" : ""); };
  if (!id && rsId) { const r = rsList.find((x) => x.id === rsId); if (r) f.ref_no.value = r.rs_no; }
  syncRef();
  $("#clear", el)?.addEventListener("click", () => form(el, null, type));
  let ed;
  const mount = (ls) => {
    $("#lines", el).innerHTML = "";
    ed = linesEditor({ remarks: true, onhand: true, lines: ls });
    $("#lines", el).appendChild(ed.el);
  };
  mount(lines.map((l) => ({ item: l.items, qty: l.qty, remarks: l.remarks, extra: { rs_line_id: l.rs_line_id } })));
  $("#addDest", el).onclick = async () => {
    const v = f.issued_to.value.trim();
    if (!v) return toast("Type the warehouse / department first.", "bad");
    if ((whs || []).some((x) => whLabel(x) === v)) return toast("That is a warehouse; it is already in the list.");
    const { data: list, error } = await sb.rpc("add_destination", { p_name: v });
    if (error) return toast(errText(error), "bad");
    state.settings.destinations = list;
    $("#destList", el).innerHTML = (whs || []).map((x) => `<option value="${esc(whLabel(x))}">`).join("") + list.map((x) => `<option value="${esc(x)}">`).join("");
    f.issued_to.value = v.toUpperCase().replace(/\s+/g, " ");
    toast(`${f.issued_to.value} is in the list.`);
  };

  const firstRef = (d?.ref_no || "").toUpperCase();
  let loaded = "";
  async function loadRs() {
    const v = f.ref_no.value.trim();
    if (f.ref_type.value !== "RS") { note.className = "note hidden"; return; }
    if (v.toUpperCase() === loaded) return;
    loaded = v.toUpperCase();
    note.className = "note hidden";
    if (!v) { if (!id) mount([]); return; }
    const { data: r } = await sb.from("requisitions").select("id,rs_no,project_id,delivery_location,picked_up_by,requested_by,is_cancelled").eq("warehouse_id", w.id).ilike("rs_no", v).maybeSingle();
    if (!el.isConnected || f.ref_no.value.trim().toUpperCase() !== loaded) return;
    if (!r || r.is_cancelled) { note.textContent = `RS ${v} is not encoded in ${w.code}${r ? " (cancelled)" : ""}. Encode it under Requisitions first, or choose JO for a manual release.`; note.className = "note note-bad"; return; }
    f.ref_no.value = r.rs_no;
    if (r.project_id) f.project_id.value = r.project_id;
    if (!f.business_unit.value && r.project_id) f.business_unit.value = projectName(r.project_id);
    if (!f.received_by.value && r.picked_up_by) f.received_by.value = r.picked_up_by;
    if (!f.issued_to.value && r.delivery_location) {
      const m = (whs || []).find((x) => x.code.toUpperCase() === r.delivery_location.toUpperCase() || x.name.toUpperCase() === r.delivery_location.toUpperCase());
      f.issued_to.value = m ? whLabel(m) : r.delivery_location;
    }
    if (id && r.rs_no.toUpperCase() === firstRef) { note.textContent = `Linked to RS ${r.rs_no}.`; note.className = "note note-ok"; return; }
    const fresh = await openRs(id || null);
    const avail = Object.fromEntries((fresh.find((x) => x.id === r.id)?.lines || []).map((l) => [l.id, Number(l.available)]));
    const { data: ls } = await sb.from("rs_lines").select("id,qty,qty_served,items(id,code,description,uom)").eq("rs_id", r.id).order("sort");
    if (!el.isConnected) return;
    const open = (ls || []).filter((l) => (avail[l.id] ?? 0) > 0);
    mount(open.map((l) => ({ item: l.items, qty: avail[l.id],
      extra: { rs_line_id: l.id, max: avail[l.id], hint: `RS balance ${qty(avail[l.id])}` } })));
    const onSlips = (ls || []).some((l) => Number(l.qty) - Number(l.qty_served) > (avail[l.id] ?? 0));
    note.innerHTML = open.length ? `<b>RS ${esc(r.rs_no)}</b>${r.requested_by ? ` · requested by ${esc(r.requested_by)}` : ""}${r.delivery_location ? ` · deliver to ${esc(r.delivery_location)}` : ""}: ${open.length} item(s) loaded with the quantity still to withdraw${onSlips ? " (quantities already on other slips waiting for approval are left out)" : ""}. Lower a quantity to serve part of it, or remove a line to leave it pending.`
      : `Nothing left to withdraw on RS ${esc(r.rs_no)}: it is served or already on other slips.`;
    note.className = open.length ? "note note-ok" : "note note-bad";
  }
  // the RS loads as soon as a full RS no. is typed (or picked), or when leaving the field
  let rt;
  f.ref_no.addEventListener("input", () => { clearTimeout(rt); const v = f.ref_no.value.trim().toUpperCase(); if (rsList.some((r) => r.rs_no.toUpperCase() === v)) loadRs(); else rt = setTimeout(loadRs, 900); });
  f.ref_no.addEventListener("change", loadRs);
  f.ref_type.addEventListener("change", () => { f.ref_no.value = ""; loaded = ""; syncRef(); note.className = "note hidden"; if (!id) mount([]); });
  if (!id && f.ref_no.value) loadRs(); else loaded = (f.ref_no.value || "").toUpperCase();

  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#err", el);
    err.classList.add("hidden");
    const fail = (m) => { err.textContent = m; err.classList.remove("hidden"); };
    const dest = f.issued_to.value.trim();
    if (!dest) return fail("Type or pick the receiving warehouse / department.");
    const wh = (whs || []).find((x) => whLabel(x).toUpperCase() === dest.toUpperCase() || x.code.toUpperCase() === dest.toUpperCase());
    if (f.ref_type.value === "RS" && !f.ref_no.value.trim()) return fail("Type the RS no., or choose JO for a release without an RS.");
    let ls;
    try { ls = await ed.get(); } catch (x) { return fail(x.message); }
    const btn = f.querySelector(".btn-primary"); btn.disabled = true;
    const { data, error } = await sb.rpc("save_issue", { p: { id: id || null, doc_type: type, warehouse_id: w.id, doc_date: f.doc_date.value,
      to_warehouse_id: wh ? wh.id : null, issued_to: wh ? "" : dest, project_id: f.project_id.value || null,
      ref_type: f.ref_type.value, ref_no: f.ref_no.value.trim(), plate_no: f.plate_no.value, released_by: f.released_by.value,
      delivered_by: f.delivered_by.value, received_by: f.received_by.value, remarks: f.remarks.value,
      doc_time: f.doc_time.value || null, business_unit: f.business_unit.value.trim() || null, approved_name: f.approved_name.value, lines: ls } });
    btn.disabled = false;
    if (error) return fail(errText(error));
    toast(`${type} saved and sent for approval.`);
    location.hash = "#/issue/" + data;
  });
}

// ---------------------------------------------------------------- detail, approve, release, print
async function detail(el, id) {
  const [{ data: d, error }, { data: lines }, { data: disc }] = await Promise.all([
    sb.from("documents").select("*,wh:warehouses!documents_warehouse_id_fkey(code,name),to_wh:warehouses!documents_to_warehouse_id_fkey(code,name),appr:profiles!documents_approved_by_fkey(full_name),poster:profiles!documents_posted_by_fkey(full_name)").eq("id", id).maybeSingle(),
    sb.from("document_lines").select("id,qty,unit_cost,amount,qty_received,remarks,receive_remarks,src_line_id,rs_line_id,items(id,code,description,uom)").eq("doc_id", id).order("sort"),
    sb.from("discrepancies").select("id,status,diff").eq("doc_id", id),
  ]);
  if (error || !d) { el.innerHTML = `<p class="note note-bad">${esc(error ? errText(error) : "Slip not found.")}</p>`; return; }
  const mine = d.warehouse_id === state.warehouse.id;
  if (d.special) {
    const src = lines.map((l) => l.src_line_id).filter(Boolean);
    const { data: sl } = src.length ? await sb.from("special_lines").select("id,po_no,rr_no,doc_id").in("id", src) : { data: [] };
    const m = new Map((sl || []).map((x) => [x.id, x]));
    lines.forEach((l) => { const x = m.get(l.src_line_id); l.po_no = x?.po_no || ""; l.rr_no = x?.rr_no || ""; l.rr_id = x?.doc_id; });
  }
  const released = ["posted", "in_transit", "received", "voided"].includes(d.status) || (d.special && d.status !== "cancelled");
  const recv = d.status === "received";
  const total = lines.reduce((a, l) => a + Number(l.amount || 0), 0);
  el.innerHTML = `
    <div class="page-head"><div><p><a href="#/slips">← Withdrawal slips</a></p><h1>${d.doc_type} ${esc(d.doc_no)} ${issuePill(d.status)}${d.edit_count > 0 ? editMark({ edit_count: d.edit_count }) : ""}</h1>
      <p>${esc(TYPES[d.doc_type])}${d.special ? " releasing <b>Special PO items</b>" : ""} from <b>${esc(d.wh.code)}</b> to <b>${esc(d.to_wh?.code || d.issued_to || d.business_unit || "")}</b></p></div>
      <div class="actions" style="margin:0">
        ${mine && canEdit() && ["for_approval", "approved", "rejected"].includes(d.status) ? `<button class="btn" id="cancel">Cancel slip</button>` : ""}
        ${mine && canEdit() && ["for_approval", "rejected"].includes(d.status) ? `<a class="btn" href="#/issue/${d.id}/edit">Edit</a>` : ""}
        ${d.status === "for_approval" && canApproveHere(d) ? `<button class="btn" id="reject">Reject</button><button class="btn btn-primary" id="approve">Approve</button>` : ""}
        ${d.status === "approved" && mine && canEdit() ? `<button class="btn btn-primary" id="release">Release</button>` : ""}
        ${canCorrect(d) ? `<button class="btn" id="corr">Correct</button>` : ""}${canVoid(d) ? `<button class="btn btn-danger" id="void">Void</button>` : ""}
        ${released || (d.special && d.status !== "cancelled") ? `<button class="btn btn-primary" id="print">Print ${d.doc_type}</button>` : ""}
      </div></div>
    ${voidNote(d)}
    ${d.status === "rejected" ? `<p class="note note-bad"><b>Rejected:</b> ${esc(d.reject_reason || "")}. Edit the slip and save it to send it for approval again.</p>` : ""}
    ${d.status === "in_transit" ? `<p class="note note-warn">In transit since ${when(d.posted_at)}. ${esc(d.to_wh.code)} receives it under Receive from Central with ${d.doc_type}# ${esc(d.doc_no)}.</p>` : ""}
    ${(disc || []).some((x) => x.status === "open") ? `<p class="note note-bad">This slip has open receiving discrepancies. <a href="#/discrepancies">Resolve them</a>.</p>` : ""}
    <section class="panel">
      <div class="detail">
        <div><small>Date</small><b>${fmtDate(d.doc_date)}</b></div>
        <div><small>Ref</small><b>${d.ref_no ? (d.rs_id ? `<a href="#/rs/${d.rs_id}">${esc(d.ref_type)}# ${esc(d.ref_no)}</a>` : `${esc(d.ref_type)}# ${esc(d.ref_no)}`) : "—"}</b></div>
        <div><small>Project</small><b>${esc(projectName(d.project_id) || "—")}</b></div>
        ${d.business_unit ? `<div><small>Business unit</small><b>${esc(d.business_unit)}</b></div>` : ""}
        ${d.doc_time ? `<div><small>Time</small><b>${esc(d.doc_time.slice(0, 5))}</b></div>` : ""}
        ${d.approved_name ? `<div><small>Approved by (on the slip)</small><b>${esc(d.approved_name)}</b></div>` : ""}
        <div><small>Plate #</small><b>${esc(d.plate_no || "—")}</b></div>
        <div><small>Released by</small><b>${esc(d.released_by || "—")}</b></div>
        <div><small>Delivered by</small><b>${esc(d.delivered_by || "—")}</b></div>
        <div><small>Received by</small><b>${esc(d.received_by || "—")}</b></div>
        <div><small>${d.status === "rejected" ? "Rejected by" : "Approved by"}</small><b>${d.approved_at ? `${esc(d.appr?.full_name || "")} · ${when(d.approved_at)}` : "—"}</b></div>
        ${released ? `<div><small>Released</small><b>${esc(d.poster?.full_name || "")} · ${when(d.posted_at)}</b></div>` : ""}
        ${recv ? `<div><small>Received at ${esc(d.to_wh?.code || "")}</small><b>${fmtDate(d.receive_date)}</b></div>` : ""}
        ${d.remarks ? `<div><small>Remarks</small><b>${esc(d.remarks)}</b></div>` : ""}
        ${d.receive_remarks ? `<div><small>Receiving remarks</small><b>${esc(d.receive_remarks)}</b></div>` : ""}
      </div>
      <div class="table-wrap"><table>
        <thead><tr>${d.special ? "<th>PO# / RR</th>" : ""}<th>Code</th><th>Description</th><th>U/M</th><th class="n">Qty</th>${released ? '<th class="n">Unit cost</th><th class="n">Amount</th>' : ""}
          ${recv ? '<th class="n">Received</th><th>Receiving remarks</th>' : ""}<th>Remarks</th></tr></thead>
        <tbody>${lines.map((l) => `<tr>${d.special ? `<td>${esc(l.po_no)}<br><a class="muted" href="#/receiving/${l.rr_id}">${esc(l.rr_no)}</a></td>` : ""}<td class="code">${esc(l.items.code)}</td><td>${esc(l.items.description)}</td><td>${esc(l.items.uom)}</td>
          <td class="n">${qty(l.qty)}</td>${released ? `<td class="n">${money(l.unit_cost)}</td><td class="n">${money(l.amount)}</td>` : ""}
          ${recv ? `<td class="n ${Number(l.qty_received) !== Number(l.qty) ? "bad-text" : ""}"><b>${qty(l.qty_received)}</b></td><td>${esc(l.receive_remarks || "")}</td>` : ""}
          <td>${esc(l.remarks || "")}</td></tr>`).join("")}</tbody>
        ${released ? `<tfoot><tr><td colspan="${d.special ? 6 : 5}" class="n"><b>Total</b></td><td class="n"><b>${money(total)}</b></td><td colspan="${recv ? 3 : 1}"></td></tr></tfoot>` : ""}
      </table></div>
    </section><div id="hist"></div>`;
  historyPanel(d.id).then((h) => { const b = $("#hist", el); if (b) b.innerHTML = h; });
  $("#void")?.addEventListener("click", () => voidDialog(d, () => detail(el, id)));
  $("#corr")?.addEventListener("click", () => correctDialog(d, lines, () => detail(el, id)));
  const act = async (fn, okMsg) => { const { error: e2 } = await fn(); if (e2) return toast(errText(e2), "bad"); toast(okMsg); detail(el, id); };
  $("#approve")?.addEventListener("click", async () => {
    if (!d.special && !(await confirmBox(`Approve ${d.doc_type} ${d.doc_no}?`, `The items go out of ${d.wh.code}'s stock now${d.to_wh ? ` and are in transit to ${d.to_wh.code}` : ""}, and the slip can be printed.`, "Approve"))) return;
    const { error: e2 } = await sb.rpc("decide_issue", { p_id: id, p_approve: true });
    if (e2) return toast(errText(e2), "bad");
    toast(d.special ? `${d.doc_type} approved. The warehouse can release it now.` : `${d.doc_type} ${d.doc_no} approved and released.`);
    if (d.special) return detail(el, id);
    await detail(el, id);
    slipModal(id, () => detail(el, id));
  });
  $("#reject")?.addEventListener("click", () => {
    const dd = dialog(`<h2>Reject ${d.doc_type} ${esc(d.doc_no)}</h2><form id="rf" class="grid"><label class="span2">Reason *<input name="why" required></label>
      <div class="actions span2"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-danger">Reject</button></div></form>`);
    $("#rf", dd).addEventListener("submit", (e) => { e.preventDefault(); dd.close(); act(() => sb.rpc("decide_issue", { p_id: id, p_approve: false, p_reason: $("#rf", dd).why.value }), "Slip rejected."); });
  });
  $("#release")?.addEventListener("click", async () => {
    if (!(await confirmBox(`Release ${d.doc_type} ${d.doc_no}?`, `${d.special ? `The Special PO items are taken off the items waiting in ${d.wh.code}` : `The items go out of ${d.wh.code}'s stock now`}${d.to_wh ? ` and are in transit to ${d.to_wh.code}` : ""}.`, "Release"))) return;
    act(() => sb.rpc("release_issue", { p_id: id }), `${d.doc_type} released.`);
  });
  $("#cancel")?.addEventListener("click", async () => {
    if (!(await confirmBox("Cancel this slip?", `${d.doc_type} ${d.doc_no} will be cancelled. Its number is not reused.`, "Cancel slip"))) return;
    act(() => sb.rpc("cancel_issue", { p_id: id }), "Slip cancelled.");
  });
  $("#print")?.addEventListener("click", () => d.doc_type === "MDR" ? printMdr(d, lines) : d.doc_type === "TS" ? printTs(d, lines) : printWs(d, lines));
}

function canApproveHere(d) {
  if (isAdmin()) return true;
  return role() === "approver" && state.warehouses.some((w) => w.id === d.warehouse_id);
}

export function printIssue(d, lines, total) {
  const table = `<table><thead><tr><th>#</th><th>Code</th><th>Description</th><th>U/M</th><th class="n">Qty</th><th class="n">Unit cost</th><th class="n">Amount</th><th>Remarks</th></tr></thead>
    <tbody>${lines.map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.items.code)}</td><td>${esc(l.items.description)}</td><td>${esc(l.items.uom)}</td>
      <td class="n">${qty(l.qty)}</td><td class="n">${money(l.unit_cost)}</td><td class="n">${money(l.amount)}</td><td>${esc(l.remarks || "")}</td></tr>`).join("")}</tbody>
    <tfoot><tr><td colspan="6" class="n"><b>Total</b></td><td class="n"><b>${money(total)}</b></td><td></td></tr></tfoot></table>`;
  printForm(`${TYPES[d.doc_type]} ${d.doc_no}`, `
    <div class="meta">
      <div><b>${d.doc_type} no.:</b> ${esc(d.doc_no)}</div><div><b>Date:</b> ${fmtDate(d.doc_date)}</div><div><b>From:</b> ${esc(d.wh.code)}</div>
      <div><b>To:</b> ${esc(d.to_wh ? d.to_wh.code + " · " + d.to_wh.name : d.issued_to || "")}</div><div><b>Project:</b> ${esc(projectName(d.project_id))}</div>
      <div><b>Ref:</b> ${d.ref_no ? `${esc(d.ref_type)}# ${esc(d.ref_no)}` : ""}</div><div><b>Plate #:</b> ${esc(d.plate_no || "")}</div>
    </div>${table}
    ${d.remarks ? `<p><b>Remarks:</b> ${esc(d.remarks)}</p>` : ""}
    <div class="sign" style="grid-template-columns:repeat(4,1fr)"><div>Released by<br>${esc(d.released_by || "")}</div><div>Approved by<br>${esc(d.appr?.full_name || "")}</div>
      <div>Delivered by<br>${esc(d.delivered_by || "")}</div><div>Received by<br>${esc(d.received_by || "")}</div></div>`);
}
