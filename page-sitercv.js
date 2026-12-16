// Receive from Central: a plant / site receives a WS, MDR or TS by its number and enters the quantity that arrived (D3, D14).
// Differences become receiving discrepancies for Central to resolve (D7).
import { sb, state, esc, $, $$, qty, toast, errText, canEdit, today, fmtDate, when } from "./lib.js";
import { TYPES, issuePill } from "./page-issue.js";

const SEL = "id,doc_type,doc_no,doc_date,status,posted_at,receive_date,issued_to,received_by,wh:warehouses!documents_warehouse_id_fkey(code)";
const age = (ts) => Math.floor((Date.now() - new Date(ts).getTime()) / 86400000);
const agePill = (ts) => { const n = age(ts); return n >= 3 ? `<span class="pill pill-bad">Overdue · ${n} days</span>` : n >= 1 ? `<span class="pill pill-warn">${n} day${n > 1 ? "s" : ""}</span>` : `<span class="pill">Today</span>`; };

export async function render(el, [id, docId] = []) {
  if (id === "new") return form(el, docId);
  const w = state.warehouse;
  el.innerHTML = `
    <div class="page-head"><div><h1>Receive from Central</h1>
      <p>WS, MDR and TS sent to <b>${esc(w.code)}</b>. Receive each one with its number when it arrives and enter the quantity that actually arrived.</p></div>
      <div class="actions" style="margin:0">${canEdit() ? `<a class="btn btn-primary" href="#/sitercv/new">Receive a WS / MDR / TS</a>` : ""}</div></div>
    <section class="panel"><h2 style="font-size:17px;margin:0 0 10px">On the way (not yet received)</h2><div id="transit"><p class="muted">Loading…</p></div></section>
    <section class="panel"><h2 style="font-size:17px;margin:0 0 10px">Received</h2><div id="done"><p class="muted">Loading…</p></div></section>`;
  const [{ data: tr, error }, { data: done }] = await Promise.all([
    sb.from("documents").select(SEL).eq("to_warehouse_id", w.id).eq("status", "in_transit").order("posted_at"),
    sb.from("documents").select(SEL).eq("to_warehouse_id", w.id).eq("status", "received").order("received_at", { ascending: false }).limit(100),
  ]);
  if (!$("#transit")) return;
  if (error) { $("#transit").innerHTML = `<p class="note note-bad">${esc(errText(error))}</p>`; return; }
  $("#transit").innerHTML = tr.length ? `<div class="table-wrap"><table><thead><tr><th>Slip</th><th>From</th><th>Slip date</th><th>Released</th><th>Waiting</th><th></th></tr></thead>
    <tbody>${tr.map((d) => `<tr><td><span class="muted">${d.doc_type}</span> <b class="code">${esc(d.doc_no)}</b></td><td>${esc(d.wh.code)}</td><td>${fmtDate(d.doc_date)}</td>
      <td>${when(d.posted_at)}</td><td>${agePill(d.posted_at)}</td>
      <td class="row-actions">${canEdit() ? `<a class="btn btn-sm btn-primary" href="#/sitercv/new/${d.id}">Receive</a>` : ""}</td></tr>`).join("")}</tbody></table></div>`
    : `<p class="empty">Nothing on the way.</p>`;
  $("#done").innerHTML = done?.length ? `<div class="table-wrap"><table><thead><tr><th>Slip</th><th>From</th><th>Date received</th><th>Received by</th><th></th></tr></thead>
    <tbody>${done.map((d) => `<tr class="clickable" data-id="${d.id}"><td><span class="muted">${d.doc_type}</span> <b class="code">${esc(d.doc_no)}</b></td><td>${esc(d.wh.code)}</td>
      <td>${fmtDate(d.receive_date)}</td><td>${esc(d.received_by || "")}</td><td>${issuePill(d.status)}</td></tr>`).join("")}</tbody></table></div>`
    : `<p class="empty">Nothing received yet.</p>`;
  $$("tr[data-id]", el).forEach((r) => (r.onclick = () => (location.hash = "#/issue/" + r.dataset.id)));
}

async function form(el, docId) {
  if (!canEdit()) { el.innerHTML = `<p class="note note-bad">You can't receive here.</p>`; return; }
  const w = state.warehouse;
  el.innerHTML = `
    <div class="page-head"><div><p><a href="#/sitercv">← Receive from Central</a></p><h1>Receive a WS / MDR / TS</h1>
      <p>Type the slip number. Its items fill in with the quantities sent; enter what actually arrived. Short, over or damaged items are flagged for Central to resolve.</p></div></div>
    <section class="panel">
      <form id="f" autocomplete="off">
        <div class="grid4">
          <label>Slip type<select name="t">${Object.entries(TYPES).map(([k, v]) => `<option value="${k}">${k} · ${v}</option>`).join("")}</select></label>
          <label>Slip no. *<input name="no" required placeholder="e.g. CW-36847"></label>
          <label>Date received *<input name="receive_date" type="date" required value="${today()}"></label>
          <label>Received by<input name="received_by" value="${esc(state.profile.full_name)}"></label>
          <label style="grid-column:1/-1">Remarks<input name="remarks" placeholder="e.g. delivered late, 2 bags wet"></label>
        </div>
        <div id="info"></div>
        <div class="table-wrap" style="margin-top:12px"><table>
          <thead><tr><th>Code</th><th>Description</th><th>U/M</th><th class="n">Qty sent</th><th class="n" style="width:130px">Qty received</th><th>Remarks (short / over / damaged)</th></tr></thead>
          <tbody id="rows"><tr><td colspan="6" class="empty">Type the slip number to load its items.</td></tr></tbody>
        </table></div>
        <p class="note note-bad hidden" id="err"></p>
        <div class="actions"><a class="btn" href="#/sitercv">Cancel</a><button class="btn btn-primary" id="save" disabled>Save receipt</button></div>
      </form>
    </section>`;
  const f = $("#f", el), info = $("#info", el), tb = $("#rows", el);
  let doc = null;
  async function load(where) {
    doc = null; $("#save", el).disabled = true; info.innerHTML = "";
    let q = sb.from("documents").select("id,doc_type,doc_no,doc_date,status,to_warehouse_id,posted_at,received_by,remarks,wh:warehouses!documents_warehouse_id_fkey(code,name)").in("doc_type", ["WS", "MDR", "TS"]);
    q = where.id ? q.eq("id", where.id) : q.eq("doc_type", f.t.value).ilike("doc_no", f.no.value.trim());
    const { data } = await q.limit(5);
    if (!el.isConnected) return;
    const d = (data || []).find((x) => x.to_warehouse_id === w.id) || (data || [])[0];
    const bad = (m) => { info.innerHTML = `<p class="note note-bad">${esc(m)}</p>`; tb.innerHTML = `<tr><td colspan="6" class="empty">Type the slip number to load its items.</td></tr>`; };
    if (!d) return bad(`${f.t.value} ${f.no.value.trim().toUpperCase()} was not found.`);
    if (d.to_warehouse_id !== w.id) return bad(`${d.doc_type} ${d.doc_no} was not sent to ${w.code}.`);
    if (d.status === "received") return bad(`${d.doc_type} ${d.doc_no} was already received.`);
    if (d.status !== "in_transit") return bad(`${d.doc_type} ${d.doc_no} has not been released yet (${d.status.replace("_", " ")}).`);
    f.t.value = d.doc_type; f.no.value = d.doc_no;
    const { data: lines } = await sb.from("document_lines").select("id,qty,remarks,items(code,description,uom)").eq("doc_id", d.id).order("sort");
    doc = d;
    info.innerHTML = `<p class="note note-ok">${d.doc_type} ${esc(d.doc_no)} from <b>${esc(d.wh.code)}</b>, dated ${fmtDate(d.doc_date)}, released ${when(d.posted_at)}.${d.remarks ? ` Remarks: ${esc(d.remarks)}` : ""}</p>`;
    tb.innerHTML = lines.map((l) => `<tr data-line="${l.id}" data-sent="${l.qty}"><td class="code">${esc(l.items.code)}</td><td>${esc(l.items.description)}${l.remarks ? `<br><small class="muted">${esc(l.remarks)}</small>` : ""}</td>
      <td>${esc(l.items.uom)}</td><td class="n">${qty(l.qty)}</td><td><input class="rq n" type="number" min="0" step="any" value="${Number(l.qty)}"></td>
      <td><input class="rm" placeholder="Only if different"></td></tr>`).join("");
    $$("#rows .rq", el).forEach((i) => i.addEventListener("input", () => {
      const tr = i.closest("tr"); tr.classList.toggle("diff", Number(i.value || 0) !== Number(tr.dataset.sent));
    }));
    $("#save", el).disabled = false;
  }
  const same = () => doc && doc.doc_type === f.t.value && doc.doc_no.toUpperCase() === f.no.value.trim().toUpperCase();
  f.no.addEventListener("change", () => f.no.value.trim() && !same() && load({}));
  f.t.addEventListener("change", () => f.no.value.trim() && !same() && load({}));
  if (docId) load({ id: docId }); else f.no.focus();

  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#err", el);
    err.classList.add("hidden");
    if (!doc) return;
    const lines = $$("#rows tr[data-line]", el).map((tr) => ({ line_id: tr.dataset.line, qty_received: Number(tr.querySelector(".rq").value || 0), remarks: tr.querySelector(".rm").value,
      _diff: Number(tr.querySelector(".rq").value || 0) !== Number(tr.dataset.sent) }));
    const diffs = lines.filter((l) => l._diff).length;
    if (lines.some((l) => l._diff && !l.remarks.trim())) { err.textContent = "Write a remark on every line where the quantity received is different (short, over or damaged)."; return err.classList.remove("hidden"); }
    const btn = $("#save", el); btn.disabled = true;
    const { error } = await sb.rpc("receive_transfer", { p: { doc_id: doc.id, receive_date: f.receive_date.value, received_by: f.received_by.value,
      remarks: f.remarks.value, lines: lines.map(({ _diff, ...l }) => l) } });
    btn.disabled = false;
    if (error) { err.textContent = errText(error); return err.classList.remove("hidden"); }
    toast(diffs ? `Received. ${diffs} difference(s) were sent to Central to resolve.` : "Received. The items were added to this warehouse's stock.");
    location.hash = "#/issue/" + doc.id;
  });
}
