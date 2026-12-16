// Dashboard: a quick look at the warehouse you opened.
import { sb, state, esc, WH_TYPES, isAdmin, canEdit } from "./lib.js";

export async function render(el) {
  const w = state.warehouse;
  const head = (q) => q.select("item_id", { count: "exact", head: true });
  const [itemsAll, racked, minSet, myReq, pendAll, people] = await Promise.all([
    sb.from("items").select("id", { count: "exact", head: true }).eq("status", "active"),
    head(sb.from("item_warehouse")).eq("warehouse_id", w.id).not("location", "is", null).neq("location", ""),
    head(sb.from("item_warehouse")).eq("warehouse_id", w.id).gt("min_stock", 0),
    sb.from("items").select("id", { count: "exact", head: true }).eq("status", "pending").eq("requested_warehouse", w.id),
    isAdmin() ? sb.from("items").select("id", { count: "exact", head: true }).eq("status", "pending") : Promise.resolve({ count: null }),
    sb.from("user_warehouses").select("user_id", { count: "exact", head: true }).eq("warehouse_id", w.id),
  ]);
  const n = (r) => (r.count ?? 0).toLocaleString("en-PH");
  el.innerHTML = `
    <div class="page-head"><div><h1>${esc(w.name)}</h1>
      <p>${esc(WH_TYPES[w.type])} · code <b>${esc(w.code)}</b> · withdrawal slips numbered <b>${esc(w.ws_prefix)}#####</b></p></div></div>
    <div class="stats">
      <a class="stat" href="#/items"><b>${n(itemsAll)}</b><span>Items in the master list (all warehouses)</span></a>
      <a class="stat" href="#/items"><b>${n(racked)}</b><span>Items with a rack / location in ${esc(w.code)}</span></a>
      <a class="stat" href="#/items"><b>${n(minSet)}</b><span>Items with a minimum stock set in ${esc(w.code)}</span></a>
      ${canEdit() || isAdmin() ? `<a class="stat" href="#/requests"><b>${n(myReq)}</b><span>Item requests from ${esc(w.code)} waiting for approval</span></a>` : ""}
      ${isAdmin() ? `<a class="stat" href="#/requests"><b>${n(pendAll)}</b><span>Item requests waiting for you (all warehouses)</span></a>` : ""}
      ${isAdmin() ? `<a class="stat" href="#/users"><b>${n(people)}</b><span>Users assigned to ${esc(w.code)}</span></a>` : ""}
    </div>
    <section class="panel">
      <h2 style="font-size:18px;margin-bottom:8px">Phase 1 early version</h2>
      <p class="muted" style="margin:0">This version covers sign-in with warehouse codes, warehouses, users, and the item master with item requests.
      Stock balances, receiving, withdrawals (CW / PS slips), MDR / TS releases, transfers, counts and reports come in Phase 2 and 3.</p>
    </section>`;
}
