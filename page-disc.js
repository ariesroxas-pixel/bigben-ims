// Receiving discrepancies (D7): differences found when a warehouse received a WS / MDR / TS.
// Central Warehouse staff and officers resolve them; every resolution is logged.
import { sb, state, esc, $, $$, qty, toast, errText, isAdmin, role, fmtDate, when, dialog } from "./lib.js";

const RES = {
  return_to_stock: ["Return to sender's stock", "Short: the items did not leave, or came back. Adds the short quantity back to the sending warehouse."],
  write_off: ["Write off (lost / damaged)", "Short: the items are lost or damaged in transit. No stock change."],
  deduct_from_stock: ["Deduct from sender's stock", "Over: more was sent than the slip says. Takes the extra quantity out of the sending warehouse."],
  noted: ["Noted, no stock change", "The slip or the count was corrected some other way."],
};
let view = { status: "open", scope: "from" };

export async function render(el) {
  const w = state.warehouse;
  el.innerHTML = `
    <div class="page-head"><div><h1>Receiving discrepancies</h1>
      <p>Differences between what was sent and what arrived. Central Warehouse staff and officers resolve them.</p></div></div>
    <section class="panel">
      <div class="toolbar">
        <label>Show<select id="scope"><option value="from">Sent by ${esc(w.code)}</option><option value="to">Received by ${esc(w.code)}</option>
          ${isAdmin() || role() === "staff" || role() === "auditor" ? `<option value="all">All warehouses</option>` : ""}</select></label>
        <label>Status<select id="st"><option value="open">Open</option><option value="resolved">Resolved</option><option value="">All</option></select></label>
      </div>
      <div id="list"><p class="muted">Loading…</p></div>
    </section>`;
  $("#st").value = view.status; $("#scope").value = view.scope;
  $("#st").onchange = (e) => { view.status = e.target.value; load(); };
  $("#scope").onchange = (e) => { view.scope = e.target.value; load(); };
  await load();
}

async function load() {
  const w = state.warehouse, box = $("#list");
  let q = sb.from("discrepancies").select(`id,qty_sent,qty_received,diff,note,status,resolution,resolve_note,resolved_at,created_at,
    items(code,description,uom), res:profiles!discrepancies_resolved_by_fkey(full_name),
    doc:documents!inner(id,doc_type,doc_no,doc_date,warehouse_id,to_warehouse_id,wh:warehouses!documents_warehouse_id_fkey(code),to_wh:warehouses!documents_to_warehouse_id_fkey(code))`)
    .order("created_at", { ascending: false }).limit(300);
  if (view.status) q = q.eq("status", view.status);
  if (view.scope === "from") q = q.eq("doc.warehouse_id", w.id);
  else if (view.scope === "to") q = q.eq("doc.to_warehouse_id", w.id);
  const { data, error } = await q;
  if (!$("#list")) return;
  if (error) { box.innerHTML = `<p class="note note-bad">${esc(errText(error))}</p>`; return; }
  if (!data.length) { box.innerHTML = `<p class="empty">No ${view.status || ""} discrepancies.</p>`; return; }
  const canResolve = (x) => isAdmin() || (role() === "staff" && state.warehouses.some((v) => v.id === x.doc.warehouse_id));
  box.innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>Slip</th><th>From → to</th><th>Item</th><th class="n">Sent</th><th class="n">Received</th><th class="n">Difference</th><th>Receiving remark</th><th>Status</th><th></th></tr></thead>
    <tbody>${data.map((x) => `<tr>
      <td style="white-space:nowrap"><a href="#/issue/${x.doc.id}"><span class="muted">${x.doc.doc_type}</span> ${esc(x.doc.doc_no)}</a><br><small class="muted">${fmtDate(x.doc.doc_date)}</small></td>
      <td>${esc(x.doc.wh.code)} → ${esc(x.doc.to_wh?.code || "")}</td>
      <td><b class="code">${esc(x.items.code)}</b> ${esc(x.items.description)}</td>
      <td class="n">${qty(x.qty_sent)}</td><td class="n">${qty(x.qty_received)}</td>
      <td class="n"><b class="${x.diff > 0 ? "bad-text" : ""}">${x.diff > 0 ? `Short ${qty(x.diff)}` : `Over ${qty(-x.diff)}`}</b> ${esc(x.items.uom)}</td>
      <td>${esc(x.note || "")}</td>
      <td>${x.status === "open" ? '<span class="pill pill-warn">Open</span>' : `<span class="pill pill-ok">${esc(RES[x.resolution]?.[0] || "Resolved")}</span><br><small class="muted">${esc(x.res?.full_name || "")} · ${when(x.resolved_at)}${x.resolve_note ? `<br>${esc(x.resolve_note)}` : ""}</small>`}</td>
      <td class="row-actions">${x.status === "open" && canResolve(x) ? `<button class="btn btn-sm btn-primary" data-id="${x.id}">Resolve</button>` : ""}</td></tr>`).join("")}</tbody></table></div>`;
  $$("[data-id]", box).forEach((b) => (b.onclick = () => resolve(data.find((x) => x.id === b.dataset.id))));
}

function resolve(x) {
  const short = x.diff > 0;
  const opts = Object.entries(RES).filter(([k]) => (short ? k !== "deduct_from_stock" : k !== "return_to_stock" && k !== "write_off"));
  const d = dialog(`<h2>Resolve: ${esc(x.items.code)} on ${x.doc.doc_type} ${esc(x.doc.doc_no)}</h2>
    <p class="muted" style="margin-top:-6px">${esc(x.items.description)} · sent ${qty(x.qty_sent)}, received ${qty(x.qty_received)} (${short ? "short" : "over"} ${qty(Math.abs(x.diff))} ${esc(x.items.uom)})</p>
    <form id="f" class="grid">
      <div class="span2">${opts.map(([k, [l, h]], i) => `<label class="check" style="align-items:flex-start;margin-bottom:8px"><input type="radio" name="r" value="${k}" ${i ? "" : "checked"}>
        <span><b>${l}</b><br><small class="muted">${h}</small></span></label>`).join("")}</div>
      <label class="span2">How it was resolved *<input name="note" required placeholder="e.g. Driver returned 2 bags to CW"></label>
      <p class="note note-bad hidden span2" id="err"></p>
      <div class="actions span2"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-primary">Resolve</button></div>
    </form>`);
  const f = $("#f", d);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const { error } = await sb.rpc("resolve_discrepancy", { p_id: x.id, p_resolution: f.r.value, p_note: f.note.value });
    if (error) { const er = $("#err", d); er.textContent = errText(error); return er.classList.remove("hidden"); }
    d.close(); toast("Discrepancy resolved."); load();
  });
}
