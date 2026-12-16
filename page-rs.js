// Requisition Slips: encode the signed RS, then monitor it (pending / partially served / served).
import { sb, state, esc, $, $$, qty, toast, errText, dialog, confirmBox, canEdit, today, fmtDate, statusPill,
  projectName, projectOptions, exportXlsx, searchTerm } from "./lib.js";
import { linesEditor, stockCard } from "./lines.js";

let view = { q: "", status: "open" };

export async function render(el, [id] = []) {
  if (id) return detail(el, id);
  const w = state.warehouse;
  el.innerHTML = `
    <div class="page-head"><div><h1>Requisition Slips (RS)</h1>
      <p>RS served by <b>${esc(w.code)}</b>. Encode each signed RS; its status updates as items are released.</p></div>
      <div class="actions" style="margin:0">${canEdit() ? `<button class="btn btn-primary" id="add">New RS</button>` : ""}</div></div>
    <section class="panel">
      <div class="toolbar">
        <label class="grow">Find<input id="q" type="search" placeholder="RS number, requested by or purpose" value="${esc(view.q)}"></label>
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
  $("#add")?.addEventListener("click", () => editRs(null));
  $("#exp").onclick = async () => {
    const data = await query();
    exportXlsx(`rs-${w.code}.xlsx`, "RS", data.map((r) => ({ "RS no.": r.rs_no, Date: r.rs_date, "Charge to": projectName(r.project_id),
      "Requested by": r.requested_by, Purpose: r.purpose, Lines: r.lines, "Qty requested": r.qty, "Qty served": r.served, Status: r.status })));
  };
  await load();
}

async function query() {
  let q = sb.from("rs_summary").select("*").eq("warehouse_id", state.warehouse.id).order("rs_date", { ascending: false }).order("created_at", { ascending: false }).limit(500);
  if (view.status === "open") q = q.in("status", ["pending", "partial"]);
  else if (view.status) q = q.eq("status", view.status);
  const s = searchTerm(view.q);
  if (s) q = q.or(`rs_no.ilike.%${s}%,requested_by.ilike.%${s}%,purpose.ilike.%${s}%`);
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
    <thead><tr><th>RS no.</th><th>Date</th><th>Charge to</th><th>Requested by</th><th>Purpose</th><th class="n">Items</th><th class="n">Served</th><th>Status</th></tr></thead>
    <tbody>${data.map((r) => `<tr class="clickable" data-id="${r.id}">
      <td class="code">${esc(r.rs_no)}</td><td>${fmtDate(r.rs_date)}</td><td>${esc(projectName(r.project_id))}</td>
      <td>${esc(r.requested_by || "")}</td><td>${esc(r.purpose || "")}</td><td class="n">${r.lines}</td>
      <td class="n">${qty(r.served)} / ${qty(r.qty)}</td><td>${statusPill(r.status)}</td></tr>`).join("")}</tbody></table></div>`;
  $$("tr[data-id]", box).forEach((tr) => (tr.onclick = () => (location.hash = "#/rs/" + tr.dataset.id)));
}

async function detail(el, id) {
  const [{ data: r, error }, { data: lines }] = await Promise.all([
    sb.from("rs_summary").select("*").eq("id", id).maybeSingle(),
    sb.from("rs_lines").select("id,qty,qty_served,remarks,item_id,items(id,code,description,uom)").eq("rs_id", id).order("sort"),
  ]);
  if (error || !r) { el.innerHTML = `<p class="note note-bad">${esc(error ? errText(error) : "RS not found.")}</p>`; return; }
  const w = state.warehouse;
  const { data: soh } = await sb.from("stock_on_hand").select("item_id,qty").eq("warehouse_id", r.warehouse_id).in("item_id", lines.map((l) => l.item_id));
  const onhand = new Map((soh || []).map((s) => [s.item_id, Number(s.qty)]));
  const { data: pos } = await sb.from("po_lines").select("qty,qty_received,rs_line_id,purchase_orders(id,po_no)").in("rs_line_id", lines.map((l) => l.id));
  const ordered = {};
  (pos || []).forEach((p) => ((ordered[p.rs_line_id] ||= []).push(p)));
  const editable = canEdit() && r.warehouse_id === w.id && r.status === "pending";

  el.innerHTML = `
    <div class="page-head"><div><p><a href="#/rs">← All RS</a></p><h1>RS ${esc(r.rs_no)} ${statusPill(r.status)}</h1></div>
      <div class="actions" style="margin:0">
        ${editable ? `<button class="btn" id="cancel">Cancel RS</button><button class="btn" id="edit">Edit</button>` : ""}
        ${canEdit() && r.status !== "cancelled" && r.status !== "served" ? `<a class="btn btn-primary" href="#/po/new/${r.id}">Make PO from this RS</a>` : ""}
      </div></div>
    <section class="panel">
      <div class="detail">
        <div><small>RS date</small><b>${fmtDate(r.rs_date)}</b></div>
        <div><small>Charge to</small><b>${esc(projectName(r.project_id) || "—")}</b></div>
        <div><small>Requested by</small><b>${esc(r.requested_by || "—")}</b></div>
        <div><small>Purpose</small><b>${esc(r.purpose || "—")}</b></div>
        ${r.remarks ? `<div><small>Remarks</small><b>${esc(r.remarks)}</b></div>` : ""}
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Code</th><th>Description</th><th>U/M</th><th class="n">Requested</th><th class="n">Served</th><th class="n">Balance</th>
          <th class="n">On hand (${esc(w.code)})</th><th>PO</th><th></th></tr></thead>
        <tbody>${lines.map((l) => {
          const bal = Math.max(0, l.qty - l.qty_served);
          const oh = onhand.get(l.item_id) || 0;
          return `<tr><td class="code">${esc(l.items.code)}</td><td>${esc(l.items.description)}${l.remarks ? `<br><small class="muted">${esc(l.remarks)}</small>` : ""}</td>
            <td>${esc(l.items.uom)}</td><td class="n">${qty(l.qty)}</td><td class="n">${qty(l.qty_served)}</td><td class="n"><b>${qty(bal)}</b></td>
            <td class="n">${bal > 0 && oh < bal ? `<span class="bad-text">${qty(oh)}</span>` : qty(oh)}</td>
            <td>${(ordered[l.id] || []).map((p) => `<a href="#/po/${p.purchase_orders.id}">${esc(p.purchase_orders.po_no)}</a>`).join(", ")}</td>
            <td class="row-actions"><button class="btn btn-sm" data-mv="${l.item_id}">Movement</button></td></tr>`;
        }).join("")}</tbody></table></div>
      <p class="muted" style="font-size:13px">Red on-hand quantity: not enough stock to serve the balance. "Movement" shows the item's in and out history for purchasing.</p>
    </section>`;
  $$("[data-mv]", el).forEach((b) => (b.onclick = () => stockCard(lines.find((l) => l.item_id === b.dataset.mv).items, w)));
  $("#edit")?.addEventListener("click", () => editRs(r, lines));
  $("#cancel")?.addEventListener("click", async () => {
    if (!(await confirmBox("Cancel this RS?", `RS ${r.rs_no} will be marked cancelled. This can't be undone.`, "Cancel RS"))) return;
    const { error: e2 } = await sb.rpc("cancel_rs", { p_id: r.id });
    if (e2) return toast(errText(e2), "bad");
    toast("RS cancelled."); render(el, [id]);
  });
}

function editRs(r, lines = []) {
  const d = dialog(`<h2>${r ? "Edit RS " + esc(r.rs_no) : "New Requisition Slip"}</h2>
    <form id="f" class="grid">
      <label>RS number<input name="rs_no" required value="${esc(r?.rs_no)}" placeholder="As written on the signed RS"></label>
      <label>RS date<input name="rs_date" type="date" required value="${esc(r?.rs_date || today())}"></label>
      <label>Charge to (project / unit)<select name="project_id" required>${projectOptions(r?.project_id, { blank: "— choose —" })}</select></label>
      <label>Requested by<input name="requested_by" value="${esc(r?.requested_by)}"></label>
      <label class="span2">Purpose<input name="purpose" value="${esc(r?.purpose)}"></label>
      <div class="span2" id="lines"></div>
      <label class="span2">Remarks<input name="remarks" value="${esc(r?.remarks)}"></label>
      <p class="note note-bad hidden span2" id="err"></p>
      <div class="actions span2"><button type="button" class="btn" data-close>Close</button><button class="btn btn-primary">${r ? "Save" : "Save RS"}</button></div>
    </form>`, { wide: true });
  const ed = linesEditor({ remarks: true, lines: lines.map((l) => ({ item: l.items, qty: l.qty, remarks: l.remarks })) });
  $("#lines", d).appendChild(ed.el);
  const f = $("#f", d);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#err", d);
    let ls;
    try { ls = await ed.get(); } catch (x) { err.textContent = x.message; return err.classList.remove("hidden"); }
    const btn = f.querySelector(".btn-primary"); btn.disabled = true;
    const { data, error } = await sb.rpc("save_rs", { p: {
      id: r?.id || null, warehouse_id: state.warehouse.id, rs_no: f.rs_no.value, rs_date: f.rs_date.value, project_id: f.project_id.value,
      requested_by: f.requested_by.value, purpose: f.purpose.value, remarks: f.remarks.value, lines: ls } });
    btn.disabled = false;
    if (error) {
      err.textContent = /requisitions_warehouse_id_rs_no_key/.test(error.message) ? "This RS number is already encoded." : errText(error);
      return err.classList.remove("hidden");
    }
    d.close(); toast("RS saved.");
    location.hash = "#/rs/" + data;
    if (r) render($("#page"), [data]);
  });
}
