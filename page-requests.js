// Item requests: sites propose new items; the IM Head (admin) approves the code and description (D9).
import { sb, state, esc, $, $$, toast, errText, dialog, when, isAdmin, canEdit, searchTerm } from "./lib.js";
import { refreshNav } from "./app.js";

let tab = "pending";

export async function render(el) {
  el.innerHTML = `
    <div class="page-head"><div><h1>Item requests</h1>
      <p>${isAdmin() ? "New items requested by warehouses. Confirm the code and description so they stay aligned with CW codes." :
        "New items you asked for. They can be used once the IM Head approves them."}</p></div>
      <div class="actions" style="margin:0">${canEdit() ? `<button class="btn btn-primary" id="new">Request a new item</button>` : ""}</div></div>
    <section class="panel">
      <div class="toolbar">
        <label>Show<select id="tab">
          <option value="pending">Waiting for approval</option><option value="done">Approved or rejected</option></select></label>
      </div>
      <div id="list"><p class="muted">Loading…</p></div>
    </section>`;
  $("#tab").value = tab;
  $("#tab").onchange = (e) => { tab = e.target.value; load(); };
  $("#new")?.addEventListener("click", () => requestDialog(load));
  await load();
}

async function load() {
  let q = sb.from("items")
    .select("id,code,description,uom,item_type,category_id,request_note,review_note,status,created_at,reviewed_at,categories(name),warehouses:requested_warehouse(code,name),req:profiles!items_requested_by_fkey(full_name),rev:profiles!items_reviewed_by_fkey(full_name),linked:linked_item(code,description)")
    .not("requested_by", "is", null)
    .order("created_at", { ascending: false }).limit(200);
  q = tab === "pending" ? q.eq("status", "pending") : q.neq("status", "pending");
  if (!isAdmin()) q = q.eq("requested_warehouse", state.warehouse.id);
  const { data, error } = await q;
  const box = $("#list");
  if (!box) return;
  if (error) return (box.innerHTML = `<p class="note note-bad">${esc(errText(error))}</p>`);
  if (!data.length) return (box.innerHTML = `<p class="empty">${tab === "pending" ? "No requests waiting." : "Nothing here yet."}</p>`);
  box.innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>Requested</th><th>Warehouse</th><th>Description</th><th>U/M</th><th>Category</th><th>Note</th><th>Result</th><th></th></tr></thead>
    <tbody>${data.map((r) => `<tr>
      <td>${when(r.created_at)}<br><small class="muted">${esc(r.req?.full_name || "")}</small></td>
      <td>${esc(r.warehouses?.code || "")}</td>
      <td>${esc(r.description)}${r.item_type === "tool" ? ' <span class="pill">Tool</span>' : ""}</td>
      <td>${esc(r.uom)}</td><td>${esc(r.categories?.name || "")}</td><td>${esc(r.request_note || "")}</td>
      <td>${result(r)}</td>
      <td class="row-actions">${isAdmin() && r.status === "pending" ? `<button class="btn btn-sm btn-primary" data-review="${r.id}">Review</button>` : ""}</td>
    </tr>`).join("")}</tbody></table></div>`;
  $$("[data-review]", box).forEach((b) => (b.onclick = () => review(data.find((x) => x.id === b.dataset.review))));
}

function result(r) {
  if (r.status === "pending") return '<span class="pill pill-warn">Waiting</span>';
  if (r.status === "active") return `<span class="pill pill-ok">Approved</span> <b>${esc(r.code)}</b>`;
  if (r.linked) return `<span class="pill">Same as existing</span> <b>${esc(r.linked.code)}</b><br><small class="muted">${esc(r.linked.description)}</small>`;
  return `<span class="pill pill-bad">Rejected</span>${r.review_note ? `<br><small>${esc(r.review_note)}</small>` : ""}`;
}

// Used here and from the Item master page.
export function requestDialog(after) {
  const w = state.warehouse;
  const d = dialog(`<h2>Request a new item for ${esc(w.code)}</h2>
    <p class="muted" style="margin-top:-6px">Search the item master first. The IM Head assigns the code.</p>
    <form id="f" class="grid">
      <label class="span2">Description<input name="description" required placeholder="e.g. PVC Pipe 1 1/2&quot; x 3m Orange"></label>
      <div class="span2" id="similar"></div>
      <label>Unit of measure<select name="uom">${state.units.map((u) => `<option value="${esc(u.code)}">${esc(u.code)} (${esc(u.name)})</option>`).join("")}</select></label>
      <label>Category<select name="category_id">${state.categories.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("")}</select></label>
      <label>Type<select name="item_type"><option value="consumable">Consumable</option><option value="tool">Tool</option></select></label>
      <label>Note for the IM Head<input name="note" placeholder="e.g. bought by local purchase"></label>
      <p class="note note-bad hidden span2" id="err"></p>
      <div class="actions span2"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-primary">Send request</button></div>
    </form>`);
  const f = $("#f", d);
  f.uom.value = "pcs";
  let t;
  f.description.addEventListener("input", () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const s = searchTerm(f.description.value).split(/\s+/).filter((x) => x.length > 2).slice(0, 3);
      if (!s.length) return ($("#similar", d).innerHTML = "");
      let q = sb.from("items").select("code,description,uom").eq("status", "active").limit(6);
      s.forEach((word) => (q = q.ilike("description", `%${word}%`)));
      const { data } = await q;
      $("#similar", d).innerHTML = data?.length ? `<p class="note note-warn">Already in the item master? ${data.map((x) => `<br><b>${esc(x.code)}</b> ${esc(x.description)} (${esc(x.uom)})`).join("")}</p>` : "";
    }, 350);
  });
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const r = await sb.from("items").insert({
      description: f.description.value.trim(), uom: f.uom.value, category_id: Number(f.category_id.value), item_type: f.item_type.value,
      request_note: f.note.value.trim() || null, status: "pending", requested_by: state.user.id, requested_warehouse: w.id,
    });
    if (r.error) { const er = $("#err", d); er.textContent = errText(r.error); return er.classList.remove("hidden"); }
    d.close(); toast("Request sent to the IM Head."); after && after(); refreshNav();
  });
}

function review(r) {
  const d = dialog(`<h2>Review item request</h2>
    <p class="muted" style="margin-top:-6px">From ${esc(r.req?.full_name || "")} at ${esc(r.warehouses?.code || "")} · ${when(r.created_at)}${r.request_note ? ` · “${esc(r.request_note)}”` : ""}</p>
    <form id="f" class="grid">
      <label>Item code (CW-aligned)<input name="code" required maxlength="20" style="text-transform:uppercase" placeholder="e.g. MPL13029"></label>
      <label>Type<select name="item_type"><option value="consumable">Consumable</option><option value="tool" ${r.item_type === "tool" ? "selected" : ""}>Tool</option></select></label>
      <label class="span2">Description<input name="description" value="${esc(r.description)}" required></label>
      <label>Category<select name="category_id">${state.categories.map((c) => `<option value="${c.id}" ${c.id === r.category_id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>
      <label>Unit of measure<select name="uom">${state.units.map((u) => `<option value="${esc(u.code)}" ${u.code === r.uom ? "selected" : ""}>${esc(u.code)}</option>`).join("")}</select></label>
      <p class="note note-bad hidden span2" id="err"></p>
      <div class="actions span2"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-primary">Approve with this code</button></div>
    </form>
    <hr style="border:0;border-top:1px solid var(--line);margin:20px 0">
    <h3 style="font-size:16px;margin-bottom:8px">Or: it's the same as an existing item</h3>
    <div class="toolbar"><label class="grow">Existing item code<input id="link" placeholder="e.g. MPL13028" style="text-transform:uppercase"></label>
      <button class="btn" id="linkBtn">Link to existing item</button></div>
    <h3 style="font-size:16px;margin:14px 0 8px">Or: reject it</h3>
    <div class="toolbar"><label class="grow">Reason<input id="why" placeholder="Tell the site why"></label>
      <button class="btn btn-danger" id="rejBtn">Reject</button></div>`);
  const f = $("#f", d), err = (m) => { const e = $("#err", d); e.textContent = m; e.classList.remove("hidden"); };
  const done = (msg) => { d.close(); toast(msg); load(); refreshNav(); };
  const reviewed = { reviewed_by: state.user.id, reviewed_at: new Date().toISOString() };
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const res = await sb.from("items").update({
      code: f.code.value.trim().toUpperCase(), description: f.description.value.trim(), item_type: f.item_type.value,
      category_id: Number(f.category_id.value), uom: f.uom.value, status: "active", ...reviewed,
    }).eq("id", r.id);
    if (res.error) return err(errText(res.error));
    done("Approved. The item can now be used by every warehouse.");
  });
  $("#linkBtn", d).onclick = async () => {
    const code = $("#link", d).value.trim().toUpperCase();
    const { data: ex } = await sb.from("items").select("id,code").eq("code", code).eq("status", "active").maybeSingle();
    if (!ex) return toast(`No active item with code ${code}.`, "bad");
    const res = await sb.from("items").update({ status: "rejected", linked_item: ex.id, review_note: `Same as ${ex.code}`, ...reviewed }).eq("id", r.id);
    if (res.error) return toast(errText(res.error), "bad");
    done(`Linked to ${ex.code}. The site will see which item to use.`);
  };
  $("#rejBtn", d).onclick = async () => {
    const why = $("#why", d).value.trim();
    if (!why) return toast("Write a reason for the site.", "bad");
    const res = await sb.from("items").update({ status: "rejected", review_note: why, ...reviewed }).eq("id", r.id);
    if (res.error) return toast(errText(res.error), "bad");
    done("Request rejected.");
  };
}
