// Dashboard (the Central Warehouse app's dashboard, D51): month and category filters, stock value, received / issued,
// need to purchase, by category, received vs issued by day, most issued items, where stock went, latest movements.
import { sb, state, esc, $, $$, money, qty, isAdmin, canEdit, fetchAll, today, fmtDate, monthRange, catName } from "./lib.js";
import { load as loadStock, needToBuy, needDialog } from "./page-stock.js";
import { moveType } from "./lines.js";

const IN = ["RR", "LP"], OUT = ["WS", "MDR"];
let dash = { month: today().slice(0, 7), cat: "" };
const peso = (n) => "₱" + Math.round(Number(n) || 0).toLocaleString("en-PH");

export async function render(el) {
  const w = state.warehouse;
  el.innerHTML = `
    <div class="page-head"><div><h1>${esc(w.name)}</h1>
      <p>Live stock from every receiving report, withdrawal slip, transfer and adjustment in <b>${esc(w.code)}</b>.</p></div>
      <label style="min-width:180px">Month<input type="month" id="month" value="${esc(dash.month)}"></label></div>
    <nav class="tabs" id="cats"></nav>
    <div class="stats" id="kpis"><div class="stat"><span>Loading…</span></div></div>
    <div id="todo"></div>
    <section class="panel"><div class="panel-head"><h2>By category</h2><span class="muted" id="catMonth"></span></div><div class="catcards" id="catCards"></div></section>
    <div class="dash-grid">
      <section class="panel span2"><div class="panel-head"><h2>Received vs issued, by day</h2><span class="legend"><i class="sw sw-in"></i>Received <i class="sw sw-out"></i>Issued</span></div><div id="daily"></div></section>
      <section class="panel"><div class="panel-head"><h2>Need to purchase</h2><button class="btn btn-sm" id="needAll">View all</button></div><div id="need"></div></section>
      <section class="panel"><div class="panel-head"><h2>Most issued items</h2><span class="muted">by value</span></div><div id="top"></div></section>
      <section class="panel"><div class="panel-head"><h2>Where stock went</h2><span class="muted">by value</span></div><div id="where"></div></section>
      <section class="panel"><div class="panel-head"><h2>Latest movements</h2></div><div id="latest"></div></section>
    </div>`;
  $("#month", el).onchange = (e) => { if (e.target.value) { dash.month = e.target.value; render(el); } };
  const [from, to] = monthRange(dash.month);
  const [items, moves, forAppr, myReq, pendAll, pendAdj] = await Promise.all([
    loadStock(w),
    fetchAll(() => sb.from("move_detail").select("id,at,doc_date,doc_type,doc_no,item_id,qty,amount,party").eq("warehouse_id", w.id).gte("doc_date", from).lte("doc_date", to).order("doc_date").order("id")),
    sb.from("documents").select("id", { count: "exact", head: true }).eq("warehouse_id", w.id).eq("status", "for_approval"),
    sb.from("items").select("id", { count: "exact", head: true }).eq("status", "pending").eq("requested_warehouse", w.id),
    isAdmin() ? sb.from("items").select("id", { count: "exact", head: true }).eq("status", "pending") : Promise.resolve({ count: 0 }),
    sb.from("adjustments").select("id", { count: "exact", head: true }).eq("warehouse_id", w.id).eq("status", "pending")]);
  if (!el.isConnected) return;
  const byId = new Map(items.map((i) => [i.id, i]));
  moves.forEach((m) => { const i = byId.get(m.item_id); m.cat = i?.category || ""; m.desc = i?.description || ""; m.uom = i?.uom || ""; m.qty = Number(m.qty); m.amount = Number(m.amount); });
  const cats = [...new Set(items.map((i) => i.category).filter(Boolean))].sort((a, b) => order(a) - order(b) || a.localeCompare(b));
  if (dash.cat && !cats.includes(dash.cat)) dash.cat = "";
  $("#catMonth", el).textContent = new Date(from + "T00:00:00").toLocaleDateString("en-PH", { month: "long", year: "numeric" });
  const isIn = (m) => IN.includes(m.doc_type) || (m.doc_type === "TS" && m.qty > 0);
  const isOut = (m) => OUT.includes(m.doc_type) || (m.doc_type === "TS" && m.qty < 0);

  const draw = () => {
    $("#cats", el).innerHTML = [["", "All categories"], ...cats.map((c) => [c, c])].map(([k, l]) => `<a href="javascript:void 0" data-c="${esc(k)}" class="${dash.cat === k ? "on" : ""}">${esc(l)}</a>`).join("");
    $$("#cats a", el).forEach((a) => (a.onclick = () => { dash.cat = a.dataset.c; draw(); }));
    const it = items.filter((i) => !dash.cat || i.category === dash.cat), mv = moves.filter((m) => !dash.cat || m.cat === dash.cat);
    const rec = mv.filter(isIn), iss = mv.filter(isOut);
    const buy = needToBuy(it), out = it.filter((i) => i.qty <= 0 && i.rop > 0).length;
    const docs = (l) => new Set(l.map((m) => m.doc_no)).size;
    $("#kpis", el).innerHTML = `
      <a class="stat" href="#/stock"><span>Stock on hand</span><b>${peso(it.reduce((a, i) => a + i.value, 0))}</b><small class="muted">${it.length.toLocaleString("en-PH")} items ${dash.cat ? "in " + esc(dash.cat) : "tracked"}</small></a>
      <a class="stat" href="#/receiving"><span>Received</span><b>${peso(rec.reduce((a, m) => a + m.amount, 0))}</b><small class="muted">${docs(rec)} receiving report(s)</small></a>
      <a class="stat" href="#/slips"><span>Issued</span><b>${peso(-iss.reduce((a, m) => a + m.amount, 0))}</b><small class="muted">${docs(iss)} slip(s)</small></a>
      <a class="stat ${buy.length ? "stat-warn" : ""}" href="javascript:void 0" id="kBuy"><span>Need to purchase</span><b>${buy.length}</b><small class="muted">${out} out of stock</small></a>
      <a class="stat ${forAppr.count ? "stat-warn" : ""}" href="#/slips"><span>Slips waiting for approval</span><b>${forAppr.count || 0}</b><small class="muted">${forAppr.count ? (isAdmin() ? "Review now" : "Awaiting approval") : "All clear"}</small></a>
      <a class="stat ${pendAdj.count ? "stat-warn" : ""}" href="#/adjustments/approval"><span>Pending adjustments</span><b>${pendAdj.count || 0}</b><small class="muted">${pendAdj.count ? (isAdmin() ? "Review now" : "Awaiting admin") : "All clear"}</small></a>`;
    $("#kBuy", el).onclick = () => needDialog(it);
    $("#todo", el).innerHTML = (canEdit() && myReq.count) || (isAdmin() && pendAll.count) ? `<p class="note">${canEdit() && myReq.count ? `${myReq.count} item request(s) from ${esc(w.code)} are waiting for approval. ` : ""}${isAdmin() && pendAll.count ? `<a href="#/requests">${pendAll.count} item request(s) are waiting for you.</a>` : ""}</p>` : "";
    // by category (ignores the category filter)
    $("#catCards", el).innerHTML = cats.map((c) => {
      const ci = items.filter((i) => i.category === c), cm = moves.filter((m) => m.cat === c);
      return `<a class="catcard ${dash.cat === c ? "on" : ""}" href="javascript:void 0" data-c="${esc(c)}"><b>${esc(c)}</b><strong>${peso(ci.reduce((a, i) => a + i.value, 0))}</strong>
        <small>${ci.length} items on file, ${ci.filter((i) => i.qty > 0).length} with stock</small>
        <span>Received <b>${peso(cm.filter(isIn).reduce((a, m) => a + m.amount, 0))}</b></span><span>Issued <b>${peso(-cm.filter(isOut).reduce((a, m) => a + m.amount, 0))}</b></span>
        <span class="${needToBuy(ci).length ? "warn-text" : ""}">Need to purchase <b>${needToBuy(ci).length}</b></span></a>`;
    }).join("") || `<p class="muted">No items yet.</p>`;
    $$("#catCards a", el).forEach((a) => (a.onclick = () => { dash.cat = dash.cat === a.dataset.c ? "" : a.dataset.c; draw(); }));
    // received vs issued by day
    const days = Number(to.slice(8)), dr = Array(days).fill(0), di = Array(days).fill(0);
    rec.forEach((m) => (dr[Number(m.doc_date.slice(8)) - 1] += m.amount));
    iss.forEach((m) => (di[Number(m.doc_date.slice(8)) - 1] -= m.amount));
    const max = Math.max(1000, ...dr, ...di);
    $("#daily", el).innerHTML = `<div class="daybars">${dr.map((v, i) => `<div class="day" title="Day ${i + 1}: received ${peso(v)}, issued ${peso(di[i])}">
      <div class="bars"><i class="in" style="height:${(v / max) * 100}%"></i><i class="out" style="height:${(di[i] / max) * 100}%"></i></div><small>${i + 1}</small></div>`).join("")}</div>
      <p class="muted" style="margin:6px 0 0;font-size:12px">Highest day: ${peso(max === 1000 && !Math.max(...dr, ...di) ? 0 : max)}</p>`;
    // need to purchase
    $("#need", el).innerHTML = buy.length ? `<div class="needlist">${buy.slice(0, 10).map((i) => `<div><b>${esc(i.description)}</b><small class="muted">${esc(i.code)} ${esc(i.location)}</small>
        <div class="meter" title="${qty(i.qty)} on hand, reorder point ${qty(i.rop)}"><i style="width:${Math.max(0, Math.min(100, (i.qty / i.rop) * 100))}%"></i></div>
        <small>${qty(i.qty)} / ${qty(i.rop)} ${esc(i.uom)} · buy <b>${qty(i.suggested)}</b></small></div>`).join("")}</div>
        ${buy.length > 10 ? `<p><a href="javascript:void 0" id="needMore">${buy.length - 10} more · View all</a></p>` : ""}` : `<p class="muted">No item is at or below its reorder point.</p>`;
    $("#needAll", el).onclick = () => needDialog(it);
    if ($("#needMore", el)) $("#needMore", el).onclick = () => needDialog(it);
    // most issued items / where stock went
    const top = (key) => { const g = new Map(); iss.forEach((m) => { const k = key(m); g.set(k, (g.get(k) || 0) - m.amount); }); return [...g].sort((a, b) => b[1] - a[1]).slice(0, 7); };
    const hbars = (list, empty) => { const mx = Math.max(...list.map((x) => x[1]), 1);
      return list.length ? `<div class="hbars">${list.map(([k, v]) => `<div title="${esc(k)}: ${peso(v)}"><span>${esc(k.length > 20 ? k.slice(0, 19) + "…" : k)}</span><div class="bar"><i style="width:${(v / mx) * 100}%"></i></div><b>${peso(v)}</b></div>`).join("")}</div>` : `<p class="muted">${empty}</p>`; };
    $("#top", el).innerHTML = hbars(top((m) => m.desc), "Nothing issued this month.");
    $("#where", el).innerHTML = hbars(top((m) => String(m.party || "—").trim().toUpperCase()), "Nothing issued this month.");
    // latest movements
    const merged = [];
    for (const m of mv.filter((x) => x.doc_type !== "OB")) {
      const l = merged[merged.length - 1];
      if (l && l.doc_no === m.doc_no && l.item_id === m.item_id && Math.sign(l.qty) === Math.sign(m.qty)) l.qty += m.qty;
      else merged.push({ ...m });
    }
    const lat = merged.slice(-8).reverse();
    $("#latest", el).innerHTML = lat.length ? `<div class="latest">${lat.map((m) => `<div><small class="muted">${fmtDate(m.doc_date)}</small>
        <div><b>${esc(moveType(m))} ${qty(Math.abs(m.qty))} ${esc(m.uom)}</b> ${esc(m.desc)}</div>
        <small class="muted">${esc(m.doc_no)}${m.party ? (m.qty < 0 ? " to " : " from ") + esc(m.party) : ""}</small></div>`).join("")}</div>`
      : `<p class="muted">No movements this month. Start with <a href="#/receiving">Receiving</a> or <a href="#/issue">Issue items</a>.</p>`;
  };
  draw();
}
const order = (c) => ({ "Office Supplies": 0, Construction: 1, Maintenance: 2 }[c] ?? 9);
