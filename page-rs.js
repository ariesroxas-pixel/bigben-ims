// Requisition Slips: encode the signed RS (same fields as the current Central Warehouse app),
// then monitor it (pending / partially served / served).
import { sb, state, esc, $, $$, qty, toast, errText, confirmBox, canEdit, today, fmtDate, statusPill,
  projectName, exportXlsx, searchTerm } from "./lib.js";
import { linesEditor, stockCard } from "./lines.js";

let view = { q: "", status: "open" };
const PRIORITY = ["Low", "Medium", "High", "Urgent"];
const prioPill = (p) => `<span class="pill ${p === "Urgent" ? "pill-bad" : p === "High" ? "pill-warn" : ""}">${esc(p || "Medium")}</span>`;

export async function render(el, [id, sub] = []) {
  if (id === "new") return form(el, null);
  if (id && sub === "edit") return form(el, id);
  if (id) return detail(el, id);
  const w = state.warehouse;
  el.innerHTML = `
    <div class="page-head"><div><h1>Requisition Slips (RS)</h1>
      <p>RS served by <b>${esc(w.code)}</b>. Encode every RS the warehouse receives; its status updates as items are released.</p></div>
      <div class="actions" style="margin:0">${canEdit() ? `<a class="btn btn-primary" href="#/rs/new">Encode RS</a>` : ""}</div></div>
    <section class="panel">
      <div class="toolbar">
        <label class="grow">Find<input id="q" type="search" placeholder="RS#, WS ref, delivery location or requested by" value="${esc(view.q)}"></label>
        <label>Status<select id="st">
          <option value="open">Pending and partially served</option><option value="pending">Pending</option>
          <option value="partial">Partially served</option><option value="served">Served</option>
          <option value="cancelled">Cancelled</option><option value="">All</option></select></label>
        <button class="btn" id="exp">Export to Excel</button>
      </div>
      <div id="list"><p class="muted">Loading…</p></div>
    </section>`;
  $("#st").value = view.status;
  let t;
  $("#q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { view.q = e.target.value; load(); }, 300); });
  $("#st").addEventListener("change", (e) => { view.status = e.target.value; load(); });
  $("#exp").onclick = async () => {
    const data = await query();
    exportXlsx(`rs-${w.code}.xlsx`, "RS", data.map((r) => ({ "RS#": r.rs_no, "RS date": r.rs_date, "WS ref": r.ws_ref, "Delivery location": r.delivery_location,
      "Date needed": r.date_needed, Priority: r.priority, "Requested by": r.requested_by, "Picked up by": r.picked_up_by, "Encoded by": r.encoded_by,
      Items: r.lines, "Qty requested": Number(r.qty), "Qty served": Number(r.served), Status: r.status, Remarks: r.remarks })));
  };
  await load();
}

async function query() {
  let q = sb.from("rs_summary").select("*").eq("warehouse_id", state.warehouse.id).order("rs_date", { ascending: false }).order("created_at", { ascending: false }).limit(500);
  if (view.status === "open") q = q.in("status", ["pending", "partial"]);
  else if (view.status) q = q.eq("status", view.status);
  const s = searchTerm(view.q);
  if (s) q = q.or(`rs_no.ilike.%${s}%,ws_ref.ilike.%${s}%,delivery_location.ilike.%${s}%,requested_by.ilike.%${s}%`);
  const { data, error } = await q;
  if (error) throw error;
  return data;
}

async function load() {
  const box = $("#list");
  let data;
  try { data = await query(); } catch (e) { box.innerHTML = `<p class="note note-bad">${esc(errText(e))}</p>`; return; }
  if (!$("#list")) return;
  if (!data.length) { box.innerHTML = `<p class="empty">No RS here yet.</p>`; return; }
  box.innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>RS#</th><th>RS date</th><th>Delivery location</th><th>Date needed</th><th>Priority</th><th>Requested by</th><th class="n">Items</th><th class="n">Served</th><th>Status</th></tr></thead>
    <tbody>${data.map((r) => `<tr class="clickable" data-id="${r.id}">
      <td class="code">${esc(r.rs_no)}</td><td>${fmtDate(r.rs_date)}</td><td>${esc(r.delivery_location || projectName(r.project_id))}</td>
      <td>${fmtDate(r.date_needed)}</td><td>${prioPill(r.priority)}</td><td>${esc(r.requested_by || "")}</td><td class="n">${r.lines}</td>
      <td class="n">${qty(r.served)} / ${qty(r.qty)}</td><td>${statusPill(r.status)}</td></tr>`).join("")}</tbody></table></div>`;
  $$("tr[data-id]", box).forEach((tr) => (tr.onclick = () => (location.hash = "#/rs/" + tr.dataset.id)));
}

async function detail(el, id) {
  const [{ data: r, error }, { data: lines }] = await Promise.all([
    sb.from("rs_summary").select("*").eq("id", id).maybeSingle(),
    sb.from("rs_lines").select("id,qty,qty_served,prior_qty,prior_ws_no,prior_date,remarks,item_id,items(id,code,description,uom)").eq("rs_id", id).order("sort"),
  ]);
  if (error || !r) { el.innerHTML = `<p class="note note-bad">${esc(error ? errText(error) : "RS not found.")}</p>`; return; }
  const w = state.warehouse;
  const { data: soh } = await sb.from("stock_on_hand").select("item_id,qty").eq("warehouse_id", r.warehouse_id).in("item_id", lines.map((l) => l.item_id));
  const onhand = new Map((soh || []).map((s) => [s.item_id, Number(s.qty)]));
  const { data: pos } = await sb.from("po_lines").select("rs_line_id,purchase_orders(id,po_no)").in("rs_line_id", lines.map((l) => l.id));
  const ordered = {};
  (pos || []).forEach((p) => ((ordered[p.rs_line_id] ||= []).push(p)));
  const released = lines.some((l) => Number(l.qty_served) > Number(l.prior_qty));
  const editable = canEdit() && r.warehouse_id === w.id && r.status !== "cancelled" && !released && !(pos || []).length;
  const f = (label, v) => `<div><small>${label}</small><b>${v || "—"}</b></div>`;

  el.innerHTML = `
    <div class="page-head"><div><p><a href="#/rs">← All RS</a></p><h1>RS ${esc(r.rs_no)} ${statusPill(r.status)}</h1></div>
      <div class="actions" style="margin:0">
        ${editable ? `<button class="btn" id="cancel">Cancel RS</button><a class="btn" href="#/rs/${r.id}/edit">Edit</a>` : ""}
        ${canEdit() && r.status !== "cancelled" && r.status !== "served" ? `<a class="btn btn-primary" href="#/po/new/${r.id}">Make PO from this RS</a>` : ""}
      </div></div>
    <section class="panel">
      <div class="detail">
        ${f("RS date", fmtDate(r.rs_date))}${f("WS / Work Order #", esc(r.ws_ref))}${f("Delivery location", esc(r.delivery_location))}
        ${f("Date needed", fmtDate(r.date_needed))}${f("Priority", prioPill(r.priority))}${f("Requested by", esc(r.requested_by))}
        ${f("Picked up by", esc(r.picked_up_by))}${f("Encoded by", esc(r.encoded_by))}${r.remarks ? f("Remarks", esc(r.remarks)) : ""}
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Code</th><th>Description</th><th>U/M</th><th class="n">Requested</th><th class="n">Served</th><th class="n">Balance</th>
          <th class="n">On hand (${esc(w.code)})</th><th>Issued before encoding</th><th>PO</th><th></th></tr></thead>
        <tbody>${lines.map((l) => {
          const bal = Math.max(0, l.qty - l.qty_served);
          const oh = onhand.get(l.item_id) || 0;
          return `<tr><td class="code">${esc(l.items.code)}</td><td>${esc(l.items.description)}${l.remarks ? `<br><small class="muted">${esc(l.remarks)}</small>` : ""}</td>
            <td>${esc(l.items.uom)}</td><td class="n">${qty(l.qty)}</td><td class="n">${qty(l.qty_served)}</td><td class="n"><b>${qty(bal)}</b></td>
            <td class="n">${bal > 0 && oh < bal ? `<span class="bad-text">${qty(oh)}</span>` : qty(oh)}</td>
            <td>${Number(l.prior_qty) > 0 ? `${qty(l.prior_qty)}${l.prior_ws_no ? ` · WS ${esc(l.prior_ws_no)}` : ""} · ${fmtDate(l.prior_date)}` : ""}</td>
            <td>${(ordered[l.id] || []).map((p) => `<a href="#/po/${p.purchase_orders.id}">${esc(p.purchase_orders.po_no)}</a>`).join(", ")}</td>
            <td class="row-actions"><button class="btn btn-sm" data-mv="${l.item_id}">Movement</button></td></tr>`;
        }).join("")}</tbody></table></div>
      <p class="muted" style="font-size:13px">Red on-hand quantity: not enough stock to serve the balance. "Movement" shows the item's in and out history for purchasing.</p>
    </section>`;
  $$("[data-mv]", el).forEach((b) => (b.onclick = () => stockCard(lines.find((l) => l.item_id === b.dataset.mv).items, w)));
  $("#cancel")?.addEventListener("click", async () => {
    if (!(await confirmBox("Cancel this RS?", `RS ${r.rs_no} will be marked cancelled. This can't be undone.`, "Cancel RS"))) return;
    const { error: e2 } = await sb.rpc("cancel_rs", { p_id: r.id });
    if (e2) return toast(errText(e2), "bad");
    toast("RS cancelled."); render(el, [id]);
  });
}

// Delivery location: type freely, or pick a project / business unit (then the RS is charged to it).
const projectFor = (text) => {
  const t = String(text || "").trim().toLowerCase();
  return state.projects.find((p) => p.name.toLowerCase() === t || p.code.toLowerCase() === t);
};

async function form(el, id) {
  if (!canEdit()) { el.innerHTML = `<p class="note note-bad">You can't encode RS.</p>`; return; }
  let r = null, lines = [];
  if (id) {
    const [a, b] = await Promise.all([
      sb.from("requisitions").select("*").eq("id", id).maybeSingle(),
      sb.from("rs_lines").select("qty,remarks,prior_qty,prior_ws_no,prior_date,items(id,code,description,uom,unit_cost)").eq("rs_id", id).order("sort"),
    ]);
    r = a.data; lines = b.data || [];
    if (!r) { el.innerHTML = `<p class="note note-bad">RS not found.</p>`; return; }
  }
  el.innerHTML = `
    <div class="page-head"><div><p><a href="${id ? "#/rs/" + id : "#/rs"}">← ${id ? "Back to RS" : "All RS"}</a></p>
      <h1>${id ? "Edit RS " + esc(r.rs_no) : "Encode requisition slip"}</h1>
      <p>Encode every RS the warehouse receives. When issuing, typing the RS# loads its pending items.</p></div></div>
    <section class="panel">
      <form id="f" class="grid">
        <label>RS#<input name="rs_no" required value="${esc(r?.rs_no)}" placeholder="e.g. 39702"></label>
        <label>RS date *<input name="rs_date" type="date" required value="${esc(r?.rs_date || today())}"></label>
        <label>WS / Work Order #<input name="ws_ref" value="${esc(r?.ws_ref)}" placeholder="e.g. withdrawal slip no."></label>
        <span></span>
        <label class="span2">Delivery location *<input name="delivery_location" required list="dlList" value="${esc(r?.delivery_location)}" placeholder="e.g. Batching Plant">
          <datalist id="dlList">${state.projects.filter((p) => p.is_active).map((p) => `<option value="${esc(p.name)}"></option>`).join("")}</datalist></label>
        <label>Date needed *<input name="date_needed" type="date" required value="${esc(r?.date_needed || today())}"></label>
        <label>Priority<select name="priority">${PRIORITY.map((p) => `<option ${p === (r?.priority || "Medium") ? "selected" : ""}>${p}</option>`).join("")}</select></label>
        <label>Requested by<input name="requested_by" value="${esc(r?.requested_by)}" placeholder="Requestor name"></label>
        <label>Picked up by<input name="picked_up_by" value="${esc(r?.picked_up_by)}" placeholder="Name of person picking up"></label>
        <label>Encoded by *<input name="encoded_by" required value="${esc(r?.encoded_by || state.profile.full_name)}"></label>
        <span></span>
        <label class="span2">Remarks<textarea name="remarks" rows="2" placeholder="Additional notes…">${esc(r?.remarks || "")}</textarea></label>
        <div class="span2">
          <h2 style="font-size:16px;margin:8px 0 2px">Item lines</h2>
          <p class="muted" style="font-size:13px;margin:0 0 8px">Pick from the item list so issuing can load it. Fill WS# / Served only for items already issued before this RS was encoded.</p>
          <div id="lines"></div>
        </div>
        <p class="note note-bad hidden span2" id="err"></p>
        <div class="actions span2"><a class="btn" href="${id ? "#/rs/" + id : "#/rs"}">Cancel</a>
          ${id ? "" : `<button type="button" class="btn" id="clear">Clear form</button>`}
          <button class="btn btn-primary">Save requisition slip</button></div>
      </form>
    </section>`;
  const ed = linesEditor({ remarks: true, prior: true,
    lines: lines.map((l) => ({ item: l.items, qty: l.qty, remarks: l.remarks, prior_qty: l.prior_qty, prior_ws_no: l.prior_ws_no, prior_date: l.prior_date })) });
  $("#lines").appendChild(ed.el);
  $("#clear")?.addEventListener("click", () => form(el, null));
  const f = $("#f");
  if (!id) f.rs_no.focus();
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#err");
    err.classList.add("hidden");
    let ls;
    try { ls = await ed.get(); } catch (x) { err.textContent = x.message; return err.classList.remove("hidden"); }
    const btn = f.querySelector(".btn-primary"); btn.disabled = true;
    const { data, error } = await sb.rpc("save_rs", { p: {
      id: id || null, warehouse_id: state.warehouse.id, rs_no: f.rs_no.value, rs_date: f.rs_date.value, ws_ref: f.ws_ref.value,
      delivery_location: f.delivery_location.value, project_id: projectFor(f.delivery_location.value)?.id || null,
      date_needed: f.date_needed.value, priority: f.priority.value, requested_by: f.requested_by.value, picked_up_by: f.picked_up_by.value,
      encoded_by: f.encoded_by.value, remarks: f.remarks.value, lines: ls } });
    btn.disabled = false;
    if (error) {
      err.textContent = /requisitions_warehouse_id_rs_no_key/.test(error.message) ? "This RS# is already encoded in this warehouse." : errText(error);
      return err.classList.remove("hidden");
    }
    toast("Requisition slip saved.");
    location.hash = "#/rs/" + data;
  });
}
