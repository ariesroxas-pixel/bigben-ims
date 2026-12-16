// Warehouses (admins): codes users type after signing in, and each warehouse's slip numbering.
import { sb, state, esc, $, $$, toast, errText, dialog, WH_TYPES } from "./lib.js";

export async function render(el) {
  el.innerHTML = `
    <div class="page-head"><div><h1>Warehouses</h1>
      <p>Each warehouse has a code that users type after signing in. Plants and project sites number their withdrawal slips PS-code-#####.</p></div>
      <div class="actions" style="margin:0"><button class="btn btn-primary" id="add">Add warehouse</button></div></div>
    <section class="panel"><div id="list"><p class="muted">Loading…</p></div></section>`;
  $("#add").onclick = () => edit(null);
  await load();
}

async function load() {
  const [{ data, error }, { data: uw }] = await Promise.all([
    sb.from("warehouses").select("*").order("sort").order("code"),
    sb.from("user_warehouses").select("warehouse_id"),
  ]);
  const box = $("#list");
  if (error) return (box.innerHTML = `<p class="note note-bad">${esc(errText(error))}</p>`);
  const users = {};
  (uw || []).forEach((r) => (users[r.warehouse_id] = (users[r.warehouse_id] || 0) + 1));
  box.innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>Code</th><th>Name</th><th>Type</th><th>Slip numbering</th><th>Item categories</th><th>Address</th><th class="n">Assigned users</th><th>Status</th><th></th></tr></thead>
    <tbody>${data.map((w) => `<tr>
      <td class="code">${esc(w.code)}</td><td>${esc(w.name)}</td><td>${esc(WH_TYPES[w.type])}</td>
      <td style="white-space:nowrap">${esc(w.ws_prefix)}#####</td><td>${esc(catNames(w.item_categories))}</td><td>${esc(w.address || "")}</td><td class="n">${users[w.id] || 0}</td>
      <td>${w.is_active ? '<span class="pill pill-ok">Active</span>' : '<span class="pill pill-bad">Closed</span>'}</td>
      <td class="row-actions"><button class="btn btn-sm" data-edit="${w.id}">Edit</button></td></tr>`).join("")}</tbody></table></div>`;
  $$("[data-edit]", box).forEach((b) => (b.onclick = () => edit(data.find((x) => x.id === b.dataset.edit))));
}

const catNames = (ids) => (ids?.length ? ids.map((id) => state.categories.find((c) => c.id === id)?.name).filter(Boolean).join(", ") : "All");

function edit(w) {
  const d = dialog(`<h2>${w ? "Edit warehouse " + esc(w.code) : "Add warehouse"}</h2>
    <form id="f" class="grid">
      <label>Code (letters, numbers, dashes)<input name="code" value="${esc(w?.code)}" required maxlength="20" pattern="[A-Za-z0-9][A-Za-z0-9\\-]{1,19}" placeholder="e.g. BBC-URC"></label>
      <label>Type<select name="type">${Object.entries(WH_TYPES).map(([k, v]) => `<option value="${k}" ${w?.type === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>
      <label class="span2">Name<input name="name" value="${esc(w?.name)}" required placeholder="e.g. URC Pampanga"></label>
      <label>Withdrawal slip prefix<input name="ws_prefix" value="${esc(w?.ws_prefix)}" required placeholder="PS-URC-"></label>
      <label>Sort order<input name="sort" type="number" value="${w?.sort ?? 100}"></label>
      <label class="span2">Address<input name="address" value="${esc(w?.address)}"></label>
      <fieldset class="span2" style="border:1px solid var(--line);border-radius:10px;padding:10px 14px"><legend style="font-size:13px;padding:0 4px">Item categories this warehouse handles (none ticked = all)</legend>
        ${state.categories.map((c) => `<label class="check" style="display:inline-flex;margin-right:16px"><input type="checkbox" name="cat" value="${c.id}" ${w?.item_categories?.includes(c.id) ? "checked" : ""}> ${esc(c.name)}</label>`).join("")}</fieldset>
      <label class="check span2"><input type="checkbox" name="active" ${w?.is_active === false ? "" : "checked"}> Active (closed warehouses can't be opened)</label>
      ${w ? `<p class="note note-warn span2">Changing the code means users must type the new code. Existing slip numbers are not changed.</p>` : ""}
      <p class="note note-bad hidden span2" id="err"></p>
      <div class="actions span2"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-primary">${w ? "Save" : "Add warehouse"}</button></div>
    </form>`);
  const f = $("#f", d);
  const suggest = () => {
    if (w) return;
    const c = f.code.value.trim().toUpperCase().replace(/^BB[A-Z]-/, "");
    f.ws_prefix.value = f.type.value === "central" ? "CW-" : c ? `PS-${c}-` : "";
  };
  f.code.addEventListener("input", suggest);
  f.type.addEventListener("change", suggest);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const row = { code: f.code.value.trim(), name: f.name.value.trim(), type: f.type.value, ws_prefix: f.ws_prefix.value.trim().toUpperCase(),
      sort: Number(f.sort.value || 100), address: f.address.value.trim() || null, is_active: f.active.checked,
      item_categories: (() => { const c = $$("input[name=cat]:checked", f).map((x) => Number(x.value)); return c.length ? c : null; })() };
    const r = w ? await sb.from("warehouses").update(row).eq("id", w.id) : await sb.from("warehouses").insert(row);
    if (r.error) { const er = $("#err", d); er.textContent = errText(r.error); return er.classList.remove("hidden"); }
    d.close(); toast("Saved."); load();
  });
}
