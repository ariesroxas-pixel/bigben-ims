/* IM Big Ben additions from the project notes (notes-1), added on top of the CW screens:
 *  - Receiving > Receive from Central (plants and project sites): slips (WS / MDR / TS) another warehouse sent here.
 *    "Receive" fills the CW Receive delivery form with the slip's items and costs; after you save it,
 *    the slip is stamped received, and any quantity that differs becomes a receiving discrepancy.
 *  - Receiving > Receiving discrepancies (plants and project sites): open differences; an admin resolves them.
 *  - Issuance > Sent to warehouses: every slip this warehouse sent to another warehouse, in transit or received,
 *    with reminders after 1 day and overdue after 3 days.
 *  - Issue items: the other warehouses are in the "Receiving warehouse" list as "CODE · Name".
 */
(function () {
  "use strict";
  var FS = window.__FS;
  if (!FS || !FS.warehouse) return;
  var W = FS.warehouse;
  var DB = FS.initializeFirestore();
  var user = null;

  // ---------- small helpers ----------
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var num = function (v) { var n = Number(v); return isFinite(n) ? n : 0; };
  var r6 = function (v) { return Math.round(num(v) * 1e6) / 1e6; };
  var fq = function (v) { return r6(v).toLocaleString("en-PH", { maximumFractionDigits: 4 }); };
  var fm = function (v) { return "₱" + num(v).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var fd = function (d) { if (!d) return ""; var t = new Date(String(d).slice(0, 10) + "T00:00:00"); return isNaN(t) ? esc(d) : t.toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" }); };
  var today = function () { var d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  var daysAgo = function (n) { var d = new Date(Date.now() - n * 864e5); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  var daysSince = function (d) { return Math.max(0, Math.floor((Date.parse(today() + "T00:00:00") - Date.parse(String(d).slice(0, 10) + "T00:00:00")) / 864e5)); };
  var info = function () { return W.info() || { list: [], allowed: [] }; };
  var cur = function () { return W.current(); };
  var whOf = function (code) { return info().list.filter(function (w) { return w.code === code; })[0] || null; };
  var whName = function (code) { var w = whOf(code); return w ? w.name : code; };
  var isCentral = function () { var w = whOf(cur()); return !!w && w.type === "central"; };
  var canRecord = function () { return !!user && (user.role === "admin" || user.role === "warehouseman"); };
  var isAdmin = function () { return !!user && user.role === "admin"; };
  var errText = function (e) { return (e && (e.message || e.error_description)) || String(e); };

  function toast(msg, bad) {
    var box = document.getElementById("bbToasts");
    if (!box) { box = document.createElement("div"); box.id = "bbToasts"; document.body.appendChild(box); }
    var t = document.createElement("div");
    t.className = "bb-toast" + (bad ? " bad" : "");
    t.textContent = msg;
    box.appendChild(t);
    setTimeout(function () { t.remove(); }, bad ? 9000 : 6000);
  }
  function modal(html) {
    var back = document.createElement("div");
    back.className = "bb-wa-back";
    back.innerHTML = '<div class="bb-wa bb-md" role="dialog" aria-modal="true">' + html + "</div>";
    document.body.appendChild(back);
    back.addEventListener("click", function (e) { if (e.target === back || (e.target.closest && e.target.closest("[data-x]"))) back.remove(); });
    return back;
  }

  var css = document.createElement("style");
  css.id = "bbNotes";
  css.textContent =
    "#bbToasts{position:fixed;right:18px;bottom:18px;z-index:10001;display:flex;flex-direction:column;gap:8px}" +
    ".bb-toast{background:#1f1f1f;color:#fff;padding:12px 16px;border-radius:10px;border-left:4px solid var(--hivis,#D4A72C);max-width:420px;box-shadow:0 8px 24px rgba(0,0,0,.25)}" +
    ".bb-toast.bad{border-left-color:#C4281C}" +
    ".bb-pane .bb-tools{display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;margin:6px 0 12px}" +
    ".bb-pane .bb-tools label{display:flex;flex-direction:column;gap:4px;font-size:13px;font-weight:600}" +
    ".bb-pane .bb-tools input,.bb-pane .bb-tools select{padding:9px 10px;border:1px solid var(--line,#ccc);border-radius:8px;font:inherit;background:var(--panel,#fff);color:inherit}" +
    ".bb-pane .bb-tools .grow{flex:1;min-width:220px}" +
    ".bb-pane td .sub{display:block;color:var(--ink-3,#666);font-size:12px}" +
    ".bb-serial{font-family:ui-monospace,Menlo,Consolas,monospace;color:var(--serial,#C4281C);font-weight:700;letter-spacing:.04em}" +
    ".bb-md{max-width:860px}.bb-md .bb-wa-body table td,.bb-md .bb-wa-body table th{padding:6px}" +
    ".bb-md textarea,.bb-md select,.bb-md input{width:100%;padding:8px 10px;border:1px solid var(--line,#ccc);border-radius:8px;font:inherit;background:var(--panel,#fff);color:inherit;box-sizing:border-box}" +
    ".bb-rcv-banner{border:2px solid var(--hivis,#D4A72C);background:var(--warn-bg,#FBF0D5);color:var(--ink,#1f1f1f);border-radius:10px;padding:12px 14px;margin:0 0 14px;display:flex;gap:12px;align-items:center;justify-content:space-between}" +
    ".bb-rcv-banner b{color:var(--serial,#C4281C)}";
  document.head.appendChild(css);

  // ---------- sidebar entries ----------
  var flags = { wsApproval: null, canApprove: false, mainAdmin: false };
  var isMain = function () { var me = info().me; return !!(me && me.role === "admin" && me.allWarehouses && me.active !== false); };
  var MY = {
    receiving: [
      { k: "central", l: function () { return isCentral() ? "Receive returns (backload)" : "Receive from Central"; }, draw: drawIncoming },
      { k: "discrepancies", l: "Receiving discrepancies", site: true, draw: drawDisc },
      { k: "local", l: "Local purchase", site: true, draw: drawLocal },
    ],
    issuance: [
      { k: "approval", l: "WS approval", need: function () { return flags.wsApproval === true || (flags.wsApproval == null && !isCentral()) || isMain(); }, draw: drawApproval },
      { k: "sent", l: "Sent to warehouses", draw: drawSent },
      { k: "backload", l: "Return / backload", site: true, draw: drawBackload },
    ],
    adjustments: [
      { k: "damaged", l: "Damaged items", draw: drawDamaged },
      { k: "disposal", l: "Disposal", draw: drawDisposal },
    ],
    items: [
      { k: "list", l: "Item list", native: true },
      { k: "requests", l: "Item requests", draw: drawRequests },
      { k: "codes", l: "Non-inventory items", draw: function (p) { if (window.__bbDrawCodes) window.__bbDrawCodes(p); } },
    ],
  };
  function mySubs(page) {
    return (MY[page] || []).filter(function (s) { return !(s.site && isCentral()) && (!s.need || s.need()); });
  }
  var baseSubnav = window.__subnav;
  var baseList = function (page, u) { return typeof baseSubnav === "function" ? baseSubnav(page, u || user) : []; };
  window.__subnav = function (page, u) {
    user = u || user;
    return baseList(page, u).concat(mySubs(page).map(function (s) { return [s.k, typeof s.l === "function" ? s.l() : s.l]; }));
  };

  function hashRoute() {
    var h = location.hash.replace(/^#\/?/, "").split("?")[0].split("/");
    return { page: h[0] || "dashboard", sub: h[1] || "" };
  }
  function myRoute() {
    var r = hashRoute();
    var s = mySubs(r.page).filter(function (x) { return x.k === r.sub; })[0];
    return s ? { page: r.page, sub: s } : null;
  }
  function wrapEl() { return document.querySelector("#view > div:not(.panel)"); }

  var drawing = false;
  function unhideMine(page) {
    // pages the CW add-on doesn't manage (Items): show their own screen again
    var managed = baseList(page).length > 0;
    document.querySelectorAll("[data-bb-off]").forEach(function (el) {
      el.removeAttribute("data-bb-off");
      if (!managed) el.classList.remove("sb-off");
    });
  }
  function markNative(r) {
    if (baseList(r.page).length) return;
    var subs = mySubs(r.page);
    if (!subs.length) return;
    var cur = subs.filter(function (x) { return x.k === r.sub; })[0] || subs[0];
    document.querySelectorAll('#side nav a.nav-sub[data-parent="' + r.page + '"]').forEach(function (a) {
      a.classList.add("sb-open");
      if (a.dataset.route === r.page + "/" + cur.k) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
  }
  function apply() {
    if (drawing) return;
    var r = myRoute(), wrap = wrapEl(), hr = hashRoute();
    if (!r || r.sub.native) {
      document.querySelectorAll(".bb-pane").forEach(function (p) { p.remove(); });
      unhideMine(hr.page);
      markNative(hr);
      fillPendingForm();
      fillAdjForm();
      fillWsForm();
      return;
    }
    if (!wrap || !wrap.children.length) return;
    drawing = true;
    try {
      var id = "bbPane-" + r.page + "-" + r.sub.k;
      var pane = document.getElementById(id);
      document.querySelectorAll(".bb-pane").forEach(function (p) { if (p.id !== id) p.remove(); });
      if (!pane) {
        pane = document.createElement("section");
        pane.className = "panel bb-pane";
        pane.id = id;
        wrap.appendChild(pane);
        r.sub.draw(pane);
      } else if (pane.parentNode !== wrap) wrap.appendChild(pane);
      Array.prototype.forEach.call(wrap.children, function (el) {
        if (el === pane) el.classList.remove("sb-off");
        else if (!el.classList.contains("sb-off")) { el.classList.add("sb-off"); el.setAttribute("data-bb-off", ""); }
      });
      document.querySelectorAll('#side nav a.nav-sub[data-parent="' + r.page + '"]').forEach(function (a) {
        a.classList.add("sb-open");
        if (a.dataset.route === r.page + "/" + r.sub.k) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
      });
    } finally { drawing = false; }
  }
  var t0 = null;
  function soon() { clearTimeout(t0); t0 = setTimeout(apply, 40); }
  window.addEventListener("hashchange", soon);
  document.addEventListener("click", function (e) { if (e.target.closest && e.target.closest("#side nav a")) soon(); }, true);
  new MutationObserver(function (muts) {
    if (drawing) return;
    for (var i = 0; i < muts.length; i++) {
      var t = muts[i].target;
      if (t && t.closest && (t.closest(".bb-pane") || t.closest("#bbToasts"))) continue;
      soon(); return;
    }
  }).observe(document.documentElement, { childList: true, subtree: true });

  // ---------- other warehouses in the "Receiving warehouse" list of Issue items ----------
  function addWarehouseChoices() {
    var dl = document.getElementById("sbdl-destSel");
    if (!dl) return;
    var me = cur();
    info().list.forEach(function (w) {
      if (w.code === me) return;
      var v = w.code + " · " + w.name;
      if (!dl.querySelector('option[value="' + v.replace(/"/g, '\\"') + '"]')) {
        var o = document.createElement("option"); o.value = v; dl.insertBefore(o, dl.firstChild);
      }
    });
  }
  setInterval(addWarehouseChoices, 1500);

  // =====================================================================================
  // Receive from Central
  // =====================================================================================
  function slipNo(x) { return x.data.wsNo || x.data.docNo || ""; }
  function slipLines(x) {
    return (x.data.lines || []).map(function (l, i) {
      var meta = (x.items || {})[l.code] || {};
      var cost = l.unitCost != null ? num(l.unitCost) : num(l.cost);
      // Special PO lines (MDR / TS) carry their code in front of the description: "NPL10023 · Gate valve 2in"
      var sc = !l.code && window.__bbSplitCode ? window.__bbSplitCode(l.description) : { code: "", description: l.description };
      return { i: i, code: l.code || sc.code || "", description: (sc.code ? sc.description : l.description) || meta.description || "", uom: l.uom || meta.uom || "",
               category: meta.category || ((x.cats || {})[l.deliveryId]) || "", qty: num(l.qty), cost: cost, total: l.total != null ? num(l.total) : r6(num(l.qty) * cost),
               remarks: l.remarks || "", tool: /^NTL\d{5}$/.test(l.code || sc.code || "") };
    });
  }
  function statusOf(x) {
    var d = x.data;
    if (d.voided) return { k: "void", html: '<span class="pill pill-bad">Voided</span>' };
    if (!d.received && d.approval && d.approval.status === "Pending") return { k: "hold", html: '<span class="pill pill-warn">Waiting for approval</span><span class="sub">Not yet approved for release</span>' };
    if (!d.received && d.approval && d.approval.status === "Rejected") return { k: "hold", html: '<span class="pill pill-bad">Rejected</span><span class="sub">' + esc(d.approval.note || "") + "</span>" };
    if (d.received) {
      var rc = d.received;
      return { k: "done", html: '<span class="pill pill-ok">Received</span><span class="sub">' + fd(rc.date) + " · " + esc(rc.rrNo || "") + (rc.by ? " · " + esc(rc.by) : "") + "</span>" +
        (rc.discrepancy ? '<span class="sub" style="color:var(--bad,#A01D13);font-weight:600">With difference</span>' : "") };
    }
    var n = daysSince(d.date);
    var cls = n >= 3 ? "pill-bad" : n >= 1 ? "pill-warn" : "pill-ok";
    var lab = n >= 3 ? "Overdue" : n >= 1 ? "Not yet received" : "In transit";
    return { k: "open", days: n, html: '<span class="pill ' + cls + '">' + lab + "</span><span class=\"sub\">" + n + (n === 1 ? " day" : " days") + " since released</span>" };
  }

  function drawIncoming(pane) {
    pane.innerHTML =
      '<div class="panel-head"><h2>' + (isCentral() ? "Receive returns (backload)" : "Receive from Central") + "</h2></div>" +
      '<p class="hint">' + (isCentral() ? "Returns (backload) and other slips that another warehouse released to <b>" : "Withdrawal slips, MDR and TS that another warehouse released to <b>") + esc(whName(cur())) + "</b>. " +
      "<b>Receive</b> fills the receiving report with the slip’s items at the same cost; put what actually arrived, then save. " +
      (isCentral() ? "A quantity that differs from the slip is kept on the slip, and the sending warehouse sees it.</p>" : "A quantity that differs from the slip becomes a receiving discrepancy.</p>") +
      '<div class="bb-tools"><label>Show<select data-f="show"><option value="open">Waiting to receive</option><option value="done">Received</option><option value="all">All</option></select></label>' +
      '<label>Released from<input type="date" data-f="from" value="' + daysAgo(90) + '"></label>' +
      '<label class="grow">Find<input data-f="q" placeholder="Slip no., warehouse, item"></label>' +
      '<button type="button" class="btn btn-ghost" data-refresh>Refresh</button></div>' +
      '<div class="table-wrap"><table class="list"><thead><tr><th>Slip no.</th><th>From</th><th>Released</th><th>Ref</th><th class="n">Items</th><th class="n">Amount</th><th>Status</th><th></th></tr></thead>' +
      '<tbody data-rows><tr><td colspan="8" class="muted">Loading</td></tr></tbody></table></div>';
    var rows = [], body = pane.querySelector("[data-rows]");
    function draw() {
      var show = pane.querySelector('[data-f="show"]').value, q = pane.querySelector('[data-f="q"]').value.trim().toLowerCase();
      var list = rows.filter(function (x) {
        var st = statusOf(x).k;
        if (show === "open" && st !== "open" && st !== "hold") return false;
        if (show === "done" && st !== "done") return false;
        if (!q) return true;
        var hay = [slipNo(x), x.src, x.srcName, x.data.refNo, x.data.rsNo].concat(slipLines(x).map(function (l) { return l.code + " " + l.description; })).join(" ").toLowerCase();
        return hay.indexOf(q) >= 0;
      });
      if (!list.length) { body.innerHTML = '<tr><td colspan="8" class="muted">' + (show === "open" ? "Nothing waiting to be received." : "No slips.") + "</td></tr>"; return; }
      body.innerHTML = list.map(function (x) {
        var st = statusOf(x), ls = slipLines(x);
        var amt = ls.reduce(function (a, l) { return a + l.total; }, 0);
        return "<tr><td><span class=\"bb-serial\">" + esc(slipNo(x)) + '</span><span class="sub">' + esc(x.kind) + "</span></td>" +
          "<td>" + esc(x.src) + '<span class="sub">' + esc(x.srcName || "") + "</span></td>" +
          "<td>" + fd(x.data.date) + (x.data.time ? '<span class="sub">' + esc(x.data.time) + "</span>" : "") + "</td>" +
          "<td>" + esc(x.data.refType ? x.data.refType + "# " + (x.data.refNo || "") : (x.data.rsNo ? "RS# " + x.data.rsNo : "")) + "</td>" +
          '<td class="n">' + ls.length + '</td><td class="n">' + fm(amt) + "</td><td>" + st.html + "</td>" +
          '<td style="white-space:nowrap"><button type="button" class="btn btn-ghost btn-sm" data-view="' + esc(x.path) + '">View</button> ' +
          (st.k === "open" && canRecord() ? '<button type="button" class="btn btn-primary btn-sm" data-rcv="' + esc(x.path) + '">Receive</button>' : "") + "</td></tr>";
      }).join("");
    }
    async function load() {
      body.innerHTML = '<tr><td colspan="8" class="muted">Loading</td></tr>';
      try {
        var from = pane.querySelector('[data-f="from"]').value || null;
        var r = await FS.client().rpc("fs_incoming", { p_code: cur(), p_from: from });
        if (r.error) throw r.error;
        rows = r.data || [];
        draw();
      } catch (e) { body.innerHTML = '<tr><td colspan="8" class="muted">Couldn’t load: ' + esc(errText(e)) + "</td></tr>"; }
    }
    pane.querySelector('[data-f="show"]').addEventListener("change", draw);
    pane.querySelector('[data-f="q"]').addEventListener("input", draw);
    pane.querySelector('[data-f="from"]').addEventListener("change", load);
    pane.querySelector("[data-refresh]").addEventListener("click", load);
    body.addEventListener("click", function (e) {
      var v = e.target.closest("[data-view]"), rc = e.target.closest("[data-rcv]");
      if (v) viewSlip(rows.filter(function (x) { return x.path === v.dataset.view; })[0]);
      if (rc) startReceive(rows.filter(function (x) { return x.path === rc.dataset.rcv; })[0], rc);
    });
    load();
  }

  function viewSlip(x) {
    if (!x) return;
    var d = x.data, ls = slipLines(x), st = statusOf(x);
    var recd = {};
    if (d.received) (d.received.lines || []).forEach(function (l) { recd[l.i != null ? l.i : l.code] = l; });
    modal('<header><h2>' + esc(x.kind) + ' <span class="bb-serial">' + esc(slipNo(x)) + '</span></h2><button type="button" class="bb-plain" data-x>Close</button></header>' +
      '<div class="bb-wa-body"><p>From <b>' + esc(x.src) + " · " + esc(x.srcName || whName(x.src)) + "</b> to <b>" + esc(d.receivingWarehouse || d.issuedTo || "") + "</b><br>" +
      "Released " + fd(d.date) + (d.time ? " " + esc(d.time) : "") + (d.releasedBy ? " by " + esc(d.releasedBy) : "") + (d.deliveredBy ? " · delivered by " + esc(d.deliveredBy) : "") +
      (d.plateNo ? " · plate " + esc(d.plateNo) : "") + "<br>" + st.html + "</p>" +
      '<table class="list"><thead><tr><th>Item</th><th class="n">Sent</th>' + (d.received ? '<th class="n">Received</th>' : "") + '<th class="n">Unit cost</th><th class="n">Amount</th></tr></thead><tbody>' +
      ls.map(function (l) {
        var rl = recd[l.i] || recd[l.code];
        return "<tr><td>" + esc(l.code) + " " + esc(l.description) + '</td><td class="n">' + fq(l.qty) + " " + esc(l.uom) + "</td>" +
          (d.received ? '<td class="n">' + (rl ? fq(rl.received) : "") + (rl && rl.remark ? '<span class="sub">' + esc(rl.remark) + "</span>" : "") + "</td>" : "") +
          '<td class="n">' + fm(l.cost) + '</td><td class="n">' + fm(l.total) + "</td></tr>";
      }).join("") + "</tbody></table></div>");
  }

  // ---- receiving: fill the CW form, then stamp the slip once the receiving report is saved ----
  var CTX_KEY = "bb-rcv";
  function getCtx() { try { var c = JSON.parse(sessionStorage.getItem(CTX_KEY) || "null"); return c && c.wh === cur() ? c : null; } catch (e) { return null; } }
  function setCtx(c) { if (c) sessionStorage.setItem(CTX_KEY, JSON.stringify(c)); else sessionStorage.removeItem(CTX_KEY); }

  async function ownItems() {
    var snap = await FS.getDocs(FS.collection(DB, "items"));
    var m = {};
    snap.docs.forEach(function (d) { m[d.id] = d.data(); });
    return m;
  }
  async function receiptsFor(no) {
    var snap = await FS.getDocs(FS.query(FS.collection(DB, "receipts"), FS.where("siNo", "==", no)));
    return snap.docs.map(function (d) { return Object.assign({ __id: d.id }, d.data()); }).filter(function (r) { return !r.voided; });
  }

  async function receiveTools(x, no, tl) {
    var made = 0, d = new Date().toISOString().slice(0, 10), nm = (user && user.name) || "";
    for (var i = 0; i < tl.length; i++) {
      var l = tl[i];
      var ids = String(l.remarks || "").toUpperCase().split(/[\s,;]+/).filter(function (v) { return /^[A-Z]{3}\d{5}$/.test(v); });
      if (ids.length !== Math.round(l.qty)) {
        var typed = prompt(l.description + ": " + l.qty + " piece(s) but " + ids.length + " Tool ID(s) on the slip. Type the Tool ID of each piece, separated by commas:", ids.join(", "));
        if (typed == null) return null;
        ids = typed.toUpperCase().split(/[\s,;]+/).filter(Boolean);
        if (ids.length !== Math.round(l.qty) || ids.some(function (v) { return !/^[A-Z]{3}\d{5}$/.test(v); })) { toast("Each piece needs a Tool ID (3 letters + 5 digits). Nothing was received.", true); return null; }
      }
      for (var j = 0; j < ids.length; j++) {
        var ref = FS.doc(DB, "tools", ids[j]), have = await FS.getDoc(ref);
        if (have.exists() && have.data().receivedOn === no) continue;
        if (have.exists() && ["Transferred", "Disposed"].indexOf(have.data().status) < 0) { toast(ids[j] + " is already in this warehouse’s Tools register. Nothing was received.", true); return null; }
        var b = FS.writeBatch(DB);
        b.set(ref, { toolId: ids[j], description: l.description, category: "", brand: "", model: "", serialNo: "", acqDate: d, acqCost: l.cost, itemCode: l.code,
          status: "Available", condition: "Good", holder: null, remarks: "Received on " + no + " from " + x.src, transferredFrom: x.src, receivedOn: no,
          createdAt: FS.serverTimestamp(), updatedAt: FS.serverTimestamp(), updatedBy: nm });
        b.set(FS.doc(FS.collection(DB, "toolMoves")), { toolId: ids[j], description: l.description, type: "transfer_in", date: d, time: new Date().toTimeString().slice(0, 5),
          person: x.src, slipNo: no, remarks: "Received from " + (x.srcName || x.src), by: nm, createdAt: FS.serverTimestamp(), ts: Date.now() });
        await b.commit();
        made++;
      }
    }
    return made;
  }

  async function startReceive(x, btn) {
    if (!x) return;
    if (btn) btn.disabled = true;
    try {
      var no = slipNo(x);
      var done = await receiptsFor(no);
      if (done.length) {
        await finish({ path: x.path, no: no, kind: x.kind, src: x.src, srcName: x.srcName, wh: cur(), lines: slipLines(x) }, done[0]);
        toast(no + " was already received on " + done[0].rrNo + ".");
        return;
      }
      var ls = slipLines(x);
      // tools (category Tools, NTL codes) go into this warehouse's Tools register under the Tool IDs the sender gave
      var tl = ls.filter(function (l) { return l.tool; });
      if (tl.length) {
        var madeTools = await receiveTools(x, no, tl);
        if (madeTools == null) return;
        ls = ls.filter(function (l) { return !l.tool; });
        if (!ls.length) {
          var rec = await FS.client().rpc("fs_mark_received", { p_code: cur(), p_path: x.path, p_info: { rrNo: "Tools register", rrId: "", date: new Date().toISOString().slice(0, 10), by: (user && user.name) || "",
            lines: tl.map(function (l) { return { i: l.i, code: l.code, description: l.description, uom: l.uom, sent: l.qty, received: l.qty, cost: l.cost, remark: "Tool IDs: " + l.remarks }; }) } });
          if (rec.error && !/Already received/i.test(rec.error.message)) throw rec.error;
          toast(no + ": " + madeTools + " tool(s) added to this warehouse’s Tools register (Tools › Tools register).");
          return;
        }
        toast(madeTools + " tool(s) added to the Tools register. Receive the other items on the receiving report.");
      }
      var items = await ownItems();
      var byDesc = {};
      Object.keys(items).forEach(function (c) { byDesc[String(items[c].description || "").trim().toLowerCase()] = c; });
      var added = [];
      for (var i = 0; i < ls.length; i++) {
        var l = ls[i];
        if (!l.code) { l.code = byDesc[l.description.trim().toLowerCase()] || ""; continue; }
        if (!items[l.code]) {
          await FS.setDoc(FS.doc(DB, "items", l.code), {
            code: l.code, description: l.description, uom: l.uom, category: l.category, location: "", minStock: 0,
            unitCost: l.cost, notes: "Added when receiving " + no + " from " + x.src, qty: 0, layers: [], mseq: 0,
            createdAt: FS.serverTimestamp(), updatedAt: FS.serverTimestamp(), updatedBy: (user && user.name) || "",
          });
          items[l.code] = true;
          added.push(l.code);
        }
      }
      if (added.length) toast("Added to this warehouse’s item list: " + added.join(", "));
      setCtx({ path: x.path, no: no, kind: x.kind, src: x.src, srcName: x.srcName || whName(x.src), wh: cur(), lines: ls,
               rsNo: x.data.rsNo || (x.data.refType === "RS" ? x.data.refNo : "") || "", deliveredBy: x.data.deliveredBy || "", approvedBy: x.data.approvedBy || "", plateNo: x.data.plateNo || "",
               filled: false, at: Date.now() });
      location.hash = "#/receiving/new";
    } catch (e) {
      toast("Couldn’t start receiving: " + errText(e), true);
    } finally { if (btn) btn.disabled = false; }
  }

  var filling = false;
  function setField(form, name, v) {
    var el = form.querySelector('[name="' + name + '"]');
    if (!el || v == null) return;
    el.value = v;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  async function fillPendingForm() {
    var c = getCtx();
    var form = document.getElementById("rrForm");
    if (!c || !form || filling || (c.type && c.type !== "lp")) return;
    var r = hashRoute();
    if (r.page !== "receiving" || (r.sub && r.sub !== "new")) return;
    if (form.dataset.bbFilled === c.no) return;
    filling = true;
    try {
      if (c.type === "lp") { fillLocal(c); return; }
      // wait until the new items are in the form's item list
      var codes = c.lines.map(function (l) { return l.code; }).filter(Boolean);
      for (var t = 0; t < 40; t++) {
        var dl = document.getElementById("itemList");
        var have = dl ? Array.prototype.map.call(dl.options, function (o) { return o.value.split(/\s+/)[0].toUpperCase(); }) : [];
        if (codes.every(function (cd) { return have.indexOf(String(cd).toUpperCase()) >= 0; })) break;
        await new Promise(function (res) { setTimeout(res, 250); });
      }
      form = document.getElementById("rrForm");
      if (!form) return;
      var set = function (name, v) {
        var el = form.querySelector('[name="' + name + '"]');
        if (!el || v == null) return;
        el.value = v;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      };
      set("date", today());
      set("rsNo", c.rsNo || "N/A");
      set("poNo", "N/A");
      set("siNo", c.no);
      if (c.approvedBy && c.approvedBy !== "N/A") set("approver", c.approvedBy);
      set("supplier", c.srcName);
      set("plateNo", c.plateNo);
      set("remarks", "Received from " + c.src + " on " + c.kind + " " + c.no);
      var body = form.querySelector("#lines");
      var add = form.querySelector("#addLine");
      while (body.querySelectorAll("tr").length < c.lines.length && add) add.click();
      var trs = body.querySelectorAll("tr");
      c.lines.forEach(function (l, i) {
        var tr = trs[i]; if (!tr) return;
        var pick = tr.querySelector(".pick");
        pick.value = l.code ? l.code + "  " + l.description : l.description;
        pick.dispatchEvent(new Event("input", { bubbles: true }));
        pick.dispatchEvent(new Event("change", { bubbles: true }));
        var del = tr.querySelector(".delivered"); del.value = r6(l.qty); del.dispatchEvent(new Event("input", { bubbles: true }));
        var pr = tr.querySelector(".price"); pr.value = r6(l.cost); pr.dispatchEvent(new Event("input", { bubbles: true }));
      });
      // close any suggestion box left open by the item boxes
      document.querySelectorAll(".ac-box").forEach(function (b) { b.style.display = "none"; });
      form.dataset.bbFilled = c.no;
      var old = form.querySelector(".bb-rcv-banner"); if (old) old.remove();
      var ban = document.createElement("div");
      ban.className = "bb-rcv-banner";
      ban.innerHTML = "<div>Receiving <b>" + esc(c.kind + " " + c.no) + "</b> from " + esc(c.src + " · " + c.srcName) + ". " +
        "Fill in Requestor and Approver. Put the quantity that actually arrived in <b style=\"color:inherit\">Qty delivered</b> (or set the status), add a line remark for any difference, then <b style=\"color:inherit\">Save receiving report</b>." +
        (c.lines.some(function (l) { return !l.code; }) ? "<br><b>Some items have no code in this warehouse: pick the matching item on those lines.</b>" : "") +
        '</div><button type="button" class="btn btn-ghost btn-sm" data-cancel>Cancel</button>';
      form.insertBefore(ban, form.firstChild);
      ban.querySelector("[data-cancel]").addEventListener("click", function () {
        setCtx(null); ban.remove(); form.dataset.bbFilled = "";
        var clr = document.getElementById("clear"); if (clr) clr.click();
      });
    } finally { filling = false; }
  }

  // after "Save receiving report": wait for the receiving report, then stamp the slip
  document.addEventListener("submit", function (e) {
    if (!e.target || e.target.id !== "rrForm") return;
    var c = getCtx();
    if (!c || e.target.dataset.bbFilled !== c.no) return;
    if (c.type === "lp") { afterLocal(c, e.target); return; }
    var tries = 0;
    var poll = async function () {
      tries++;
      try {
        var got = await receiptsFor(c.no);
        if (got.length) { await finish(c, got[0]); return; }
      } catch (err) { /* try again */ }
      if (tries < 40) setTimeout(poll, 1500);
    };
    setTimeout(poll, 1500);
  }, true);

  async function finish(c, rr) {
    var acc = {}, rem = {};
    (rr.lines || []).forEach(function (l) {
      var k = String(l.code || "").toUpperCase();
      acc[k] = r6(num(acc[k]) + num(l.qtyAccepted != null ? l.qtyAccepted : l.qtyDelivered));
      if (l.remarks) rem[k] = (rem[k] ? rem[k] + "; " : "") + l.remarks;
    });
    var used = {};
    var lines = c.lines.map(function (l, idx) {
      var k = String(l.code || "").toUpperCase();
      var left = r6(num(acc[k]) - num(used[k]));
      var got = Math.min(left, l.qty);
      // the last line of an item takes whatever is left (over-deliveries show as a difference there)
      var isLast = !c.lines.slice(idx + 1).some(function (o) { return String(o.code || "").toUpperCase() === k; });
      if (isLast) got = left;
      used[k] = r6(num(used[k]) + got);
      return { i: l.i, code: l.code, description: l.description, uom: l.uom, sent: l.qty, received: r6(got), cost: l.cost, remark: rem[k] || "" };
    });
    var res = await FS.client().rpc("fs_mark_received", {
      p_code: c.wh, p_path: c.path,
      p_info: { rrNo: rr.rrNo, rrId: rr.__id, date: rr.date, by: rr.receivedBy || (user && user.name) || "", lines: lines },
    });
    if (res.error && !/Already received/i.test(res.error.message)) { toast("Saved, but couldn’t mark " + c.no + " as received: " + res.error.message, true); return; }
    var diffs = lines.filter(function (l) { return r6(l.received) !== r6(l.sent); });
    var noted = diffs.length;
    if (isCentral()) diffs = []; // returns: the difference stays on the slip (the sender sees it)
    for (var i = 0; i < diffs.length; i++) {
      var l = diffs[i];
      await FS.setDoc(FS.doc(DB, "discrepancies", (c.no + "-" + l.i).replace(/[^A-Za-z0-9-]/g, "_")), {
        slipNo: c.no, kind: c.kind, srcWh: c.src, srcName: c.srcName, slipPath: c.path, rrNo: rr.rrNo, date: rr.date,
        code: l.code, description: l.description, uom: l.uom, sent: l.sent, received: l.received, diff: r6(l.received - l.sent),
        unitCost: l.cost, amount: r6((l.received - l.sent) * l.cost), remark: l.remark, status: "Open",
        createdAt: FS.serverTimestamp(), createdBy: { uid: (user && user.uid) || "", name: (user && user.name) || "" },
      });
    }
    setCtx(null);
    var form = document.getElementById("rrForm"); if (form) { form.dataset.bbFilled = ""; var b = form.querySelector(".bb-rcv-banner"); if (b) b.remove(); }
    toast(c.no + " received on " + rr.rrNo + "." + (diffs.length ? " " + diffs.length + " line(s) differ: see Receiving discrepancies." : noted ? " " + noted + " line(s) differ from the slip; the sender sees it." : ""), !!noted);
  }

  // =====================================================================================
  // Receiving discrepancies
  // =====================================================================================
  var ACTIONS = ["Delivered later (received on another report)", "Returned to the sending warehouse", "Written off", "Charged to the project", "Sending warehouse corrected its slip / stock", "Noted"];
  function drawDisc(pane) {
    pane.innerHTML =
      '<div class="panel-head"><h2>Receiving discrepancies</h2></div>' +
      '<p class="hint">Lines where what arrived differs from the slip. They stay open until an admin of the sending side records how it was settled.</p>' +
      '<div class="bb-tools"><label>Show<select data-f="show"><option value="Open">Open</option><option value="Resolved">Resolved</option><option value="">All</option></select></label>' +
      '<label class="grow">Find<input data-f="q" placeholder="Slip no., item, warehouse"></label></div>' +
      '<div class="table-wrap"><table class="list"><thead><tr><th>Slip no.</th><th>From</th><th>Received</th><th>Item</th><th class="n">Sent</th><th class="n">Received</th><th class="n">Difference</th><th class="n">Amount</th><th>Remark</th><th>Status</th><th></th></tr></thead>' +
      '<tbody data-rows><tr><td colspan="11" class="muted">Loading</td></tr></tbody></table></div>';
    var rows = [], body = pane.querySelector("[data-rows]");
    function draw() {
      var show = pane.querySelector('[data-f="show"]').value, q = pane.querySelector('[data-f="q"]').value.trim().toLowerCase();
      var list = rows.filter(function (x) {
        if (show && x.status !== show) return false;
        return !q || [x.slipNo, x.rrNo, x.code, x.description, x.srcWh, x.srcName].join(" ").toLowerCase().indexOf(q) >= 0;
      });
      if (!list.length) { body.innerHTML = '<tr><td colspan="11" class="muted">' + (show === "Open" ? "No open discrepancies." : "None.") + "</td></tr>"; return; }
      body.innerHTML = list.map(function (x) {
        var res = x.resolution || {};
        return '<tr><td><span class="bb-serial">' + esc(x.slipNo) + '</span><span class="sub">' + esc(x.kind || "") + "</span></td><td>" + esc(x.srcWh) + "</td>" +
          "<td>" + fd(x.date) + '<span class="sub">' + esc(x.rrNo || "") + "</span></td><td>" + esc(x.code) + " " + esc(x.description) + "</td>" +
          '<td class="n">' + fq(x.sent) + '</td><td class="n">' + fq(x.received) + '</td><td class="n" style="font-weight:700;color:' + (x.diff < 0 ? "var(--bad,#A01D13)" : "var(--ok,#236A40)") + '">' + (x.diff > 0 ? "+" : "") + fq(x.diff) + " " + esc(x.uom) + "</td>" +
          '<td class="n">' + fm(x.amount) + "</td><td>" + esc(x.remark || "") + "</td>" +
          "<td>" + (x.status === "Open" ? '<span class="pill pill-warn">Open</span>' : '<span class="pill pill-ok">Resolved</span><span class="sub">' + esc(res.action || "") + (res.by ? " · " + esc(res.by) : "") + "</span>" + (res.note ? '<span class="sub">' + esc(res.note) + "</span>" : "")) + "</td>" +
          "<td>" + (x.status === "Open" && isAdmin() ? '<button type="button" class="btn btn-primary btn-sm" data-res="' + esc(x.__id) + '">Resolve</button>' : "") + "</td></tr>";
      }).join("");
    }
    async function load() {
      try {
        var snap = await FS.getDocs(FS.collection(DB, "discrepancies"));
        rows = snap.docs.map(function (d) { return Object.assign({ __id: d.id }, d.data()); })
          .sort(function (a, b) { return String(b.date).localeCompare(String(a.date)) || String(b.slipNo).localeCompare(String(a.slipNo)); });
        draw();
      } catch (e) { body.innerHTML = '<tr><td colspan="11" class="muted">Couldn’t load: ' + esc(errText(e)) + "</td></tr>"; }
    }
    pane.querySelector('[data-f="show"]').addEventListener("change", draw);
    pane.querySelector('[data-f="q"]').addEventListener("input", draw);
    body.addEventListener("click", function (e) {
      var b = e.target.closest("[data-res]"); if (!b) return;
      var x = rows.filter(function (r) { return r.__id === b.dataset.res; })[0]; if (!x) return;
      var m = modal('<header><h2>Resolve ' + esc(x.slipNo) + "</h2><button type=\"button\" class=\"bb-plain\" data-x>Close</button></header>" +
        '<div class="bb-wa-body"><p>' + esc(x.code + " " + x.description) + ": sent " + fq(x.sent) + ", received " + fq(x.received) + " " + esc(x.uom) + ".</p>" +
        '<label>How it was settled<select data-a>' + ACTIONS.map(function (a) { return "<option>" + esc(a) + "</option>"; }).join("") + "</select></label><br><br>" +
        '<label>Note<textarea data-n rows="3" placeholder="e.g. 2 bags delivered on RR-DTB-00004; or adjusted at Central on ADJ-…"></textarea></label>' +
        '<p class="hint">Stock is not changed here. If stock must move, record it on the right screen first (receiving report, adjustment or a new slip), then note it here.</p></div>' +
        '<footer><button type="button" class="bb-plain" data-x>Cancel</button><button type="button" class="bb-primary" data-ok>Mark resolved</button></footer>');
      m.querySelector("[data-ok]").addEventListener("click", async function (ev) {
        ev.currentTarget.disabled = true;
        try {
          await FS.updateDoc(FS.doc(DB, "discrepancies", x.__id), {
            status: "Resolved",
            resolution: { action: m.querySelector("[data-a]").value, note: m.querySelector("[data-n]").value.trim(), by: (user && user.name) || "", at: FS.serverTimestamp() },
          });
          m.remove(); toast("Resolved."); load();
        } catch (err) { ev.currentTarget.disabled = false; toast(errText(err), true); }
      });
    });
    load();
  }

  // =====================================================================================
  // Sent to warehouses (sender's monitoring)
  // =====================================================================================
  function drawSent(pane) {
    pane.innerHTML =
      '<div class="panel-head"><h2>Sent to warehouses</h2></div>' +
      '<p class="hint">Slips from <b>' + esc(whName(cur())) + "</b> whose receiving warehouse is another warehouse. Not received after 1 day is flagged, after 3 days overdue. " +
      "Pick the receiving warehouse on Issue items as <b>CODE · Name</b> so it shows up there.</p>" +
      '<div class="bb-tools"><label>Show<select data-f="show"><option value="open">In transit</option><option value="done">Received</option><option value="diff">Received with difference</option><option value="all">All</option></select></label>' +
      '<label>Released from<input type="date" data-f="from" value="' + daysAgo(90) + '"></label>' +
      '<label class="grow">Find<input data-f="q" placeholder="Slip no., warehouse, item"></label>' +
      '<button type="button" class="btn btn-ghost" data-refresh>Refresh</button></div>' +
      '<div class="table-wrap"><table class="list"><thead><tr><th>Slip no.</th><th>To</th><th>Released</th><th class="n">Items</th><th class="n">Amount</th><th>Status</th><th></th></tr></thead>' +
      '<tbody data-rows><tr><td colspan="7" class="muted">Loading</td></tr></tbody></table></div>';
    var rows = [], body = pane.querySelector("[data-rows]");
    function draw() {
      var show = pane.querySelector('[data-f="show"]').value, q = pane.querySelector('[data-f="q"]').value.trim().toLowerCase();
      var list = rows.filter(function (x) {
        var st = statusOf(x).k;
        if (show === "open" && st !== "open" && st !== "hold") return false;
        if (show === "done" && st !== "done") return false;
        if (show === "diff" && !(x.data.received && x.data.received.discrepancy)) return false;
        return !q || [slipNo(x), x.dest, whName(x.dest)].concat(slipLines(x).map(function (l) { return l.code + " " + l.description; })).join(" ").toLowerCase().indexOf(q) >= 0;
      });
      if (!list.length) { body.innerHTML = '<tr><td colspan="7" class="muted">None.</td></tr>'; return; }
      body.innerHTML = list.map(function (x) {
        var ls = slipLines(x), amt = ls.reduce(function (a, l) { return a + l.total; }, 0);
        return '<tr><td><span class="bb-serial">' + esc(slipNo(x)) + '</span><span class="sub">' + esc(x.kind) + "</span></td>" +
          "<td>" + esc(x.dest) + '<span class="sub">' + esc(whName(x.dest)) + "</span></td><td>" + fd(x.data.date) + "</td>" +
          '<td class="n">' + ls.length + '</td><td class="n">' + fm(amt) + "</td><td>" + statusOf(x).html + "</td>" +
          '<td><button type="button" class="btn btn-ghost btn-sm" data-view="' + esc(x.path) + '">View</button></td></tr>';
      }).join("");
    }
    async function load() {
      body.innerHTML = '<tr><td colspan="7" class="muted">Loading</td></tr>';
      try {
        var r = await FS.client().rpc("fs_outgoing", { p_code: cur(), p_from: pane.querySelector('[data-f="from"]').value || null });
        if (r.error) throw r.error;
        rows = (r.data || []).map(function (x) { x.src = cur(); x.srcName = whName(cur()); return x; });
        draw();
      } catch (e) { body.innerHTML = '<tr><td colspan="7" class="muted">Couldn’t load: ' + esc(errText(e)) + "</td></tr>"; }
    }
    pane.querySelector('[data-f="show"]').addEventListener("change", draw);
    pane.querySelector('[data-f="q"]').addEventListener("input", draw);
    pane.querySelector('[data-f="from"]').addEventListener("change", load);
    pane.querySelector("[data-refresh]").addEventListener("click", load);
    body.addEventListener("click", function (e) {
      var v = e.target.closest("[data-view]");
      if (v) viewSlip(rows.filter(function (x) { return x.path === v.dataset.view; })[0]);
    });
    load();
  }

  // =====================================================================================
  // Batch B
  // =====================================================================================
  var rpc = async function (fn, args) { var r = await FS.client().rpc(fn, args); if (r.error) throw r.error; return r.data; };
  var meName = function () { return (user && user.name) || (info().me && info().me.name) || ""; };
  var meUid = function () { return (user && user.uid) || ""; };
  async function loadFlags() {
    if (!document.getElementById("side") || !cur()) return;
    try { var f = await rpc("fs_wh_flags", { p_code: cur() }); var was = flags.wsApproval; flags = f || flags; if (was !== flags.wsApproval) soon(); } catch (e) { /* not signed in yet */ }
  }
  async function listCol(col) {
    var snap = await FS.getDocs(FS.collection(DB, col));
    return snap.docs.map(function (d) { return Object.assign({ __id: d.id }, d.data()); });
  }
  function lineTable(lines) {
    return '<table class="list"><thead><tr><th>Item</th><th class="n">Qty</th><th class="n">Unit cost</th><th class="n">Amount</th><th>Remarks</th></tr></thead><tbody>' +
      (lines || []).map(function (l) {
        var cost = l.unitCost != null ? num(l.unitCost) : num(l.unitPrice != null ? l.unitPrice : l.cost);
        var q = l.qty != null ? num(l.qty) : num(l.qtyAccepted != null ? l.qtyAccepted : l.qtyDelivered);
        return "<tr><td>" + esc(l.code || "") + " " + esc(l.description || "") + '</td><td class="n">' + fq(q) + " " + esc(l.uom || "") + '</td><td class="n">' + fm(cost) +
          '</td><td class="n">' + fm(l.total != null ? l.total : q * cost) + "</td><td>" + esc(l.remarks || "") + "</td></tr>";
      }).join("") + "</tbody></table>";
  }

  // ---------------- Local purchase ----------------
  function fillLocal(c) {
    var form = document.getElementById("rrForm");
    if (!form) return;
    setField(form, "date", today());
    setField(form, "poNo", "LOCAL PURCHASE");
    setField(form, "siNo", c.orNo);
    setField(form, "supplier", c.store);
    if (c.approvedBy) setField(form, "approver", c.approvedBy);
    setField(form, "receivedBy", meName());
    setField(form, "remarks", "Local purchase: " + c.reason);
    form.dataset.bbFilled = c.no;
    var old = form.querySelector(".bb-rcv-banner"); if (old) old.remove();
    var ban = document.createElement("div");
    ban.className = "bb-rcv-banner";
    ban.innerHTML = "<div><b>Local purchase</b> from " + esc(c.store) + ", OR / receipt no. " + esc(c.orNo) + ". Add the items bought, the quantity and the price on the receipt, fill in the RS no. and requestor, then <b style=\"color:inherit\">Save receiving report</b>. The IM Head is notified.</div>" +
      '<button type="button" class="btn btn-ghost btn-sm" data-cancel>Cancel</button>';
    form.insertBefore(ban, form.firstChild);
    ban.querySelector("[data-cancel]").addEventListener("click", function () {
      setCtx(null); ban.remove(); form.dataset.bbFilled = "";
      var clr = document.getElementById("clear"); if (clr) clr.click();
    });
  }
  function afterLocal(c, form) {
    var or = (form.querySelector('[name="siNo"]') || {}).value || c.orNo;
    var started = Date.now(), tries = 0;
    var poll = async function () {
      tries++;
      try {
        var got = (await receiptsFor(or)).filter(function (r) { return !r.localPurchase && String(r.poNo || "").toUpperCase() === "LOCAL PURCHASE"; });
        if (got.length) {
          got.sort(function (a, b) { return String(b.rrNo).localeCompare(String(a.rrNo)); });
          var rr = got[0];
          await FS.updateDoc(FS.doc(DB, "receipts", rr.__id), {
            localPurchase: true,
            lp: { store: c.store, orNo: or, reason: c.reason, approvedBy: c.approvedBy || "", by: meName(), byUid: meUid(), at: new Date().toISOString() },
          });
          setCtx(null);
          var b = form.querySelector(".bb-rcv-banner"); if (b) b.remove();
          form.dataset.bbFilled = "";
          toast(rr.rrNo + " saved as a local purchase. The IM Head will review it.");
          refreshBell();
          return;
        }
      } catch (err) { /* try again */ }
      if (tries < 40 && Date.now() - started < 90000) setTimeout(poll, 1500);
    };
    setTimeout(poll, 1500);
  }
  function startLocal() {
    var m = modal('<header><h2>Record a local purchase</h2><button type="button" class="bb-plain" data-x>Close</button></header>' +
      '<div class="bb-wa-body"><p class="hint">For items bought outside the purchasing process (hardware store, petty cash). You’ll enter the items on the receiving form next.</p>' +
      '<label>Store / supplier<input data-f="store" required placeholder="e.g. Wilcon Depot Pampanga"></label><br><br>' +
      '<label>OR / sales invoice / receipt no.<input data-f="or" required></label><br><br>' +
      '<label>Why it was bought locally<textarea data-f="reason" rows="2" required placeholder="e.g. Urgent, needed for pouring today; not available at Central"></textarea></label><br><br>' +
      '<label>Allowed by (Project Engineer / Plant GM)<input data-f="appr"></label></div>' +
      '<footer><button type="button" class="bb-plain" data-x>Cancel</button><button type="button" class="bb-primary" data-ok>Continue to the receiving form</button></footer>');
    m.querySelector("[data-ok]").addEventListener("click", function () {
      var g = function (k) { return m.querySelector('[data-f="' + k + '"]').value.trim(); };
      if (!g("store") || !g("or") || !g("reason")) { toast("Fill in the store, the receipt no. and the reason.", true); return; }
      setCtx({ type: "lp", no: "LP-" + Date.now(), wh: cur(), store: g("store"), orNo: g("or"), reason: g("reason"), approvedBy: g("appr"), lines: [] });
      m.remove();
      location.hash = "#/receiving/new";
    });
  }
  function drawLocal(pane) {
    var main = isMain();
    pane.innerHTML =
      '<div class="panel-head"><h2>Local purchase</h2>' + (canRecord() && !isCentral() ? '<button type="button" class="btn btn-primary" data-new>Record a local purchase</button>' : "") + "</div>" +
      '<p class="hint">Items bought locally go into stock through a receiving report tagged <b>LOCAL PURCHASE</b>. The IM Head reviews every one.</p>' +
      '<div class="bb-tools">' + (main ? '<label>Warehouses<select data-f="scope"><option value="all">All warehouses</option><option value="here">This warehouse only</option></select></label>' : "") +
      '<label>Show<select data-f="show"><option value="open">' + (main ? "To review" : "Not yet reviewed") + '</option><option value="done">Reviewed</option><option value="">All</option></select></label>' +
      '<label class="grow">Find<input data-f="q" placeholder="RR no., store, receipt no., item"></label></div>' +
      '<div class="table-wrap"><table class="list"><thead><tr><th>RR no.</th>' + (main ? "<th>Warehouse</th>" : "") + '<th>Date</th><th>Store</th><th>Receipt no.</th><th class="n">Amount</th><th>Reason</th><th>Review</th><th></th></tr></thead>' +
      '<tbody data-rows><tr><td colspan="9" class="muted">Loading</td></tr></tbody></table></div>';
    var rows = [], body = pane.querySelector("[data-rows]");
    var nb = pane.querySelector("[data-new]"); if (nb) nb.addEventListener("click", startLocal);
    function amt(d) { return (d.lines || []).reduce(function (a, l) { return a + num(l.qtyAccepted != null ? l.qtyAccepted : l.qtyDelivered) * num(l.unitPrice); }, 0); }
    function draw() {
      var show = pane.querySelector('[data-f="show"]').value, q = pane.querySelector('[data-f="q"]').value.trim().toLowerCase();
      var list = rows.filter(function (x) {
        var d = x.data;
        if (show === "open" && d.lpReview) return false;
        if (show === "done" && !d.lpReview) return false;
        return !q || [d.rrNo, d.supplier, d.siNo, x.wh].concat((d.lines || []).map(function (l) { return l.code + " " + (l.description || ""); })).join(" ").toLowerCase().indexOf(q) >= 0;
      });
      if (!list.length) { body.innerHTML = '<tr><td colspan="9" class="muted">None.</td></tr>'; return; }
      body.innerHTML = list.map(function (x) {
        var d = x.data, lp = d.lp || {}, rv = d.lpReview;
        return '<tr><td><span class="bb-serial">' + esc(d.rrNo) + "</span>" + (d.voided ? '<span class="sub">Voided</span>' : "") + "</td>" + (main ? "<td>" + esc(x.wh) + "</td>" : "") +
          "<td>" + fd(d.date) + "</td><td>" + esc(d.supplier || lp.store) + "</td><td>" + esc(d.siNo || lp.orNo) + '</td><td class="n">' + fm(amt(d)) + "</td>" +
          "<td>" + esc(lp.reason || "") + (lp.approvedBy ? '<span class="sub">Allowed by ' + esc(lp.approvedBy) + "</span>" : "") + "</td>" +
          "<td>" + (rv ? '<span class="pill pill-ok">Reviewed</span><span class="sub">' + esc(rv.by) + (rv.note ? " · " + esc(rv.note) : "") + "</span>" : '<span class="pill pill-warn">Waiting</span>') + "</td>" +
          '<td style="white-space:nowrap"><button type="button" class="btn btn-ghost btn-sm" data-view="' + esc(x.path) + '">View</button> ' +
          (main && !rv ? '<button type="button" class="btn btn-primary btn-sm" data-rev="' + esc(x.path) + '">Mark reviewed</button>' : "") + "</td></tr>";
      }).join("");
    }
    async function load() {
      body.innerHTML = '<tr><td colspan="9" class="muted">Loading</td></tr>';
      try {
        var scope = main ? pane.querySelector('[data-f="scope"]').value : "here";
        if (scope === "all") rows = await rpc("fs_all_wh", { p_col: "receipts", p_from: null }) || [];
        else rows = (await listCol("receipts")).filter(function (r) { return r.localPurchase; }).map(function (r) { return { path: FS.phys("receipts/" + r.__id), wh: cur(), id: r.__id, data: r }; })
          .sort(function (a, b) { return String(b.data.date).localeCompare(String(a.data.date)); });
        draw();
      } catch (e) { body.innerHTML = '<tr><td colspan="9" class="muted">Couldn’t load: ' + esc(errText(e)) + "</td></tr>"; }
    }
    pane.querySelectorAll("[data-f]").forEach(function (el) { el.addEventListener(el.tagName === "INPUT" ? "input" : "change", el.dataset.f === "scope" ? load : draw); });
    body.addEventListener("click", function (e) {
      var v = e.target.closest("[data-view]"), rv = e.target.closest("[data-rev]");
      if (!v && !rv) return;
      var key = v ? v.dataset.view : rv.dataset.rev;
      var x = rows.filter(function (r) { return r.path === key; })[0];
      if (v && x) modal("<header><h2>Local purchase " + esc(x.data.rrNo) + '</h2><button type="button" class="bb-plain" data-x>Close</button></header><div class="bb-wa-body"><p>' +
        esc(x.wh) + " · " + fd(x.data.date) + " · " + esc(x.data.supplier) + " · receipt " + esc(x.data.siNo) + "<br>Received by " + esc(x.data.receivedBy || "") + " · RS " + esc(x.data.rsNo || "") + "</p>" +
        lineTable((x.data.lines || []).map(function (l) { return Object.assign({}, l, { qty: num(l.qtyAccepted != null ? l.qtyAccepted : l.qtyDelivered), unitCost: num(l.unitPrice) }); })) + "</div>");
      if (rv && x) {
        var m = modal("<header><h2>Review " + esc(x.data.rrNo) + '</h2><button type="button" class="bb-plain" data-x>Close</button></header>' +
          '<div class="bb-wa-body"><label>Note (optional)<textarea data-n rows="2" placeholder="e.g. OK, urgent; or: next time request from Central"></textarea></label></div>' +
          '<footer><button type="button" class="bb-plain" data-x>Cancel</button><button type="button" class="bb-primary" data-ok>Mark reviewed</button></footer>');
        m.querySelector("[data-ok]").addEventListener("click", async function (ev) {
          ev.currentTarget.disabled = true;
          try { await rpc("fs_lp_review", { p_path: x.path, p_note: m.querySelector("[data-n]").value.trim() }); m.remove(); toast("Reviewed."); load(); refreshBell(); }
          catch (err) { ev.currentTarget.disabled = false; toast(errText(err), true); }
        });
      }
    });
    load();
  }

  // ---------------- WS approval ----------------
  function drawApproval(pane) {
    pane.innerHTML =
      '<div class="panel-head"><h2>WS approval</h2></div>' +
      '<p class="hint" data-hint></p>' +
      '<div class="bb-tools"><label>Show<select data-f="show"><option value="Pending">Waiting for approval</option><option value="Rejected">Rejected</option><option value="Approved">Approved</option><option value="">All</option></select></label>' +
      '<label class="grow">Find<input data-f="q" placeholder="WS no., business unit, received by, item"></label>' +
      '<label data-onlbl hidden style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" data-on> Require approval in this warehouse</label></div>' +
      '<div class="table-wrap"><table class="list"><thead><tr><th>WS no.</th><th>Date</th><th>Issued to</th><th>RS / ref</th><th class="n">Amount</th><th>Encoded by</th><th>Status</th><th></th></tr></thead>' +
      '<tbody data-rows><tr><td colspan="8" class="muted">Loading</td></tr></tbody></table></div>';
    var rows = [], body = pane.querySelector("[data-rows]");
    function hint() {
      pane.querySelector("[data-hint]").innerHTML = (flags.wsApproval ? "Withdrawal slips in <b>" + esc(whName(cur())) + "</b> wait for the IM Head, the Project Engineer or the Plant GM before the items are released. " +
        "<b>Don’t release the items until the slip is approved.</b> A rejected slip must be voided in Withdrawal slips, which puts the stock back." :
        "Approval before release is <b>off</b> in this warehouse.") + (flags.canApprove ? "" : " You can see the status here; approvers decide.");
      var lbl = pane.querySelector("[data-onlbl]");
      lbl.hidden = !flags.mainAdmin;
      pane.querySelector("[data-on]").checked = !!flags.wsApproval;
    }
    function draw() {
      var show = pane.querySelector('[data-f="show"]').value, q = pane.querySelector('[data-f="q"]').value.trim().toLowerCase();
      var list = rows.filter(function (d) {
        var st = d.approval && d.approval.status;
        if (!st) return false;
        if (show && st !== show) return false;
        if (show === "Rejected" && d.voided) return false;
        return !q || [d.wsNo, d.businessUnit, d.receivingWarehouse, d.receivedBy, d.refNo].concat((d.lines || []).map(function (l) { return l.code + " " + l.description; })).join(" ").toLowerCase().indexOf(q) >= 0;
      });
      if (!list.length) { body.innerHTML = '<tr><td colspan="8" class="muted">' + (show === "Pending" ? "Nothing waiting for approval." : "None.") + "</td></tr>"; return; }
      body.innerHTML = list.map(function (d) {
        var a = d.approval, st = a.status;
        var pill = d.voided ? '<span class="pill pill-bad">Voided</span>' : st === "Approved" ? '<span class="pill pill-ok">Approved</span>' : st === "Rejected" ? '<span class="pill pill-bad">Rejected</span>' : '<span class="pill pill-warn">Waiting</span>';
        return '<tr><td><span class="bb-serial">' + esc(d.wsNo) + "</span></td><td>" + fd(d.date) + (d.time ? '<span class="sub">' + esc(d.time) + "</span>" : "") + "</td>" +
          "<td>" + esc(d.businessUnit || "") + '<span class="sub">' + esc(d.receivingWarehouse || "") + (d.receivedBy ? " · " + esc(d.receivedBy) : "") + "</span></td>" +
          "<td>" + esc((d.refType || "RS") + "# " + (d.refNo || "")) + '</td><td class="n">' + fm(d.totalAmount) + "</td><td>" + esc(d.encodedBy || d.releasedBy || "") + "</td>" +
          "<td>" + pill + (a.by ? '<span class="sub">' + esc(a.by) + (a.note ? " · " + esc(a.note) : "") + "</span>" : "") + "</td>" +
          '<td style="white-space:nowrap"><button type="button" class="btn btn-ghost btn-sm" data-view="' + esc(d.__id) + '">View</button> ' +
          (st === "Pending" && !d.voided && flags.canApprove ? '<button type="button" class="btn btn-primary btn-sm" data-ok="' + esc(d.__id) + '">Approve</button> <button type="button" class="btn btn-ghost btn-sm" data-no="' + esc(d.__id) + '">Reject</button>' : "") + "</td></tr>";
      }).join("");
    }
    async function load() {
      try {
        await loadFlags(); hint();
        rows = (await listCol("issuances")).sort(function (a, b) { return String(b.date).localeCompare(String(a.date)) || String(b.wsNo).localeCompare(String(a.wsNo)); });
        draw();
      } catch (e) { body.innerHTML = '<tr><td colspan="8" class="muted">Couldn’t load: ' + esc(errText(e)) + "</td></tr>"; }
    }
    pane.querySelector('[data-f="show"]').addEventListener("change", draw);
    pane.querySelector('[data-f="q"]').addEventListener("input", draw);
    pane.querySelector("[data-on]").addEventListener("change", async function (e) {
      try { await rpc("fs_set_ws_approval", { p_code: cur(), p_on: e.target.checked }); toast("Approval before release is now " + (e.target.checked ? "on" : "off") + " in " + cur() + "."); load(); }
      catch (err) { toast(errText(err), true); e.target.checked = !e.target.checked; }
    });
    body.addEventListener("click", async function (e) {
      var b = e.target.closest("button"); if (!b) return;
      var id = b.dataset.view || b.dataset.ok || b.dataset.no;
      var d = rows.filter(function (x) { return x.__id === id; })[0]; if (!d) return;
      if (b.dataset.view) modal("<header><h2>Withdrawal slip " + esc(d.wsNo) + '</h2><button type="button" class="bb-plain" data-x>Close</button></header><div class="bb-wa-body"><p>' +
        fd(d.date) + " " + esc(d.time || "") + " · issued to " + esc(d.businessUnit || "") + " / " + esc(d.receivingWarehouse || "") + "<br>Received by " + esc(d.receivedBy || "") +
        " · released by " + esc(d.releasedBy || "") + " · " + esc((d.refType || "RS") + "# " + (d.refNo || "")) + (d.remarks ? "<br>" + esc(d.remarks) : "") + "</p>" + lineTable(d.lines) + "</div>");
      if (b.dataset.ok || b.dataset.no) {
        var ok = !!b.dataset.ok;
        var m = modal("<header><h2>" + (ok ? "Approve " : "Reject ") + esc(d.wsNo) + '</h2><button type="button" class="bb-plain" data-x>Close</button></header>' +
          '<div class="bb-wa-body">' + lineTable(d.lines) + '<br><label>' + (ok ? "Note (optional)" : "Reason for rejecting") + '<textarea data-n rows="2"></textarea></label></div>' +
          '<footer><button type="button" class="bb-plain" data-x>Cancel</button><button type="button" class="bb-primary" data-go>' + (ok ? "Approve" : "Reject") + "</button></footer>");
        m.querySelector("[data-go]").addEventListener("click", async function (ev) {
          ev.currentTarget.disabled = true;
          try {
            var dec = await rpc("fs_ws_decide", { p_code: cur(), p_path: FS.phys("issuances/" + d.__id), p_ok: ok, p_note: m.querySelector("[data-n]").value.trim() });
            d.approval = dec; if (ok && (!d.approvedBy || d.approvedBy === "N/A")) d.approvedBy = dec.by;
            m.remove(); draw(); toast(d.wsNo + (ok ? " approved. The items can be released." : " rejected. Void it in Withdrawal slips to put the stock back.")); refreshBell();
            setTimeout(load, 2500);
          } catch (err) { ev.currentTarget.disabled = false; toast(errText(err), true); }
        });
      }
    });
    load();
  }
  // after a withdrawal slip is saved where approval is on
  document.addEventListener("submit", function (e) {
    if (!e.target || e.target.id !== "wsForm" || !flags.wsApproval) return;
    setTimeout(function () { toast("If the slip was saved, it now waits for approval (Issuance › WS approval). Don’t release the items yet."); refreshBell(); }, 4000);
  }, true);

  // ---------------- Item requests ----------------
  function suggestCode(items, category) {
    var counts = {}, max = {}, width = {};
    Object.keys(items).forEach(function (c) {
      if (category && String(items[c].category || "").toLowerCase() !== String(category).toLowerCase()) return;
      var m = /^([A-Z]+)(\d+)$/.exec(c); if (!m) return;
      counts[m[1]] = (counts[m[1]] || 0) + 1;
      if (!max[m[1]] || Number(m[2]) > max[m[1]]) { max[m[1]] = Number(m[2]); width[m[1]] = m[2].length; }
    });
    var best = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; })[0];
    if (!best) return "";
    for (var n = max[best] + 1; n < max[best] + 500; n++) {
      var c = best + String(n).padStart(width[best], "0");
      if (!items[c]) return c;
    }
    return "";
  }
  function drawRequests(pane) {
    var main = isMain();
    var canAsk = !!user && user.role !== "viewer";
    pane.innerHTML =
      '<div class="panel-head"><h2>Item requests</h2>' + (canAsk ? '<button type="button" class="btn btn-primary" data-new>Request a new item</button>' : "") + "</div>" +
      '<p class="hint">Item not in the list? Request it here. Only the IM Head approves a new item and gives its code; it is then added to the requesting warehouse’s item list.</p>' +
      '<div class="bb-tools">' + (main ? '<label>Warehouses<select data-f="scope"><option value="all">All warehouses</option><option value="here">This warehouse only</option></select></label>' : "") +
      '<label>Show<select data-f="show"><option value="Pending">Waiting</option><option value="Approved">Approved</option><option value="Rejected">Rejected</option><option value="">All</option></select></label>' +
      '<label class="grow">Find<input data-f="q" placeholder="Description, code, requester"></label></div>' +
      '<div class="table-wrap"><table class="list"><thead><tr><th>Request</th>' + (main ? "<th>Warehouse</th>" : "") + '<th>Item asked for</th><th>Category</th><th>Reason</th><th>Requested by</th><th>Status</th><th></th></tr></thead>' +
      '<tbody data-rows><tr><td colspan="8" class="muted">Loading</td></tr></tbody></table></div>';
    var rows = [], body = pane.querySelector("[data-rows]"), items = null;
    async function ownItemsCached() { if (!items) items = await ownItems(); return items; }
    var nb = pane.querySelector("[data-new]");
    if (nb) nb.addEventListener("click", async function () {
      var its = await ownItemsCached();
      var cats = {}, uoms = {};
      Object.keys(its).forEach(function (c) { if (its[c].category) cats[its[c].category] = 1; if (its[c].uom) uoms[its[c].uom] = 1; });
      var m = modal('<header><h2>Request a new item</h2><button type="button" class="bb-plain" data-x>Close</button></header>' +
        '<div class="bb-wa-body"><label>Description<input data-f="desc" placeholder="e.g. Deformed bar 16mm x 6m, Grade 40"></label><div data-sim class="hint"></div><br>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px"><label>Unit of measure<input data-f="uom" list="bbUoms"></label><label>Category<input data-f="cat" list="bbCats"></label></div><br>' +
        '<label>Why it is needed<textarea data-f="reason" rows="2" placeholder="e.g. For column footing, per RS 12345"></textarea></label>' +
        '<datalist id="bbUoms">' + Object.keys(uoms).sort().map(function (u) { return '<option value="' + esc(u) + '">'; }).join("") + "</datalist>" +
        '<datalist id="bbCats">' + Object.keys(cats).sort().map(function (u) { return '<option value="' + esc(u) + '">'; }).join("") + "</datalist></div>" +
        '<footer><button type="button" class="bb-plain" data-x>Cancel</button><button type="button" class="bb-primary" data-ok>Send request</button></footer>');
      var desc = m.querySelector('[data-f="desc"]');
      desc.addEventListener("input", function () {
        var words = desc.value.toLowerCase().split(/\s+/).filter(function (w) { return w.length > 2; });
        if (!words.length) { m.querySelector("[data-sim]").textContent = ""; return; }
        var sim = Object.keys(its).filter(function (c) { var d = String(its[c].description || "").toLowerCase(); return words.every(function (w) { return d.indexOf(w) >= 0; }); }).slice(0, 5);
        m.querySelector("[data-sim]").innerHTML = sim.length ? "Already in the list? " + sim.map(function (c) { return "<b>" + esc(c) + "</b> " + esc(its[c].description); }).join("; ") : "";
      });
      m.querySelector("[data-ok]").addEventListener("click", async function (ev) {
        var g = function (k) { return m.querySelector('[data-f="' + k + '"]').value.trim(); };
        if (!g("desc") || !g("uom") || !g("reason")) { toast("Fill in the description, the unit and the reason.", true); return; }
        ev.currentTarget.disabled = true;
        var d = new Date(), pad = function (n) { return String(n).padStart(2, "0"); };
        try {
          await FS.addDoc(FS.collection(DB, "itemRequests"), {
            reqNo: "IR-" + cur().replace(/^BB[A-Z]-/, "") + "-" + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + "-" + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()),
            date: today(), description: g("desc"), uom: g("uom"), category: g("cat"), reason: g("reason"),
            requestedBy: { uid: meUid(), name: meName() }, status: "Pending", createdAt: FS.serverTimestamp(),
          });
          m.remove(); toast("Request sent to the IM Head."); load();
        } catch (err) { ev.currentTarget.disabled = false; toast(errText(err), true); }
      });
    });
    function draw() {
      var show = pane.querySelector('[data-f="show"]').value, q = pane.querySelector('[data-f="q"]').value.trim().toLowerCase();
      var list = rows.filter(function (x) {
        var d = x.data;
        if (show && d.status !== show) return false;
        return !q || [d.reqNo, d.description, d.category, (d.requestedBy || {}).name, (d.decision || {}).code, x.wh].join(" ").toLowerCase().indexOf(q) >= 0;
      });
      if (!list.length) { body.innerHTML = '<tr><td colspan="8" class="muted">None.</td></tr>'; return; }
      body.innerHTML = list.map(function (x) {
        var d = x.data, dec = d.decision || {};
        var pill = d.status === "Approved" ? '<span class="pill pill-ok">Approved</span><span class="sub">Code <b>' + esc(dec.code || "") + "</b> · " + esc(dec.by || "") + "</span>" :
          d.status === "Rejected" ? '<span class="pill pill-bad">Rejected</span><span class="sub">' + esc(dec.note || "") + "</span>" : '<span class="pill pill-warn">Waiting</span>';
        return '<tr><td><span class="bb-serial">' + esc(d.reqNo || "") + '</span><span class="sub">' + fd(d.date) + "</span></td>" + (main ? "<td>" + esc(x.wh) + "</td>" : "") +
          "<td>" + esc(d.description) + '<span class="sub">' + esc(d.uom || "") + "</span></td><td>" + esc(d.category || "") + "</td><td>" + esc(d.reason || "") + "</td>" +
          "<td>" + esc((d.requestedBy || {}).name || "") + "</td><td>" + pill + "</td>" +
          "<td>" + (main && d.status === "Pending" ? '<button type="button" class="btn btn-primary btn-sm" data-dec="' + esc(x.path) + '">Decide</button>' : "") + "</td></tr>";
      }).join("");
    }
    async function load() {
      body.innerHTML = '<tr><td colspan="8" class="muted">Loading</td></tr>';
      try {
        var scope = main ? pane.querySelector('[data-f="scope"]').value : "here";
        if (scope === "all") rows = await rpc("fs_all_wh", { p_col: "itemRequests", p_from: null }) || [];
        else rows = (await listCol("itemRequests")).map(function (r) { return { path: FS.phys("itemRequests/" + r.__id), wh: cur(), id: r.__id, data: r }; })
          .sort(function (a, b) { return String(b.data.reqNo).localeCompare(String(a.data.reqNo)); });
        draw();
        // answered requests of mine: seen
        rows.forEach(function (x) {
          var d = x.data;
          if (x.wh === cur() && d.status !== "Pending" && !d.seen && (d.requestedBy || {}).uid === meUid()) FS.updateDoc(FS.doc(DB, "itemRequests", x.id), { seen: true }).then(refreshBell, function () {});
        });
      } catch (e) { body.innerHTML = '<tr><td colspan="8" class="muted">Couldn’t load: ' + esc(errText(e)) + "</td></tr>"; }
    }
    pane.querySelectorAll("[data-f]").forEach(function (el) { el.addEventListener(el.tagName === "INPUT" ? "input" : "change", el.dataset.f === "scope" ? load : draw); });
    body.addEventListener("click", async function (e) {
      var b = e.target.closest("[data-dec]"); if (!b) return;
      var x = rows.filter(function (r) { return r.path === b.dataset.dec; })[0]; if (!x) return;
      var d = x.data, its = {};
      if (x.wh === cur()) its = await ownItemsCached();
      var sug = suggestCode(its, d.category);
      var m = modal("<header><h2>Item request " + esc(d.reqNo || "") + '</h2><button type="button" class="bb-plain" data-x>Close</button></header>' +
        '<div class="bb-wa-body"><p>' + esc(x.wh) + " · " + esc((d.requestedBy || {}).name || "") + " · " + fd(d.date) + "<br>Reason: " + esc(d.reason || "") + "</p>" +
        '<div style="display:grid;grid-template-columns:1fr 2fr;gap:12px"><label>Item code<input data-f="code" value="' + esc(sug) + '" placeholder="e.g. MCO10200"></label>' +
        '<label>Description<input data-f="desc" value="' + esc(d.description) + '"></label>' +
        '<label>Unit<input data-f="uom" value="' + esc(d.uom || "") + '"></label><label>Category<input data-f="cat" value="' + esc(d.category || "") + '"></label>' +
        '<label>Minimum stock<input data-f="min" type="number" min="0" step="any" value="0"></label><label>Note to requester<input data-f="note" placeholder="Required when rejecting"></label></div>' +
        (sug ? '<p class="hint">Suggested code: next free number in this category.</p>' : "") + "</div>" +
        '<footer><button type="button" class="bb-plain" data-x>Cancel</button><button type="button" class="bb-plain" data-no>Reject</button><button type="button" class="bb-primary" data-ok>Approve and add the item</button></footer>');
      var g = function (k) { return m.querySelector('[data-f="' + k + '"]').value.trim(); };
      var go = async function (ok, btn) {
        btn.disabled = true;
        try {
          await rpc("fs_item_request_decide", { p_path: x.path, p_ok: ok, p_note: g("note"),
            p_item: { code: g("code"), description: g("desc"), uom: g("uom"), category: g("cat"), minStock: num(g("min")) } });
          m.remove(); toast(ok ? "Approved: " + g("code").toUpperCase() + " added to " + x.wh + "’s item list." : "Request rejected."); items = null; load(); refreshBell();
        } catch (err) { btn.disabled = false; toast(errText(err), true); }
      };
      m.querySelector("[data-ok]").addEventListener("click", function (ev) { go(true, ev.currentTarget); });
      m.querySelector("[data-no]").addEventListener("click", function (ev) { go(false, ev.currentTarget); });
    });
    load();
  }

  // ---------------- Notification bell ----------------
  var bellCss = document.createElement("style");
  bellCss.textContent =
    "#bbBell{position:relative;display:inline-flex;align-items:center;justify-content:center;flex:none;width:38px;height:34px;margin-left:auto;border:1px solid var(--line);border-radius:999px;background:var(--panel);color:var(--ink);cursor:pointer}" +
    "#bbBell+#themeBtn{margin-left:10px}#bbBell svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}" +
    "#bbBell b{position:absolute;top:-6px;right:-6px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:#C4281C;color:#fff;font:700 11px/18px var(--font-ui);text-align:center}" +
    "#bbBell b:empty{display:none}#bbBell.warn b{background:#B7791F}" +
    "#bbBellBox{position:fixed;z-index:10000;width:min(380px,calc(100vw - 24px));background:var(--panel,#fff);color:var(--ink);border:1px solid var(--line);border-radius:12px;box-shadow:0 16px 40px rgba(0,0,0,.22);padding:8px}" +
    "#bbBellBox h3{margin:6px 8px 8px;font-size:15px}#bbBellBox a{display:flex;gap:10px;align-items:flex-start;padding:10px;border-radius:8px;color:inherit;text-decoration:none}" +
    "#bbBellBox a:hover{background:var(--panel-2,#f4f4f4)}#bbBellBox i{flex:none;width:9px;height:9px;margin-top:6px;border-radius:50%;background:#1F5FA8}" +
    "#bbBellBox i.warn{background:#D4A72C}#bbBellBox i.bad{background:#C4281C}#bbBellBox p{margin:8px;color:var(--ink-3)}";
  document.head.appendChild(bellCss);
  var alerts = [], bellBusy = false;
  function ensureBell() {
    var bar = document.querySelector(".topbar");
    if (!bar || document.getElementById("bbBell")) return;
    var b = document.createElement("button");
    b.type = "button"; b.id = "bbBell"; b.title = "Notifications"; b.setAttribute("aria-label", "Notifications");
    b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg><b></b>';
    var theme = document.getElementById("themeBtn");
    if (theme && theme.parentNode === bar) bar.insertBefore(b, theme); else bar.appendChild(b);
    b.addEventListener("click", function (e) { e.stopPropagation(); toggleBellBox(); });
    drawBell();
    refreshBell();
  }
  function drawBell() {
    var b = document.getElementById("bbBell"); if (!b) return;
    var n = alerts.reduce(function (a, x) { return a + num(x.n); }, 0);
    b.querySelector("b").textContent = n ? (n > 99 ? "99+" : String(n)) : "";
    b.classList.toggle("warn", !alerts.some(function (x) { return x.level === "bad"; }));
    b.title = n ? n + " item(s) need attention" : "No notifications";
  }
  function toggleBellBox() {
    var box = document.getElementById("bbBellBox");
    if (box) { box.remove(); return; }
    var b = document.getElementById("bbBell"); if (!b) return;
    box = document.createElement("div"); box.id = "bbBellBox";
    box.innerHTML = "<h3>Notifications · " + esc(cur()) + "</h3>" + (alerts.length ? alerts.map(function (a) {
      return '<a href="#/' + esc(a.route) + '"><i class="' + esc(a.level) + '"></i><span>' + esc(a.text) + "</span></a>";
    }).join("") : "<p>Nothing needs your attention.</p>");
    document.body.appendChild(box);
    var r = b.getBoundingClientRect();
    box.style.top = (r.bottom + 8) + "px";
    box.style.left = Math.max(12, Math.min(window.innerWidth - box.offsetWidth - 12, r.right - box.offsetWidth)) + "px";
    box.addEventListener("click", function (e) { if (e.target.closest("a")) setTimeout(function () { box.remove(); }, 0); });
    refreshBell();
  }
  document.addEventListener("click", function (e) { var box = document.getElementById("bbBellBox"); if (box && !box.contains(e.target)) box.remove(); });
  async function refreshBell() {
    if (bellBusy || !cur() || !document.querySelector(".topbar")) return;
    bellBusy = true;
    try { alerts = (await rpc("fs_alerts", { p_code: cur() })) || []; drawBell(); } catch (e) { /* signed out */ }
    finally { bellBusy = false; }
  }
  setInterval(ensureBell, 1500);
  setInterval(refreshBell, 60000);
  window.addEventListener("hashchange", function () { setTimeout(refreshBell, 1500); });
  W.ready().then(function () { loadFlags(); }, function () {});
  setInterval(function () { if (flags.wsApproval == null) loadFlags(); }, 5000);

  // ---------------- Sign out after 30 minutes without activity ----------------
  var IDLE_MS = 30 * 60 * 1000, WARN_MS = 28 * 60 * 1000, LAST_KEY = "bb-last-active";
  var bump = function () { try { localStorage.setItem(LAST_KEY, String(Date.now())); } catch (e) {} };
  var lastBump = 0;
  ["mousedown", "keydown", "touchstart", "scroll", "mousemove"].forEach(function (ev) {
    window.addEventListener(ev, function () { var n = Date.now(); if (n - lastBump > 15000) { lastBump = n; bump(); } var w = document.getElementById("bbIdle"); if (w) w.remove(); }, { passive: true, capture: true });
  });
  bump();
  setInterval(async function () {
    if (!document.getElementById("side")) { bump(); return; } // signed out already
    var last = Number(localStorage.getItem(LAST_KEY) || Date.now()), idle = Date.now() - last;
    if (idle >= IDLE_MS) {
      try { await FS.signOut(FS.getAuth()); } catch (e) {}
      try { sessionStorage.setItem("bb-idle-out", "1"); } catch (e) {}
      location.reload();
    } else if (idle >= WARN_MS && !document.getElementById("bbIdle")) {
      var w = document.createElement("div");
      w.id = "bbIdle"; w.className = "bb-toast bad";
      w.style.cssText = "position:fixed;left:50%;top:18px;transform:translateX(-50%);z-index:10002";
      w.textContent = "No activity for 28 minutes. You’ll be signed out in 2 minutes. Move the mouse or press a key to stay signed in.";
      document.body.appendChild(w);
    }
  }, 20000);
  if (sessionStorage.getItem("bb-idle-out")) {
    sessionStorage.removeItem("bb-idle-out");
    setTimeout(function () { toast("You were signed out after 30 minutes without activity."); }, 800);
  }

  // =====================================================================================
  // Batch C: damaged items, disposal (D60), return / backload
  // =====================================================================================
  var canAdj = function () { return !!user && (user.role === "admin" || user.role === "auditor"); };
  var stamp = function (pre) {
    var d = new Date(), pad = function (n) { return String(n).padStart(2, "0"); };
    return pre + "-" + cur().replace(/^BB[A-Z]-/, "") + "-" + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + "-" + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  };
  function itemsDatalist(id, its) {
    return '<datalist id="' + id + '">' + Object.keys(its).sort().map(function (c) { return '<option value="' + esc(c + "  " + (its[c].description || "")) + '">'; }).join("") + "</datalist>";
  }

  // ---------------- Damaged items ----------------
  function drawDamaged(pane) {
    var canAsk = !!user && user.role !== "viewer";
    pane.innerHTML =
      '<div class="panel-head"><h2>Damaged items</h2><div style="display:flex;gap:8px">' +
      (canAsk ? '<button type="button" class="btn btn-ghost" data-dsp>Request disposal</button><button type="button" class="btn btn-primary" data-new>Report damaged item</button>' : "") + "</div></div>" +
      '<p class="hint">Damaged stock found in the warehouse. It stays in the stock count (keep it apart, tagged) until it is disposed of: select entries and <b>Request disposal</b>; the IM Head approves.</p>' +
      '<div class="bb-tools"><label>Show<select data-f="show"><option value="Reported">Reported</option><option value="For disposal">For disposal</option><option value="Disposed">Disposed</option><option value="Restored">Back to use</option><option value="">All</option></select></label>' +
      '<label class="grow">Find<input data-f="q" placeholder="Item, cause, number"></label></div>' +
      '<div class="table-wrap"><table class="list"><thead><tr><th>No.</th><th>Date found</th><th>Item</th><th class="n">Qty</th><th class="n">Amount</th><th>Cause</th><th>Found by</th><th>Status</th><th></th></tr></thead>' +
      '<tbody data-rows><tr><td colspan="9" class="muted">Loading</td></tr></tbody></table></div>';
    var rows = [], body = pane.querySelector("[data-rows]");
    function draw() {
      var show = pane.querySelector('[data-f="show"]').value, q = pane.querySelector('[data-f="q"]').value.trim().toLowerCase();
      var list = rows.filter(function (d) {
        if (show && d.status !== show) return false;
        return !q || [d.dmgNo, d.code, d.description, d.cause, d.foundBy, d.dspNo].join(" ").toLowerCase().indexOf(q) >= 0;
      });
      if (!list.length) { body.innerHTML = '<tr><td colspan="9" class="muted">None.</td></tr>'; return; }
      body.innerHTML = list.map(function (d) {
        var pill = d.status === "Reported" ? '<span class="pill pill-warn">Reported</span>' : d.status === "For disposal" ? '<span class="pill pill-warn">For disposal</span><span class="sub">' + esc(d.dspNo || "") + "</span>" :
          d.status === "Disposed" ? '<span class="pill pill-bad">Disposed</span><span class="sub">' + esc(d.dspNo || "") + "</span>" : '<span class="pill pill-ok">Back to use</span>';
        return '<tr><td><span class="bb-serial">' + esc(d.dmgNo) + "</span></td><td>" + fd(d.date) + "</td><td>" + esc(d.code) + " " + esc(d.description) + "</td>" +
          '<td class="n">' + fq(d.qty) + " " + esc(d.uom || "") + '</td><td class="n">' + fm(num(d.qty) * num(d.unitCost)) + "</td><td>" + esc(d.cause || "") + (d.remarks ? '<span class="sub">' + esc(d.remarks) + "</span>" : "") + "</td>" +
          "<td>" + esc(d.foundBy || "") + "</td><td>" + pill + "</td>" +
          "<td>" + (d.status === "Reported" && isAdmin() ? '<button type="button" class="btn btn-ghost btn-sm" data-back="' + esc(d.__id) + '">Back to use</button>' : "") + "</td></tr>";
      }).join("");
    }
    async function load() {
      try { rows = (await listCol("damaged")).sort(function (a, b) { return String(b.dmgNo).localeCompare(String(a.dmgNo)); }); draw(); }
      catch (e) { body.innerHTML = '<tr><td colspan="9" class="muted">Couldn’t load: ' + esc(errText(e)) + "</td></tr>"; }
    }
    pane.querySelector('[data-f="show"]').addEventListener("change", draw);
    pane.querySelector('[data-f="q"]').addEventListener("input", draw);
    var nb = pane.querySelector("[data-new]");
    if (nb) nb.addEventListener("click", async function () {
      var its = await ownItems();
      var m = modal('<header><h2>Report damaged item</h2><button type="button" class="bb-plain" data-x>Close</button></header>' +
        '<div class="bb-wa-body"><label>Item<input data-f="item" list="bbDmgItems" placeholder="Type code or description"></label><div class="hint" data-oh></div><br>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px"><label>Quantity damaged<input data-f="qty" type="number" min="0" step="any"></label><label>Date found<input data-f="date" type="date" value="' + today() + '"></label>' +
        '<label>Cause<select data-f="cause"><option>Broken / torn in storage</option><option>Water / moisture</option><option>Rust / corrosion</option><option>Damaged on delivery</option><option>Mishandling</option><option>Expired / hardened</option><option>Other</option></select></label>' +
        '<label>Found by<input data-f="by" value="' + esc(meName()) + '"></label></div><br>' +
        '<label>Remarks<input data-f="rem" placeholder="Where it is kept, what happened"></label>' + itemsDatalist("bbDmgItems", its) + "</div>" +
        '<footer><button type="button" class="bb-plain" data-x>Cancel</button><button type="button" class="bb-primary" data-ok>Save</button></footer>');
      var g = function (k) { return m.querySelector('[data-f="' + k + '"]').value.trim(); };
      var codeOf = function () { var c = g("item").split(/\s+/)[0].toUpperCase(); return its[c] ? c : ""; };
      m.querySelector('[data-f="item"]').addEventListener("change", function () { var c = codeOf(); m.querySelector("[data-oh]").textContent = c ? "On hand: " + fq(its[c].qty) + " " + (its[c].uom || "") : "Pick an item from the list."; });
      m.querySelector("[data-ok]").addEventListener("click", async function (ev) {
        var c = codeOf(), q = num(g("qty"));
        if (!c) { toast("Pick an item from the list.", true); return; }
        if (!(q > 0)) { toast("Enter the quantity damaged.", true); return; }
        if (q > num(its[c].qty) + 1e-9) { toast("Only " + fq(its[c].qty) + " " + (its[c].uom || "") + " on hand.", true); return; }
        ev.currentTarget.disabled = true;
        try {
          await FS.addDoc(FS.collection(DB, "damaged"), {
            dmgNo: stamp("DMG"), date: g("date") || today(), code: c, description: its[c].description || "", uom: its[c].uom || "", qty: q, unitCost: num(its[c].unitCost),
            cause: g("cause"), foundBy: g("by"), remarks: g("rem"), status: "Reported", reportedBy: { uid: meUid(), name: meName() }, createdAt: FS.serverTimestamp(),
          });
          m.remove(); toast("Damaged item recorded."); load();
        } catch (err) { ev.currentTarget.disabled = false; toast(errText(err), true); }
      });
    });
    var db = pane.querySelector("[data-dsp]");
    if (db) db.addEventListener("click", function () {
      var open = rows.filter(function (d) { return d.status === "Reported"; });
      if (!open.length) { toast("No reported damaged items to dispose of.", true); return; }
      var m = modal('<header><h2>Request disposal</h2><button type="button" class="bb-plain" data-x>Close</button></header>' +
        '<div class="bb-wa-body"><table class="list"><thead><tr><th></th><th>No.</th><th>Item</th><th class="n">Qty</th><th class="n">Amount</th></tr></thead><tbody>' +
        open.map(function (d) { return '<tr><td><input type="checkbox" data-pick="' + esc(d.__id) + '" checked style="width:auto"></td><td>' + esc(d.dmgNo) + "</td><td>" + esc(d.code + " " + d.description) + '</td><td class="n">' + fq(d.qty) + " " + esc(d.uom) + '</td><td class="n">' + fm(num(d.qty) * num(d.unitCost)) + "</td></tr>"; }).join("") +
        '</tbody></table><br><div style="display:grid;grid-template-columns:1fr 1fr;gap:12px"><label>How<select data-f="method"><option>Scrap / throw away</option><option>Sell as scrap</option><option>Return to supplier</option><option>Burn / bury (as allowed)</option><option>Other</option></select></label>' +
        '<label>Witness<input data-f="wit" placeholder="Who will witness the disposal"></label></div><br><label>Reason<textarea data-f="reason" rows="2" placeholder="Why these can\u2019t be used or repaired"></textarea></label></div>' +
        '<footer><button type="button" class="bb-plain" data-x>Cancel</button><button type="button" class="bb-primary" data-ok>Send to the IM Head</button></footer>');
      m.querySelector("[data-ok]").addEventListener("click", async function (ev) {
        var ids = Array.prototype.map.call(m.querySelectorAll("[data-pick]:checked"), function (c) { return c.dataset.pick; });
        var reason = m.querySelector('[data-f="reason"]').value.trim();
        if (!ids.length) { toast("Tick at least one entry.", true); return; }
        if (!reason) { toast("Give the reason.", true); return; }
        ev.currentTarget.disabled = true;
        try {
          var pick = open.filter(function (d) { return ids.indexOf(d.__id) >= 0; });
          var ref = FS.doc(FS.collection(DB, "disposals")), no = stamp("DSP");
          var batch = FS.writeBatch(DB);
          batch.set(ref, {
            dspNo: no, date: today(), method: m.querySelector('[data-f="method"]').value, witness: m.querySelector('[data-f="wit"]').value.trim(), reason: reason,
            lines: pick.map(function (d) { return { dmgId: d.__id, dmgNo: d.dmgNo, code: d.code, description: d.description, uom: d.uom, qty: num(d.qty), unitCost: num(d.unitCost), amount: r6(num(d.qty) * num(d.unitCost)) }; }),
            totalAmount: r6(pick.reduce(function (a, d) { return a + num(d.qty) * num(d.unitCost); }, 0)),
            requestedBy: { uid: meUid(), name: meName() }, status: "Pending", createdAt: FS.serverTimestamp(),
          });
          pick.forEach(function (d) { batch.update(FS.doc(DB, "damaged", d.__id), { status: "For disposal", dspNo: no, dspId: ref.id }); });
          await batch.commit();
          m.remove(); toast(no + " sent to the IM Head for approval."); load(); refreshBell();
        } catch (err) { ev.currentTarget.disabled = false; toast(errText(err), true); }
      });
    });
    pane.querySelector("[data-rows]").addEventListener("click", async function (e) {
      var b = e.target.closest("[data-back]"); if (!b) return;
      try { await FS.updateDoc(FS.doc(DB, "damaged", b.dataset.back), { status: "Restored", restoredBy: meName(), restoredAt: FS.serverTimestamp() }); toast("Marked back to use."); load(); }
      catch (err) { toast(errText(err), true); }
    });
    load();
  }

  // ---------------- Disposal ----------------
  function drawDisposal(pane) {
    var main = isMain();
    pane.innerHTML =
      '<div class="panel-head"><h2>Disposal</h2></div>' +
      '<p class="hint">Disposal requests made from <b>Damaged items</b>. The IM Head approves; then an admin deducts each line with the Adjust stock screen (reason <b>Damaged</b>), which keeps the cost and the stock card right.</p>' +
      '<div class="bb-tools">' + (main ? '<label>Warehouses<select data-f="scope"><option value="here">This warehouse only</option><option value="all">All warehouses</option></select></label>' : "") +
      '<label>Show<select data-f="show"><option value="">All</option><option value="Pending">Waiting for approval</option><option value="Approved">Approved: deduct stock</option><option value="Disposed">Disposed</option><option value="Rejected">Rejected</option></select></label></div>' +
      '<div class="table-wrap"><table class="list"><thead><tr><th>No.</th>' + (main ? "<th>Warehouse</th>" : "") + '<th>Date</th><th class="n">Lines</th><th class="n">Amount</th><th>How</th><th>Requested by</th><th>Status</th><th></th></tr></thead>' +
      '<tbody data-rows><tr><td colspan="9" class="muted">Loading</td></tr></tbody></table></div>';
    var rows = [], body = pane.querySelector("[data-rows]");
    function draw() {
      var show = pane.querySelector('[data-f="show"]').value;
      var list = rows.filter(function (x) { return !show || x.data.status === show; });
      if (!list.length) { body.innerHTML = '<tr><td colspan="9" class="muted">None.</td></tr>'; return; }
      body.innerHTML = list.map(function (x) {
        var d = x.data, dec = d.decision || {};
        var posted = (d.lines || []).filter(function (l) { return l.adjNo; }).length;
        var pill = d.status === "Pending" ? '<span class="pill pill-warn">Waiting for approval</span>' : d.status === "Approved" ? '<span class="pill pill-warn">Approved</span><span class="sub">' + posted + " of " + (d.lines || []).length + " deducted</span>" :
          d.status === "Disposed" ? '<span class="pill pill-ok">Disposed</span>' : '<span class="pill pill-bad">Rejected</span>';
        return '<tr><td><span class="bb-serial">' + esc(d.dspNo) + "</span></td>" + (main ? "<td>" + esc(x.wh) + "</td>" : "") + "<td>" + fd(d.date) + '</td><td class="n">' + (d.lines || []).length +
          '</td><td class="n">' + fm(d.totalAmount) + "</td><td>" + esc(d.method || "") + "</td><td>" + esc((d.requestedBy || {}).name || "") + "</td>" +
          "<td>" + pill + (dec.by ? '<span class="sub">' + esc(dec.by) + (dec.note ? " · " + esc(dec.note) : "") + "</span>" : "") + "</td>" +
          '<td><button type="button" class="btn ' + ((main && d.status === "Pending") || (d.status === "Approved" && canAdj() && x.wh === cur()) ? "btn-primary" : "btn-ghost") + ' btn-sm" data-open="' + esc(x.path) + '">' +
          (main && d.status === "Pending" ? "Decide" : d.status === "Approved" && canAdj() && x.wh === cur() ? "Deduct stock" : "View") + "</button></td></tr>";
      }).join("");
    }
    async function load() {
      body.innerHTML = '<tr><td colspan="9" class="muted">Loading</td></tr>';
      try {
        var scope = main ? pane.querySelector('[data-f="scope"]').value : "here";
        if (scope === "all") rows = await rpc("fs_all_wh", { p_col: "disposals", p_from: null }) || [];
        else rows = (await listCol("disposals")).map(function (r) { return { path: FS.phys("disposals/" + r.__id), wh: cur(), id: r.__id, data: r }; })
          .sort(function (a, b) { return String(b.data.dspNo).localeCompare(String(a.data.dspNo)); });
        draw();
      } catch (e) { body.innerHTML = '<tr><td colspan="9" class="muted">Couldn’t load: ' + esc(errText(e)) + "</td></tr>"; }
    }
    pane.querySelectorAll("[data-f]").forEach(function (el) { el.addEventListener("change", el.dataset.f === "scope" ? load : draw); });
    body.addEventListener("click", function (e) {
      var b = e.target.closest("[data-open]"); if (!b) return;
      var x = rows.filter(function (r) { return r.path === b.dataset.open; })[0]; if (!x) return;
      var d = x.data, deciding = main && d.status === "Pending", posting = d.status === "Approved" && canAdj() && x.wh === cur();
      var m = modal("<header><h2>Disposal " + esc(d.dspNo) + '</h2><button type="button" class="bb-plain" data-x>Close</button></header><div class="bb-wa-body"><p>' +
        esc(x.wh) + " · " + fd(d.date) + " · " + esc(d.method || "") + (d.witness ? " · witness " + esc(d.witness) : "") + "<br>Reason: " + esc(d.reason || "") + "<br>Requested by " + esc((d.requestedBy || {}).name || "") + "</p>" +
        '<table class="list"><thead><tr><th>Damaged no.</th><th>Item</th><th class="n">Qty</th><th class="n">Amount</th><th>Stock</th></tr></thead><tbody>' +
        (d.lines || []).map(function (l, i) {
          return "<tr><td>" + esc(l.dmgNo) + "</td><td>" + esc(l.code + " " + l.description) + '</td><td class="n">' + fq(l.qty) + " " + esc(l.uom) + '</td><td class="n">' + fm(l.amount) + "</td><td>" +
            (l.adjNo ? '<span class="pill pill-ok">' + esc(l.adjNo) + "</span>" + (l.adjStatus && l.adjStatus !== "Approved" ? '<span class="sub">' + esc(l.adjStatus) + "</span>" : "") :
              posting ? '<button type="button" class="btn btn-primary btn-sm" data-post="' + i + '">Deduct</button>' : "") + "</td></tr>";
        }).join("") + "</tbody></table>" +
        (deciding ? '<br><label>Note (required when rejecting)<textarea data-n rows="2"></textarea></label>' : "") + "</div>" +
        (deciding ? '<footer><button type="button" class="bb-plain" data-x>Cancel</button><button type="button" class="bb-plain" data-no>Reject</button><button type="button" class="bb-primary" data-ok>Approve disposal</button></footer>' : ""));
      if (deciding) {
        var go = async function (ok, btn) {
          btn.disabled = true;
          try { await rpc("fs_disposal_decide", { p_path: x.path, p_ok: ok, p_note: m.querySelector("[data-n]").value.trim() }); m.remove(); toast(d.dspNo + (ok ? " approved. An admin can now deduct the stock." : " rejected.")); load(); refreshBell(); }
          catch (err) { btn.disabled = false; toast(errText(err), true); }
        };
        m.querySelector("[data-ok]").addEventListener("click", function (ev) { go(true, ev.currentTarget); });
        m.querySelector("[data-no]").addEventListener("click", function (ev) { go(false, ev.currentTarget); });
      }
      m.addEventListener("click", function (ev) {
        var pb = ev.target.closest("[data-post]"); if (!pb) return;
        var i = Number(pb.dataset.post), l = d.lines[i];
        setCtx({ type: "adj", no: d.dspNo + "#" + i, wh: cur(), dspId: x.id, dspNo: d.dspNo, idx: i, code: l.code, description: l.description, qty: l.qty,
                 remarks: "Disposal " + d.dspNo + " (" + l.dmgNo + ")", lines: [] });
        m.remove();
        location.hash = "#/adjustments/single";
      });
    });
    load();
  }
  // fill the CW "Adjust stock" form for a disposal line
  var adjFilling = false;
  async function fillAdjForm() {
    var c = getCtx(), form = document.getElementById("adjForm");
    if (!c || c.type !== "adj" || !form || adjFilling || form.dataset.bbFilled === c.no) return;
    var r = hashRoute();
    if (r.page !== "adjustments" || (r.sub && r.sub !== "single")) return;
    adjFilling = true;
    try {
      await new Promise(function (res) { setTimeout(res, 400); });
      setField(form, "mode", "deduct");
      setField(form, "item", c.code + "  " + c.description);
      setField(form, "amount", r6(c.qty));
      setField(form, "reason", "Damaged");
      setField(form, "remarks", c.remarks);
      form.dataset.bbFilled = c.no;
      var old = form.querySelector(".bb-rcv-banner"); if (old) old.remove();
      var ban = document.createElement("div");
      ban.className = "bb-rcv-banner";
      ban.innerHTML = "<div>Deducting <b>" + esc(c.code) + "</b> " + fq(c.qty) + " for disposal <b>" + esc(c.dspNo) + "</b>. Check the quantity, then apply.</div>" +
        '<button type="button" class="btn btn-ghost btn-sm" data-cancel>Cancel</button>';
      form.insertBefore(ban, form.firstChild);
      ban.querySelector("[data-cancel]").addEventListener("click", function () { setCtx(null); ban.remove(); form.dataset.bbFilled = ""; });
    } finally { adjFilling = false; }
  }
  document.addEventListener("submit", function (e) {
    if (!e.target || e.target.id !== "adjForm") return;
    var c = getCtx();
    if (!c || c.type !== "adj" || e.target.dataset.bbFilled !== c.no) return;
    var tries = 0;
    var poll = async function () {
      tries++;
      try {
        var adj = (await listCol("adjustments")).filter(function (a) { return a.remarks === c.remarks && a.code === c.code && a.status !== "Rejected"; })
          .sort(function (a, b) { return num(b.ts) - num(a.ts); })[0];
        if (adj) {
          var snap = await FS.getDoc(FS.doc(DB, "disposals", c.dspId));
          var d = snap.data(), lines = (d.lines || []).slice();
          lines[c.idx] = Object.assign({}, lines[c.idx], { adjNo: adj.adjNo, adjStatus: adj.status, adjId: adj.__id });
          var all = lines.every(function (l) { return l.adjNo; });
          await FS.updateDoc(FS.doc(DB, "disposals", c.dspId), all ? { lines: lines, status: "Disposed", disposedAt: FS.serverTimestamp() } : { lines: lines });
          if (all) {
            var batch = FS.writeBatch(DB);
            lines.forEach(function (l) { batch.update(FS.doc(DB, "damaged", l.dmgId), { status: "Disposed" }); });
            await batch.commit();
          }
          setCtx(null);
          var f = document.getElementById("adjForm"); if (f) { f.dataset.bbFilled = ""; var bn = f.querySelector(".bb-rcv-banner"); if (bn) bn.remove(); }
          toast(adj.adjNo + " recorded for " + c.dspNo + (all ? ". Disposal complete." : ". Deduct the other lines too."));
          refreshBell();
          return;
        }
      } catch (err) { /* try again */ }
      if (tries < 30) setTimeout(poll, 1500);
    };
    setTimeout(poll, 1500);
  }, true);

  // ---------------- Return / backload ----------------
  function centrals() { return info().list.filter(function (w) { return w.type === "central" && w.code !== cur(); }); }
  function drawBackload(pane) {
    pane.innerHTML =
      '<div class="panel-head"><h2>Return / backload</h2>' + (canRecord() ? '<button type="button" class="btn btn-primary" data-new>Return items to Central</button>' : "") + "</div>" +
      '<p class="hint">Unused, excess or defective items going back to a central warehouse. You make a withdrawal slip addressed to that warehouse (business unit <b>BACKLOAD</b>); it shows there under <b>Receive returns</b>, and the stock moves when they receive it.' +
      (flags.wsApproval ? " Like any slip here, it needs approval before release." : "") + "</p>" +
      '<div class="table-wrap"><table class="list"><thead><tr><th>Slip no.</th><th>To</th><th>Released</th><th class="n">Items</th><th class="n">Amount</th><th>Status</th><th></th></tr></thead>' +
      '<tbody data-rows><tr><td colspan="7" class="muted">Loading</td></tr></tbody></table></div>';
    var rows = [], body = pane.querySelector("[data-rows]");
    var nb = pane.querySelector("[data-new]");
    if (nb) nb.addEventListener("click", function () {
      var cs = centrals();
      var m = modal('<header><h2>Return items to Central</h2><button type="button" class="bb-plain" data-x>Close</button></header>' +
        '<div class="bb-wa-body"><label>Return to<select data-f="to">' + cs.map(function (w) { return '<option value="' + esc(w.code + " · " + w.name) + '">' + esc(w.code + " · " + w.name) + "</option>"; }).join("") + "</select></label><br><br>" +
        '<label>Reason<select data-f="why"><option>Excess / unused</option><option>Project finished</option><option>Defective / damaged</option><option>Wrong item delivered</option><option>Other</option></select></label><br><br>' +
        '<label>Remarks<input data-f="rem" placeholder="e.g. Left over after pouring; condition of the items"></label></div>' +
        '<footer><button type="button" class="bb-plain" data-x>Cancel</button><button type="button" class="bb-primary" data-ok>Continue to the withdrawal slip</button></footer>');
      m.querySelector("[data-ok]").addEventListener("click", function () {
        var g = function (k) { return m.querySelector('[data-f="' + k + '"]').value.trim(); };
        setCtx({ type: "bl", no: "BL-" + Date.now(), wh: cur(), to: g("to"), why: g("why"), rem: g("rem"), lines: [] });
        m.remove();
        location.hash = "#/issuance/new";
      });
    });
    async function load() {
      try {
        var cc = centrals().map(function (w) { return w.code; });
        rows = ((await rpc("fs_outgoing", { p_code: cur(), p_from: daysAgo(365) })) || []).filter(function (x) { return cc.indexOf(x.dest) >= 0; });
        if (!rows.length) { body.innerHTML = '<tr><td colspan="7" class="muted">No returns yet.</td></tr>'; return; }
        body.innerHTML = rows.map(function (x) {
          var ls = slipLines(x), amt = ls.reduce(function (a, l) { return a + l.total; }, 0);
          return '<tr><td><span class="bb-serial">' + esc(slipNo(x)) + "</span></td><td>" + esc(x.dest) + "</td><td>" + fd(x.data.date) + '</td><td class="n">' + ls.length + '</td><td class="n">' + fm(amt) + "</td><td>" + statusOf(x).html + "</td>" +
            '<td><button type="button" class="btn btn-ghost btn-sm" data-view="' + esc(x.path) + '">View</button></td></tr>';
        }).join("");
      } catch (e) { body.innerHTML = '<tr><td colspan="7" class="muted">Couldn’t load: ' + esc(errText(e)) + "</td></tr>"; }
    }
    body.addEventListener("click", function (e) {
      var v = e.target.closest("[data-view]");
      if (v) { var x = rows.filter(function (r) { return r.path === v.dataset.view; })[0]; if (x) { x.src = cur(); x.srcName = whName(cur()); viewSlip(x); } }
    });
    load();
  }
  var wsFilling = false;
  async function fillWsForm() {
    var c = getCtx(), form = document.getElementById("wsForm");
    if (!c || c.type !== "bl" || !form || wsFilling || form.dataset.bbFilled === c.no) return;
    var r = hashRoute();
    if (r.page !== "issuance" || (r.sub && r.sub !== "new")) return;
    wsFilling = true;
    try {
      await new Promise(function (res) { setTimeout(res, 400); });
      var set = function (sel, v) { var el = form.querySelector(sel); if (!el) return; el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); };
      set('input[list="sbdl-destSel"]', c.to);
      set('input[list="sbdl-buSel"]', "BACKLOAD");
      set('input[name="remarks"]', "BACKLOAD: " + c.why + (c.rem ? " - " + c.rem : ""));
      form.dataset.bbFilled = c.no;
      var old = form.querySelector(".bb-rcv-banner"); if (old) old.remove();
      var ban = document.createElement("div");
      ban.className = "bb-rcv-banner";
      ban.innerHTML = "<div><b>Return / backload</b> to " + esc(c.to) + ". Add the items being returned (put the condition in the line remarks), then <b style=\"color:inherit\">Save and issue</b>.</div>" +
        '<button type="button" class="btn btn-ghost btn-sm" data-cancel>Cancel</button>';
      form.insertBefore(ban, form.firstChild);
      ban.querySelector("[data-cancel]").addEventListener("click", function () { setCtx(null); ban.remove(); form.dataset.bbFilled = ""; });
    } finally { wsFilling = false; }
  }
  document.addEventListener("submit", function (e) {
    if (!e.target || e.target.id !== "wsForm") return;
    var c = getCtx(); if (!c || c.type !== "bl") return;
    setTimeout(function () {
      // saved when the form was cleared by the app
      var f = document.getElementById("wsForm");
      if (!f || !f.querySelector('input[list="sbdl-destSel"]') || f.querySelector('input[list="sbdl-destSel"]').value !== c.to) {
        setCtx(null); if (f) { f.dataset.bbFilled = ""; var bn = f.querySelector(".bb-rcv-banner"); if (bn) bn.remove(); }
      }
    }, 4000);
  }, true);
})();
