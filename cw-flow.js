/* IM Big Ben: receiving / issuance flow by item type, and item codes for every item.
 *  - Inventory items  = warehouse stock (M series codes): received on the CW Receive delivery, released on a WS.
 *  - Non-inventory items = Special PO of a project (N series codes): encoded and received in Receiving, released on an MDR or TS.
 *  - No Purchase Orders menu: its screens (the CW's own) sit under Receiving and Issuance.
 *      Receiving › Receive delivery: Item type Inventory / Non-inventory (Special PO)
 *      Receiving › Receiving reports: Inventory / Non-inventory (Special PO deliveries, Receiving Log)
 *      Receiving › Special PO monitoring: encode the Special PO and see what is still to be delivered
 *      Issuance › Issue items: WS / MDR / TS; MDR and TS load a PO by its number
 *      Issuance › MDR / TS slips
 *  - Item codes: typing a description shows the code it already has; a new item gets the next code of its category
 *    (from the server, never two alike). The code goes in front of the description: "NPL10023 · Gate valve 2in".
 *  - Tools (category Tools) on an MDR / TS carry a Tool ID per piece (in the line's remarks); the receiving
 *    warehouse puts them in its Tools register.
 */
(function () {
  "use strict";
  var FS = window.__FS;
  if (!FS || !FS.warehouse) return;
  var W = FS.warehouse, user = null;
  var prevSubnav = window.__subnav;
  window.__subnav = function (page, u) { user = u || user; return typeof prevSubnav === "function" ? prevSubnav(page, u) : []; };

  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var info = function () { return W.info() || { list: [], allowed: [] }; };
  var cur = function () { return W.current(); };
  var me = function () { return user || info().me || {}; };
  var canRecord = function () { var r = me().role; return r === "admin" || r === "warehouseman"; };
  var isMain = function () { var m = info().me; return !!(m && m.role === "admin" && m.allWarehouses && m.active !== false); };
  var errText = function (e) { return (e && (e.message || e.error_description)) || String(e); };
  var rpc = async function (fn, args) { var r = await FS.client().rpc(fn, args); if (r.error) throw r.error; return r.data; };
  function toast(msg, bad) {
    var box = document.getElementById("bbToasts");
    if (!box) { box = document.createElement("div"); box.id = "bbToasts"; document.body.appendChild(box); }
    var t = document.createElement("div"); t.className = "bb-toast" + (bad ? " bad" : ""); t.textContent = msg; box.appendChild(t);
    setTimeout(function () { t.remove(); }, bad ? 9000 : 6000);
  }
  var CODE_RE = /^([A-Z]{3}\d{5}) · (.*)$/;
  var TOOL_ID_RE = /^[A-Z]{3}\d{5}$/;
  function splitCode(v) { var m = CODE_RE.exec(String(v || "").trim()); return m ? { code: m[1], description: m[2] } : { code: "", description: String(v || "").trim() }; }
  window.__bbSplitCode = splitCode;

  // ------------------------------------------------------------------ route helpers
  function route() { var h = location.hash.replace(/^#\/?/, "").split("?")[0].split("/"); return { page: h[0] || "dashboard", sub: h[1] || "" }; }
  function query(k) { var m = new RegExp("[?&]" + k + "=([^&]*)").exec(location.hash); return m ? decodeURIComponent(m[1]) : ""; }
  // the PO screens and where each one lives now
  var PO_HOME = { orders: "receiving", receive: "receiving", monitor: "receiving", release: "issuance", relmon: "issuance" };
  var PO_SUB = { orders: "bb-spo", receive: "receiving/new", monitor: "receiving/list", release: "issuance/new", relmon: "bb-relmon" };
  var LABEL = { receiving: "Receiving", issuance: "Issuance" };

  var css = document.createElement("style");
  css.textContent =
    '#side nav a[data-route="purchaseorders"],#side nav a[data-parent="purchaseorders"]{display:none!important}' +
    ".side nav a.bb-cur:not(.nav-sub){background:#E8A317;color:#1E1503;margin:2px 10px;padding:9px 10px;border-radius:10px;font-weight:600}.side nav a.bb-cur:not(.nav-sub)::before{display:none}" +
    "body.bb-po #view .tabs{display:none!important}body.bb-po #view .po-note{display:none}" +
    ".bb-type{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 14px;padding:10px 12px;border:1px solid var(--line,#ddd);border-radius:12px;background:var(--panel,#fff)}" +
    ".bb-type b{margin-right:6px;font-size:13px}.bb-type .hint{margin:0 0 0 6px}" +
    ".bb-type button{border:1px solid var(--line,#ccc);background:transparent;color:inherit;border-radius:999px;padding:7px 14px;font:inherit;font-weight:600;cursor:pointer}" +
    '.bb-type button[aria-pressed="true"]{background:#E8A317;border-color:#E8A317;color:#1E1503}' +
    ".bb-po-load{display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;margin:0 0 10px}.bb-po-load label{display:flex;flex-direction:column;gap:4px;font-size:13px;font-weight:600}" +
    ".bb-po-load input{padding:9px 10px;border:1px solid var(--line,#ccc);border-radius:8px;font:inherit;background:var(--panel,#fff);color:inherit;min-width:220px}" +
    "#bbIc{position:absolute;z-index:9999;min-width:340px;max-width:560px;background:var(--panel,#fff);color:var(--ink,#1f1f1f);border:1px solid var(--line,#ccc);border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.18);padding:8px;font-size:13px}" +
    "#bbIc .row{display:flex;gap:8px;align-items:center;justify-content:space-between;padding:6px;border-radius:7px}#bbIc .row:hover{background:var(--panel-2,#f4f4f4)}" +
    "#bbIc .ok{color:var(--ok,#1F7A3A);font-weight:700}#bbIc .code{font-family:ui-monospace,Menlo,Consolas,monospace;font-weight:700;color:var(--serial,#C4281C)}" +
    "#bbIc .sec{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;opacity:.6;margin:6px 6px 2px}" +
    "#bbIc select{padding:6px 8px;border:1px solid var(--line,#ccc);border-radius:7px;font:inherit;background:var(--panel,#fff);color:inherit}" +
    "#bbIc button{border:1px solid var(--line,#ccc);background:transparent;color:inherit;border-radius:7px;padding:4px 10px;font:inherit;cursor:pointer;white-space:nowrap}" +
    "#bbIc button.pri{background:#E8A317;border-color:#E8A317;color:#1E1503;font-weight:700}" +
    "input.bb-coded{border-color:var(--ok,#1F7A3A)!important;box-shadow:inset 3px 0 0 var(--ok,#1F7A3A)}input.bb-uncoded{box-shadow:inset 3px 0 0 #E8A317}";
  document.head.appendChild(css);

  // ------------------------------------------------------------------ sidebar
  function link(route, parent, label) {
    var a = document.createElement("a");
    a.href = "#/" + route; a.className = "nav-sub"; a.dataset.bbParent = parent; a.dataset.bbRoute = route; a.dataset.parent = "bb-" + parent;
    a.innerHTML = "<span>" + esc(label) + "</span>";
    return a;
  }
  function ensureNav() {
    var nav = document.querySelector("#side nav");
    if (!nav || nav.querySelector("[data-bb-spo]")) return;
    var rl = nav.querySelector('a[data-route="receiving/list"]'), il = nav.querySelector('a[data-route="issuance/list"]');
    if (!rl || !il) return;
    var a1 = link("purchaseorders/orders", "receiving", "Special PO monitoring"); a1.setAttribute("data-bb-spo", ""); a1.dataset.route = "bb-spo";
    rl.parentNode.insertBefore(a1, rl.nextSibling);
    var a2 = link("purchaseorders/relmon", "issuance", "MDR / TS slips"); a2.dataset.route = "bb-relmon";
    il.parentNode.insertBefore(a2, il.nextSibling);
  }
  var applying = false;
  function setIf(el, cls, on) { if (el.classList.contains(cls) !== on) el.classList.toggle(cls, on); }
  function setCur(el, on) { if (on) { if (el.getAttribute("aria-current") !== "page") el.setAttribute("aria-current", "page"); } else if (el.hasAttribute("aria-current")) el.removeAttribute("aria-current"); }
  function apply() {
    if (applying) return;
    applying = true;
    try {
      ensureNav();
      var r = route(), po = r.page === "purchaseorders", home = po ? PO_HOME[r.sub] || "receiving" : r.page;
      setIf(document.body, "bb-po", po);
      document.querySelectorAll("#side nav a[data-bb-parent]").forEach(function (a) { setIf(a, "sb-open", a.dataset.bbParent === home); });
      if (po) {
        var subRoute = PO_SUB[r.sub] || "bb-spo";
        document.querySelectorAll("#side nav a").forEach(function (a) {
          var rt = a.dataset.route || "";
          if (a.classList.contains("nav-sub")) {
            var par = a.dataset.bbParent || a.dataset.parent;
            if (par === home && !a.dataset.bbParent) setIf(a, "sb-open", true);
            setCur(a, rt === subRoute);
          } else setIf(a, "bb-cur", rt === home); // own class: the sub-menu code reads aria-current of the main link as "the page"
        });
        var t = document.getElementById("pageTitle");
        if (t && t.textContent !== LABEL[home]) t.textContent = LABEL[home];
        var dt = LABEL[home] + " | IM Big Ben";
        if (document.title !== dt) document.title = dt;
      } else {
        document.querySelectorAll("#side nav a[data-bb-parent]").forEach(function (a) { setCur(a, false); });
        document.querySelectorAll("#side nav a.bb-cur").forEach(function (a) { a.classList.remove("bb-cur"); });
      }
      decorate(r);
    } finally { applying = false; }
  }
  var t0 = null;
  function soon() { clearTimeout(t0); t0 = setTimeout(apply, 50); }
  // the CW rewrites the address when it opens a tab, so the wanted document is read as soon as the address changes
  var wantDoc = query("doc");
  window.addEventListener("hashchange", function () { docPicked = false; wantDoc = query("doc"); soon(); });
  new MutationObserver(function (muts) {
    if (applying) return;
    for (var i = 0; i < muts.length; i++) {
      var x = muts[i].target;
      if (x && x.closest && (x.closest("#bbIc") || x.closest("#bbToasts") || x.closest(".bb-type") || x.id === "clockTime" || x.closest(".clock"))) continue;
      soon(); return;
    }
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "aria-current"] });
  // a click on one of our links while on the same CW page must still change page
  document.addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest("#side nav a[data-bb-route]");
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
    e.preventDefault(); e.stopPropagation();
    location.hash = "#/" + a.dataset.bbRoute;
  }, true);

  // ------------------------------------------------------------------ type switches on the screens
  function typeBar(id, label, choices, hint) {
    var d = document.createElement("div");
    d.className = "bb-type"; d.id = id;
    d.innerHTML = "<b>" + esc(label) + "</b>" + choices.map(function (c) {
      return '<button type="button" data-go="' + esc(c.go) + '" aria-pressed="' + (c.on ? "true" : "false") + '">' + esc(c.l) + "</button>";
    }).join("") + (hint ? '<span class="hint">' + hint + "</span>" : "");
    d.addEventListener("click", function (e) {
      var b = e.target.closest("[data-go]"); if (!b) return;
      if (b.getAttribute("aria-pressed") === "true") return;
      if (b.dataset.go.charAt(0) === "!") { pickDoc(b.dataset.go.slice(1)); return; }
      location.hash = b.dataset.go;
    });
    return d;
  }
  // the bar goes inside the screen's own form / section (the sub-menus hide anything else on the page)
  function place(bar, host) {
    var old = document.getElementById(bar.id);
    if (old) {
      if (old.parentNode === host && host.firstElementChild === old) {
        if (old.innerHTML !== bar.innerHTML) { old.innerHTML = bar.innerHTML; }
        return old;
      }
      old.remove();
    }
    host.insertBefore(bar, host.firstChild);
    return bar;
  }
  var RCV_TYPES = function (on) {
    return [{ l: "Inventory items (warehouse stocks)", go: "#/receiving/new", on: on === "inv" }, { l: "Non-inventory items (Special PO)", go: "#/purchaseorders/receive", on: on === "non" }];
  };
  var LIST_TYPES = function (on) {
    return [{ l: "Inventory items", go: "#/receiving/list", on: on === "inv" }, { l: "Non-inventory items (Special PO deliveries)", go: "#/purchaseorders/monitor", on: on === "non" }];
  };
  var DOCS = function (on) {
    return [{ l: "WS · Withdrawal slip", go: "#/issuance/new", on: on === "WS" }, { l: "MDR", go: on === "WS" ? "#/purchaseorders/release?doc=MDR" : "!MDR", on: on === "MDR" },
            { l: "TS · Transfer slip", go: on === "WS" ? "#/purchaseorders/release?doc=TS" : "!TS", on: on === "TS" }];
  };
  function visible(el) { return el && !el.closest(".sb-off") && el.offsetParent !== null; }

  function decorate(r) {
    if (!canRecord() && !(r.page === "receiving" && r.sub === "list") && !(r.page === "purchaseorders" && r.sub === "monitor")) return;
    if (r.page === "receiving" && (r.sub === "new" || r.sub === "")) {
      var f = document.getElementById("rrForm");
      if (f && visible(f)) place(typeBar("bbTypeRcv", "Item type:", RCV_TYPES("inv"), "Inventory items go into this warehouse’s stocks."), f);
    }
    if (r.page === "receiving" && r.sub === "list") {
      var h = Array.prototype.filter.call(document.querySelectorAll("#view h2"), function (x) { return /Receiving reports/.test(x.textContent) && visible(x); })[0];
      var sec = h && (h.closest("section") || h.parentNode);
      if (sec) place(typeBar("bbTypeList", "Item type:", LIST_TYPES("inv")), sec);
    }
    if (r.page === "issuance" && (r.sub === "new" || r.sub === "")) {
      var w = document.getElementById("wsForm");
      if (w && visible(w)) place(typeBar("bbDocs", "Document:", DOCS("WS"), "WS for inventory items (stocks) · MDR / TS for non-inventory items (Special PO)."), w);
    }
    if (r.page !== "purchaseorders") return;
    if (r.sub === "receive") {
      var pf = document.getElementById("poForm");
      if (pf) {
        place(typeBar("bbTypeRcv", "Item type:", RCV_TYPES("non"), "Special PO items wait here until released to the project on an MDR or TS; they don’t go into stocks."), pf);
        var po = pf.querySelector('[name="poNo"]'); if (po) po.placeholder = "Type the PO# to load its items";
      }
    }
    if (r.sub === "monitor") {
      var mp = document.querySelector('#view [data-pane="monitor"]');
      if (mp) place(typeBar("bbTypeList", "Item type:", LIST_TYPES("non")), mp);
    }
    if (r.sub === "orders") {
      var op = document.querySelector('#view [data-pane="orders"]');
      if (op) {
        if (op.hidden) { var tab = document.querySelector('#view .tabs [data-tab="orders"]'); if (tab) tab.click(); }
        var oh = document.getElementById("ordTitle");
        if (oh && oh.textContent === "Encode purchase order") oh.textContent = "Encode Special PO";
      }
    }
    if (r.sub === "release") decorateRelease();
  }

  // ------------------------------------------------------------------ MDR / TS: load a PO by its number
  var docPicked = false;
  function pickDoc(doc) {
    var f = document.getElementById("relForm");
    if (!f || !f.docType) return;
    if (f.docType.value !== doc) { f.docType.value = doc; f.docType.dispatchEvent(new Event("change", { bubbles: true })); }
    var bar = document.getElementById("bbDocs");
    if (bar) bar.querySelectorAll("[data-go]").forEach(function (b) { b.setAttribute("aria-pressed", String(b.textContent.indexOf(doc) === 0 || b.textContent.indexOf(doc + " ") === 0)); });
  }
  function decorateRelease() {
    var pane = document.getElementById("relPane"), f = document.getElementById("relForm");
    if (!pane || !f) return;
    var doc = f.docType.value;
    if (!docPicked && wantDoc) { docPicked = true; doc = wantDoc === "TS" ? "TS" : "MDR"; wantDoc = ""; pickDoc(doc); }
    var head = pane.querySelector(".slip-head");
    place(typeBar("bbDocs", "Document:", DOCS(doc), "WS for inventory items (stocks) · MDR / TS for non-inventory items (Special PO)."), pane);
    var dsel = f.docType && f.docType.closest("label");
    if (dsel && !dsel.hidden) dsel.hidden = true;
    if (!document.getElementById("bbPoLoad") && head) {
      var d = document.createElement("div");
      d.className = "bb-po-load"; d.id = "bbPoLoad";
      d.innerHTML = '<label>PO# to release<input id="bbPoNo" placeholder="Type the PO number" autocomplete="off"></label><span class="hint" id="bbPoHint">Its received items with a balance are ticked below with the full balance; lower a quantity for a partial release.</span>';
      head.parentNode.insertBefore(d, head.nextSibling);
      d.querySelector("#bbPoNo").addEventListener("change", loadPo);
      d.querySelector("#bbPoNo").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); loadPo(); } });
    }
    // warehouses in the To list, so the other warehouse can receive the MDR / TS into its stocks
    var bu = f.querySelector('[name="businessUnit"]');
    if (bu && !bu.querySelector("option[data-wh]")) {
      var first = bu.querySelector("option:not([value=''])");
      var og = document.createElement("optgroup"); og.label = "Warehouses in the system (goes into their stocks)";
      info().list.forEach(function (w) {
        if (w.code === cur()) return;
        var o = document.createElement("option"); o.value = w.code + " · " + w.name; o.textContent = w.code + " · " + w.name; o.dataset.wh = "1"; og.appendChild(o);
      });
      if (og.children.length) bu.insertBefore(og, first || null);
    }
  }
  function loadPo() {
    var v = (document.getElementById("bbPoNo") || {}).value || "";
    v = v.trim();
    var find = document.getElementById("relFind"), hint = document.getElementById("bbPoHint");
    if (!find) return;
    find.value = v; find.dispatchEvent(new Event("input", { bubbles: true }));
    if (!v) return;
    setTimeout(function () {
      var rows = Array.prototype.filter.call(document.querySelectorAll("#relRows tr[data-k]"), function (tr) {
        var td = tr.children[2]; return td && td.textContent.trim().toLowerCase() === v.toLowerCase();
      });
      if (!rows.length) { if (hint) hint.innerHTML = "<b>No received items with a balance on PO " + esc(v) + ".</b> Check the number, or receive the delivery first (Receiving › Receive delivery › Non-inventory)."; return; }
      var td = rows[0].children, keys = rows.map(function (tr) { return tr.dataset.k; });
      // ticking redraws the table: find each row again before ticking it
      keys.forEach(function (k) {
        var tr = Array.prototype.filter.call(document.querySelectorAll("#relRows tr[data-k]"), function (x) { return x.dataset.k === k; })[0];
        var cb = tr && tr.querySelector(".rk"); if (cb && !cb.checked) cb.click();
      });
      var bu = document.querySelector('#relForm [name="businessUnit"]');
      if (hint) hint.innerHTML = "<b>PO " + esc(v) + "</b> · " + esc(td[3].textContent) + " · project " + esc(td[6].textContent) + ": " + keys.length + " item(s) ticked with their balance. Pick where it goes (To), fill in the details, then Save release." +
        (rows.some(function (tr) { return /^NTL\d{5}/.test(tr.children[4].textContent.trim()); }) ? " <b>Tools: type the Tool ID of each piece in Remarks</b> (e.g. GRN00012, GRN00013)." : "") +
        (bu && !bu.value ? "" : "");
    }, 120);
  }
  // tools need a Tool ID per piece, typed in the line's remarks
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("#relSave");
    if (!b) return;
    var bad = [];
    document.querySelectorAll("#relRows tr[data-k]").forEach(function (tr) {
      var cb = tr.querySelector(".rk"); if (!cb || !cb.checked) return;
      var desc = tr.children[4] ? tr.children[4].textContent.trim() : "", c = splitCode(desc).code;
      if (c.slice(0, 3) !== "NTL") return;
      var qty = Number((tr.querySelector(".rq") || {}).value) || 0, ids = String((tr.querySelector(".rn") || {}).value || "").toUpperCase().split(/[\s,;]+/).filter(Boolean);
      var wrong = ids.filter(function (x) { return !TOOL_ID_RE.test(x); });
      if (qty !== Math.round(qty)) bad.push(desc + ": tools are released by the piece (whole numbers).");
      else if (ids.length !== qty || wrong.length || new Set(ids).size !== ids.length)
        bad.push(desc + ": type " + qty + " Tool ID(s) in Remarks, one per piece (3 letters + 5 digits, e.g. GRN00012, GRN00013)" + (wrong.length ? "; not valid: " + wrong.join(", ") : "") + ".");
      else { var rn = tr.querySelector(".rn"); if (rn && rn.value !== ids.join(", ")) { rn.value = ids.join(", "); rn.dispatchEvent(new Event("input", { bubbles: true })); } }
    });
    if (bad.length) { e.preventDefault(); e.stopImmediatePropagation(); toast(bad.join(" "), true); }
  }, true);

  // ------------------------------------------------------------------ item codes while typing
  var series = null, seriesAt = 0;
  async function getSeries(force) {
    if (!series || force || Date.now() - seriesAt > 60000) { series = await rpc("fs_ic_series", { p_type: "non-inventory" }); seriesAt = Date.now(); }
    return series;
  }
  var box = null, boxFor = null, seq = 0, tm = null;
  function closeBox() { if (box) box.remove(); box = null; boxFor = null; }
  function openBox(input) {
    if (!box) { box = document.createElement("div"); box.id = "bbIc"; document.body.appendChild(box); }
    boxFor = input;
    var r = input.getBoundingClientRect();
    box.style.left = Math.max(8, r.left + window.scrollX) + "px";
    box.style.top = (r.bottom + window.scrollY + 4) + "px";
    return box;
  }
  function uomInput(input) { var tr = input.closest("tr"); return tr && (tr.querySelector(".ou") || tr.querySelector(".pu")); }
  function useItem(input, it) {
    input.value = it.code + " · " + it.description;
    var u = uomInput(input); if (u && !u.value.trim() && it.uom) { u.value = it.uom; u.dispatchEvent(new Event("input", { bubbles: true })); }
    input.dispatchEvent(new Event("input", { bubbles: true }));
    mark(input);
    closeBox();
  }
  function mark(input) {
    var c = splitCode(input.value).code;
    input.classList.toggle("bb-coded", !!c);
    input.classList.toggle("bb-uncoded", !c && !!input.value.trim());
    input.title = c ? "Item code " + c : input.value.trim() ? "No item code yet: pick the item or make its code" : "";
  }
  function isIcInput(el) {
    if (!el || el.tagName !== "INPUT" || el.readOnly) return false;
    return (el.classList.contains("od") && el.closest("#ordLines")) || (el.classList.contains("pd") && el.closest("#poLines"));
  }
  async function search(input) {
    var my = ++seq, raw = input.value, s = splitCode(raw);
    mark(input);
    if (s.code || s.description.length < 2) { if (boxFor === input) closeBox(); return; }
    var res, ser;
    try { var both = await Promise.all([rpc("fs_ic_find", { p_type: "non-inventory", p_q: s.description, p_limit: 6 }), getSeries()]); res = both[0]; ser = both[1]; }
    catch (e) { return; }
    if (my !== seq || document.activeElement !== input && boxFor !== input) return;
    var b = openBox(input), html = "";
    if (res.exact) {
      html += '<div class="sec">Already has a code</div><div class="row"><span><span class="ok">✔</span> <span class="code">' + esc(res.exact.code) + "</span> · " + esc(res.exact.description) + ' <span class="muted">· ' + esc(res.exact.uom || "") + " · " + esc(res.exact.category) + '</span></span><button type="button" class="pri" data-use="x">Use</button></div>';
    } else {
      if ((res.similar || []).length) {
        html += '<div class="sec">Is it one of these?</div>' + res.similar.map(function (it, i) {
          return '<div class="row"><span><span class="code">' + esc(it.code) + "</span> · " + esc(it.description) + ' <span class="muted">· ' + esc(it.uom || "") + "</span></span><button type=\"button\" data-use=\"" + i + '">Use</button></div>';
        }).join("");
      }
      html += '<div class="sec">New item</div><div class="row"><span>Category <select data-cat><option value="">Select…</option>' + ser.map(function (x) { return '<option value="' + esc(x.category) + '" data-next="' + esc(x.next) + '">' + esc(x.category) + "</option>"; }).join("") +
        '</select> &nbsp;New code: <span class="code" data-nx>–</span></span><button type="button" class="pri" data-new disabled>Make code</button></div>';
    }
    b.innerHTML = html;
    var cat = b.querySelector("[data-cat]");
    if (cat) cat.addEventListener("change", async function () {
      var nb = b.querySelector("[data-new]"), nx = b.querySelector("[data-nx]");
      nb.disabled = !cat.value;
      if (!cat.value) { nx.textContent = "–"; return; }
      nx.textContent = cat.selectedOptions[0].dataset.next || "–";
      try { var fresh = await getSeries(true); var x = fresh.filter(function (q) { return q.category === cat.value; })[0]; nx.textContent = x ? x.next : "–"; } catch (e) { nx.textContent = cat.selectedOptions[0].dataset.next; }
    });
    b.onmousedown = function (e) { if (e.target.tagName !== "SELECT" && e.target.tagName !== "OPTION") e.preventDefault(); };
    b.onclick = async function (e) {
      var u = e.target.closest("[data-use]"), n = e.target.closest("[data-new]");
      if (u) { useItem(input, u.dataset.use === "x" ? res.exact : res.similar[Number(u.dataset.use)]); return; }
      if (n && !n.disabled) {
        n.disabled = true;
        var shown = b.querySelector("[data-nx]").textContent, um = uomInput(input);
        try {
          var it = await rpc("fs_ic_add", { p_type: "non-inventory", p_category: cat.value, p_description: s.description, p_uom: um ? um.value.trim() : "", p_wh: cur() });
          series = null;
          useItem(input, it);
          toast(it.existing ? "This item already has a code: " + it.code + "." : "New item code " + it.code + (/^[A-Z]{3}\d{5}$/.test(shown) && shown !== it.code ? " (" + shown + " was taken a moment ago)" : "") + ". The IM Head will review it.");
        } catch (err) { n.disabled = false; toast(errText(err), true); }
      }
    };
  }
  document.addEventListener("input", function (e) {
    if (!isIcInput(e.target)) return;
    var input = e.target; clearTimeout(tm); tm = setTimeout(function () { search(input); }, 250);
  });
  document.addEventListener("focusin", function (e) { if (isIcInput(e.target)) { mark(e.target); if (!splitCode(e.target.value).code && e.target.value.trim()) search(e.target); } });
  document.addEventListener("focusout", function (e) {
    if (!isIcInput(e.target)) return;
    var input = e.target;
    setTimeout(function () { if (box && box.contains(document.activeElement)) return; if (boxFor === input) closeBox(); }, 150);
    // an exact match is used by itself when leaving the field
    var s = splitCode(input.value);
    if (!s.code && s.description.length >= 2) rpc("fs_ic_find", { p_type: "non-inventory", p_q: s.description, p_limit: 1 }).then(function (r) {
      if (r && r.exact && splitCode(input.value).description === s.description && !splitCode(input.value).code) useItem(input, r.exact);
    }, function () {});
  });
  window.addEventListener("scroll", function () { if (boxFor) openBox(boxFor); }, true);
  // every line must carry its code before the PO / delivery is saved
  document.addEventListener("submit", function (e) {
    var f = e.target;
    if (!f || (f.id !== "ordForm" && f.id !== "poForm")) return;
    var sel = f.id === "ordForm" ? "#ordLines .od" : "#poLines .pd";
    var missing = Array.prototype.filter.call(f.querySelectorAll(sel), function (i) { return i.value.trim() && !splitCode(i.value).code; });
    f.querySelectorAll(sel).forEach(function (i) {
      var c = splitCode(i.value).code, u = uomInput(i);
      if (c && u && u.value.trim()) rpc("fs_ic_set_uom", { p_code: c, p_uom: u.value.trim() }).catch(function () {});
    });
    missing.forEach(mark);
    if (missing.length) {
      e.preventDefault(); e.stopImmediatePropagation();
      toast("Give every item its code first: " + missing.map(function (i) { return "“" + i.value.trim() + "”"; }).join(", ") + ". Click the description and pick the item, or pick a category and Make code.", true);
      missing[0].focus();
    }
  }, true);
  setInterval(function () { document.querySelectorAll("#ordLines .od, #poLines .pd").forEach(mark); }, 1500);

  // ------------------------------------------------------------------ Items › Non-inventory items (IM Head reviews new codes)
  window.__bbDrawCodes = function (pane) {
    pane.innerHTML = '<div class="panel-head"><h2>Non-inventory items (Special PO)</h2>' + (canRecord() ? '<button type="button" class="btn btn-primary" data-add>Add item</button>' : "") + "</div>" +
      '<p class="hint">Item codes of non-inventory items (N series), shared by every warehouse. A new item gets the next code of its category the moment it is made; the IM Head reviews new ones (fix the description or unit, then mark reviewed).</p>' +
      '<div class="bb-tools"><label>Category<select data-f="cat"><option value="">All</option></select></label><label>Show<select data-f="rv"><option value="">All</option><option value="new">Not yet reviewed</option></select></label>' +
      '<label class="grow">Find<input data-f="q" placeholder="Code or description"></label><button type="button" class="btn btn-ghost" data-x>Export to Excel</button></div>' +
      '<p class="hint" data-sum></p><div class="table-wrap"><table class="list"><thead><tr><th>Code</th><th>Description</th><th>Unit</th><th>Category</th><th>Made by</th><th>Status</th><th></th></tr></thead><tbody data-rows><tr><td colspan="7" class="muted">Loading</td></tr></tbody></table></div>';
    var rows = [], body = pane.querySelector("[data-rows]");
    function draw() {
      var c = pane.querySelector('[data-f="cat"]').value, rv = pane.querySelector('[data-f="rv"]').value, q = pane.querySelector('[data-f="q"]').value.trim().toLowerCase();
      var list = rows.filter(function (x) { return (!c || x.category === c) && (!rv || !x.reviewed) && (!q || (x.code + " " + x.description).toLowerCase().indexOf(q) >= 0); });
      pane.querySelector("[data-sum]").textContent = rows.length + " item(s) · " + rows.filter(function (x) { return !x.reviewed; }).length + " not yet reviewed";
      body.innerHTML = list.length ? list.map(function (x) {
        return '<tr><td><span class="bb-serial">' + esc(x.code) + "</span></td><td>" + esc(x.description) + "</td><td>" + esc(x.uom) + "</td><td>" + esc(x.category) + "</td><td>" + esc(x.createdBy || "") + '<span class="sub">' + esc(x.createdWh || "") + " · " + esc(String(x.createdAt || "").slice(0, 10)) + "</span></td>" +
          "<td>" + (x.reviewed ? '<span class="pill pill-ok">Reviewed</span>' : '<span class="pill pill-warn">New</span>') + "</td><td>" + (isMain() ? '<button type="button" class="btn btn-ghost btn-sm" data-e="' + esc(x.code) + '">' + (x.reviewed ? "Edit" : "Review") + "</button>" : "") + "</td></tr>";
      }).join("") : '<tr><td colspan="7" class="muted">' + (rows.length ? "Nothing matches." : "No non-inventory items yet. They are made while encoding a Special PO.") + "</td></tr>";
    }
    async function load() {
      try {
        rows = (await rpc("fs_ic_list", { p_type: "non-inventory" })) || [];
        var ser = await getSeries(true), sel = pane.querySelector('[data-f="cat"]'), v = sel.value;
        sel.innerHTML = '<option value="">All</option>' + ser.map(function (x) { return "<option" + (x.category === v ? " selected" : "") + ">" + esc(x.category) + "</option>"; }).join("");
        draw();
      } catch (e) { body.innerHTML = '<tr><td colspan="7" class="muted">Couldn’t load: ' + esc(errText(e)) + "</td></tr>"; }
    }
    pane.querySelectorAll("[data-f]").forEach(function (el) { el.addEventListener(el.tagName === "INPUT" ? "input" : "change", draw); });
    pane.querySelector("[data-x]").addEventListener("click", function () {
      if (!window.XLSX) return toast("Excel export isn’t available.", true);
      var ws = window.XLSX.utils.json_to_sheet(rows.map(function (x) { return { Code: x.code, Description: x.description, Unit: x.uom, Category: x.category, "Made by": x.createdBy, Warehouse: x.createdWh, Date: String(x.createdAt || "").slice(0, 10), Reviewed: x.reviewed ? "Yes" : "No" }; }));
      var wb = window.XLSX.utils.book_new(); window.XLSX.utils.book_append_sheet(wb, ws, "Non-inventory items");
      window.XLSX.writeFile(wb, "Non-inventory-items.xlsx");
    });
    body.addEventListener("click", function (e) {
      var b = e.target.closest("[data-e]"); if (!b) return;
      var x = rows.filter(function (r) { return r.code === b.dataset.e; })[0];
      var back = document.createElement("div"); back.className = "bb-wa-back";
      back.innerHTML = '<div class="bb-wa bb-md" role="dialog" aria-modal="true"><header><h2>' + esc(x.code) + " · " + esc(x.category) + '</h2><button type="button" class="bb-plain" data-c>Close</button></header>' +
        '<div class="bb-wa-body"><label>Description<input data-d value="' + esc(x.description) + '"></label><br><br><label>Unit<input data-u value="' + esc(x.uom) + '"></label>' +
        '<p class="hint">The code stays the same. Documents already saved keep the description they were saved with.</p></div>' +
        '<footer><button type="button" class="bb-plain" data-c>Cancel</button><button type="button" class="bb-primary" data-s>Save and mark reviewed</button></footer></div>';
      document.body.appendChild(back);
      back.addEventListener("click", async function (ev) {
        if (ev.target === back || ev.target.closest("[data-c]")) { back.remove(); return; }
        if (!ev.target.closest("[data-s]")) return;
        try { await rpc("fs_ic_review", { p_code: x.code, p_description: back.querySelector("[data-d]").value, p_uom: back.querySelector("[data-u]").value, p_reviewed: true }); back.remove(); toast(x.code + " reviewed."); load(); }
        catch (err) { toast(errText(err), true); }
      });
    });
    var add = pane.querySelector("[data-add]");
    if (add) add.addEventListener("click", async function () {
      var ser = await getSeries(true);
      var back = document.createElement("div"); back.className = "bb-wa-back";
      back.innerHTML = '<div class="bb-wa bb-md" role="dialog" aria-modal="true"><header><h2>Add non-inventory item</h2><button type="button" class="bb-plain" data-c>Close</button></header>' +
        '<div class="bb-wa-body"><label>Description<input data-d placeholder="e.g. Gate valve 2in brass"></label><p class="hint" data-m></p><label>Unit<input data-u placeholder="e.g. pc"></label><br><br>' +
        '<label>Category<select data-cat><option value="">Select…</option>' + ser.map(function (s) { return '<option data-next="' + esc(s.next) + '">' + esc(s.category) + "</option>"; }).join("") + '</select></label><p class="hint">New code: <b class="bb-serial" data-n>–</b></p></div>' +
        '<footer><button type="button" class="bb-plain" data-c>Cancel</button><button type="button" class="bb-primary" data-s>Make code</button></footer></div>';
      document.body.appendChild(back);
      var dI = back.querySelector("[data-d]"), tmr = null;
      dI.addEventListener("input", function () {
        clearTimeout(tmr);
        tmr = setTimeout(async function () {
          var r = await rpc("fs_ic_find", { p_type: "non-inventory", p_q: dI.value, p_limit: 5 }).catch(function () { return null; });
          var m = back.querySelector("[data-m]");
          if (!r) { m.textContent = ""; return; }
          m.innerHTML = r.exact ? "✔ Already has a code: <b>" + esc(r.exact.code) + "</b> · " + esc(r.exact.description) : (r.similar || []).length ? "Look-alikes: " + r.similar.map(function (s) { return "<b>" + esc(s.code) + "</b> " + esc(s.description); }).join(" · ") : "";
        }, 250);
      });
      back.querySelector("[data-cat]").addEventListener("change", function (ev) { var o = ev.target.selectedOptions[0]; back.querySelector("[data-n]").textContent = o && o.dataset.next || "–"; });
      back.addEventListener("click", async function (ev) {
        if (ev.target === back || ev.target.closest("[data-c]")) { back.remove(); return; }
        if (!ev.target.closest("[data-s]")) return;
        try {
          var it = await rpc("fs_ic_add", { p_type: "non-inventory", p_category: back.querySelector("[data-cat]").value, p_description: dI.value, p_uom: back.querySelector("[data-u]").value, p_wh: cur() });
          back.remove(); series = null; toast(it.existing ? "Already has a code: " + it.code : "New item code " + it.code + "."); load();
        } catch (err) { toast(errText(err), true); }
      });
    });
    load();
  };
})();
