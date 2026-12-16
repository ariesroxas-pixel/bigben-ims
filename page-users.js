// Users (admins): accounts, access level, position and assigned warehouses.
import { sb, state, esc, $, $$, toast, errText, dialog, confirmBox, ROLES, tempPassword } from "./lib.js";

let whs = [];

export async function render(el) {
  el.innerHTML = `
    <div class="page-head"><div><h1>Users</h1>
      <p>Warehousemen and approvers only open their assigned warehouses. Users with "All warehouses" can open any warehouse code.</p></div>
      <div class="actions" style="margin:0"><button class="btn btn-primary" id="add">Add user</button></div></div>
    <section class="panel"><div id="list"><p class="muted">Loading…</p></div></section>
    <section class="panel"><h2 style="font-size:18px;margin-bottom:10px">Access levels</h2>
      <div class="table-wrap"><table><tbody>${Object.values(ROLES).map((r) => `<tr><td style="width:160px"><b>${esc(r.label)}</b></td><td>${esc(r.desc)}</td></tr>`).join("")}</tbody></table></div></section>`;
  $("#add").onclick = () => edit(null);
  await load();
}

async function load() {
  const [p, uw, w] = await Promise.all([
    sb.from("profiles").select("*").order("full_name"),
    sb.from("user_warehouses").select("*"),
    sb.from("warehouses").select("id,code,name,is_active").order("sort").order("code"),
  ]);
  whs = w.data || [];
  const box = $("#list");
  if (p.error) return (box.innerHTML = `<p class="note note-bad">${esc(errText(p.error))}</p>`);
  const code = Object.fromEntries(whs.map((x) => [x.id, x.code]));
  const assigned = {};
  (uw.data || []).forEach((r) => (assigned[r.user_id] ||= []).push(r.warehouse_id));
  const rows = p.data.map((u) => ({ ...u, wh: assigned[u.id] || [] }));
  box.innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>Name</th><th>Username</th><th>Position</th><th>Access</th><th>Warehouses</th><th>Status</th><th></th></tr></thead>
    <tbody>${rows.map((u) => `<tr>
      <td><b>${esc(u.full_name)}</b>${u.id === state.user.id ? ' <span class="muted">(you)</span>' : ""}</td>
      <td>${esc(u.username)}</td><td>${esc(u.position || "")}</td><td>${esc(ROLES[u.role].label)}</td>
      <td>${u.all_warehouses ? '<span class="pill pill-gold">All warehouses</span>' : u.wh.map((id) => `<span class="pill">${esc(code[id] || "?")}</span>`).join(" ") || '<span class="muted">None</span>'}</td>
      <td>${!u.is_active ? '<span class="pill pill-bad">Deactivated</span>' : u.must_change_password ? '<span class="pill pill-warn">Temporary password</span>' : '<span class="pill pill-ok">Active</span>'}</td>
      <td class="row-actions"><button class="btn btn-sm" data-edit="${u.id}">Edit</button>
        ${u.id === state.user.id ? "" : `<button class="btn btn-sm" data-reset="${u.id}">Reset password</button>
        <button class="btn btn-sm ${u.is_active ? "btn-danger" : ""}" data-act="${u.id}">${u.is_active ? "Deactivate" : "Reactivate"}</button>`}</td>
    </tr>`).join("")}</tbody></table></div>`;
  $$("[data-edit]", box).forEach((b) => (b.onclick = () => edit(rows.find((x) => x.id === b.dataset.edit))));
  $$("[data-reset]", box).forEach((b) => (b.onclick = () => reset(rows.find((x) => x.id === b.dataset.reset))));
  $$("[data-act]", box).forEach((b) => (b.onclick = () => toggle(rows.find((x) => x.id === b.dataset.act))));
}

function edit(u) {
  const self = u && u.id === state.user.id;
  const d = dialog(`<h2>${u ? "Edit " + esc(u.full_name) : "Add user"}</h2>
    <form id="f" class="grid">
      <label class="span2">Full name<input name="full_name" value="${esc(u?.full_name)}" required></label>
      <label>Username<input name="username" value="${esc(u?.username)}" ${u ? "readonly" : "required"} pattern="[A-Za-z0-9._\\-]{3,30}" autocapitalize="none" spellcheck="false" placeholder="e.g. jdelacruz"></label>
      <label>Position<input name="position" value="${esc(u?.position)}" placeholder="e.g. Warehouseman, Project Engineer"></label>
      <label class="span2">Access<select name="role" ${self ? "disabled" : ""}>${Object.entries(ROLES).map(([k, r]) => `<option value="${k}" ${(u?.role || "warehouseman") === k ? "selected" : ""}>${esc(r.label)}: ${esc(r.desc)}</option>`).join("")}</select></label>
      <label class="check span2"><input type="checkbox" name="all" ${u?.all_warehouses ? "checked" : ""}> All warehouses (Central Warehouse staff and officers)</label>
      <div class="span2" id="whBox"><p style="margin:0 0 6px;font-weight:600;font-size:14px;color:var(--ink-2)">Assigned warehouses</p>
        <div class="whlist">${whs.map((w) => `<label class="check"><input type="checkbox" name="wh" value="${w.id}" ${u?.wh.includes(w.id) ? "checked" : ""}> <b>${esc(w.code)}</b> ${esc(w.name)}</label>`).join("")}</div></div>
      ${u ? "" : `<p class="note span2">A temporary password is created for you to give to the person. They choose their own password on first sign-in.</p>`}
      <p class="note note-bad hidden span2" id="err"></p>
      <div class="actions span2"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-primary">${u ? "Save changes" : "Add user"}</button></div>
    </form>`, { wide: true });
  const f = $("#f", d);
  const sync = () => $("#whBox", d).classList.toggle("hidden", f.all.checked);
  f.all.addEventListener("change", sync); sync();
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = (m) => { const x = $("#err", d); x.textContent = m; x.classList.remove("hidden"); };
    const wh = f.all.checked ? [] : $$('input[name="wh"]:checked', f).map((x) => x.value);
    if (!f.all.checked && !wh.length) return err("Pick at least one warehouse, or tick All warehouses.");
    if (!u) {
      const pw = tempPassword();
      const { error } = await sb.rpc("admin_create_user", {
        p_username: f.username.value.trim().toLowerCase(), p_full_name: f.full_name.value.trim(), p_position: f.position.value.trim(),
        p_role: f.role.value, p_all: f.all.checked, p_warehouses: wh, p_password: pw,
      });
      if (error) return err(errText(error));
      d.close(); load();
      return showPassword(f.full_name.value.trim(), f.username.value.trim().toLowerCase(), pw);
    }
    const r1 = await sb.from("profiles").update({ full_name: f.full_name.value.trim(), position: f.position.value.trim() || null,
      ...(self ? {} : { role: f.role.value }), all_warehouses: f.all.checked }).eq("id", u.id);
    if (r1.error) return err(errText(r1.error));
    const add = wh.filter((x) => !u.wh.includes(x)), del = u.wh.filter((x) => !wh.includes(x));
    if (del.length) { const r = await sb.from("user_warehouses").delete().eq("user_id", u.id).in("warehouse_id", del); if (r.error) return err(errText(r.error)); }
    if (add.length) { const r = await sb.from("user_warehouses").insert(add.map((w) => ({ user_id: u.id, warehouse_id: w }))); if (r.error) return err(errText(r.error)); }
    d.close(); toast("Saved."); load();
  });
}

function showPassword(name, username, pw) {
  const d = dialog(`<h2>Account ready for ${esc(name)}</h2>
    <p>Give these to ${esc(name)} privately. They must choose their own password the first time they sign in.</p>
    <div class="grid"><label>Username<div class="secret">${esc(username)}</div></label><label>Temporary password<div class="secret">${esc(pw)}</div></label></div>
    <p class="note note-warn">This password is shown only once. If it's lost, use Reset password.</p>
    <div class="actions"><button class="btn" id="cp">Copy</button><button class="btn btn-primary" data-close>Done</button></div>`);
  $("#cp", d).onclick = async () => {
    try { await navigator.clipboard.writeText(`Username: ${username}\nTemporary password: ${pw}`); toast("Copied."); }
    catch (e) { toast("Couldn't copy. Select the text instead.", "bad"); }
  };
}

async function reset(u) {
  if (!(await confirmBox("Reset password?", `${u.full_name} will get a new temporary password and must choose a new one at the next sign-in.`, "Reset password"))) return;
  const pw = tempPassword();
  const { error } = await sb.rpc("admin_reset_password", { p_user: u.id, p_password: pw });
  if (error) return toast(errText(error), "bad");
  load();
  showPassword(u.full_name, u.username, pw);
}

async function toggle(u) {
  const off = u.is_active;
  if (off && !(await confirmBox("Deactivate account?", `${u.full_name} won't be able to sign in. Their past transactions stay in the records.`, "Deactivate"))) return;
  const { error } = await sb.rpc("admin_set_active", { p_user: u.id, p_active: !off });
  if (error) return toast(errText(error), "bad");
  toast(off ? "Account deactivated." : "Account reactivated."); load();
}
