// Projects and business units (admins): where RS, withdrawals and costs are charged to.
import { sb, state, esc, $, $$, toast, errText, dialog } from "./lib.js";

export async function render(el) {
  el.innerHTML = `
    <div class="page-head"><div><h1>Projects &amp; business units</h1>
      <p>Charge-to list for RS, withdrawals and reports. Link a project to its site or plant warehouse if it has one.</p></div>
      <div class="actions" style="margin:0"><button class="btn btn-primary" id="add">Add project</button></div></div>
    <section class="panel"><div id="list"><p class="muted">Loading…</p></div></section>`;
  $("#add").onclick = () => edit(null);
  await load();
}

async function load() {
  const [{ data, error }, { data: whs }] = await Promise.all([
    sb.from("projects").select("*").order("name"),
    sb.from("warehouses").select("id,code"),
  ]);
  const box = $("#list");
  if (error) { box.innerHTML = `<p class="note note-bad">${esc(errText(error))}</p>`; return; }
  state.projects = data;
  const wc = new Map(whs.map((w) => [w.id, w.code]));
  box.innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>Code</th><th>Name</th><th>Warehouse</th><th>Status</th><th></th></tr></thead>
    <tbody>${data.map((p) => `<tr><td class="code">${esc(p.code)}</td><td>${esc(p.name)}</td><td>${esc(wc.get(p.warehouse_id) || "")}</td>
      <td>${p.is_active ? '<span class="pill pill-ok">Active</span>' : '<span class="pill pill-bad">Closed</span>'}</td>
      <td class="row-actions"><button class="btn btn-sm" data-edit="${p.id}">Edit</button></td></tr>`).join("")}</tbody></table></div>`;
  $$("[data-edit]", box).forEach((b) => (b.onclick = () => edit(data.find((x) => x.id === b.dataset.edit), whs)));
  $("#add").onclick = () => edit(null, whs);
}

function edit(p, whs = []) {
  const d = dialog(`<h2>${p ? "Edit " + esc(p.code) : "Add project"}</h2>
    <form id="f" class="grid">
      <label>Code<input name="code" required maxlength="30" pattern="[A-Za-z0-9][A-Za-z0-9\\-]{0,29}" value="${esc(p?.code)}" placeholder="e.g. URC-PAMPANGA"></label>
      <label>Warehouse (optional)<select name="wh"><option value="">— none —</option>
        ${whs.map((w) => `<option value="${w.id}" ${w.id === p?.warehouse_id ? "selected" : ""}>${esc(w.code)}</option>`).join("")}</select></label>
      <label class="span2">Name<input name="name" required value="${esc(p?.name)}"></label>
      <label class="check span2"><input type="checkbox" name="active" ${p?.is_active === false ? "" : "checked"}> Active (closed projects can't be charged)</label>
      <p class="note note-bad hidden span2" id="err"></p>
      <div class="actions span2"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-primary">Save</button></div>
    </form>`);
  const f = $("#f", d);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const row = { code: f.code.value.trim().toUpperCase(), name: f.name.value.trim(), warehouse_id: f.wh.value || null, is_active: f.active.checked };
    const r = p ? await sb.from("projects").update(row).eq("id", p.id) : await sb.from("projects").insert(row);
    if (r.error) { const er = $("#err", d); er.textContent = /projects_code_key/.test(r.error.message) ? "That code already exists." : errText(r.error); return er.classList.remove("hidden"); }
    d.close(); toast("Saved."); load();
  });
}
