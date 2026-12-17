
/* Supabase storage for the IM Big Ben Inventory Management System.
 * Gives the app the same calls it used with Firebase (doc, collection, getDoc,
 * getDocs, setDoc, updateDoc, onSnapshot, runTransaction, writeBatch, sign-in),
 * backed by the public.fs_docs table and the public.fs_commit() function
 * created by supabase-setup.sql. */
(function () {
  "use strict";

  // ---------- settings ----------
  function readSettings() {
    var cfg = window.SUPABASE_CONFIG || {};
    var t = document.getElementById("supabase-settings");
    if (t) {
      var txt = t.innerHTML;
      var u = /url\s*[:=]\s*["'`]\s*([^"'`\s]+)\s*["'`]/i.exec(txt);
      var k = /key\s*[:=]\s*["'`]\s*([^"'`\s]+)\s*["'`]/i.exec(txt);
      if (u) cfg.url = u[1];
      if (k) cfg.key = k[1];
    }
    if (cfg.url) cfg.url = cfg.url.replace(/\/(rest|auth)\/v1\/?$/, "").replace(/\/+$/, "");
    return cfg;
  }
  var CFG = readSettings();
  var OK = !!(CFG.url && CFG.key && /^https:\/\/.+/.test(CFG.url) && !/PASTE|YOUR_/i.test(CFG.url + CFG.key));
  var TABLE = "fs_docs";
  var PAGE = 1000;

  // ---------- warehouses ----------
  // Each warehouse's records are saved under wh/<CODE>/...; the screens keep using the plain paths.
  // Shared records: users/<uid>, meta/directory, meta/bootstrap, meta/warehouses.
  var WH_KEY = "bb-wh";
  var WH = null, WH_UID = undefined, whWait = null, whWaitUid = undefined;
  var WH_INFO = { list: [], allowed: [], me: null, current: null };
  function isGlobal(path) {
    return /^users(\/[^\/]+)?$/.test(path) || path === "meta/directory" || path === "meta/bootstrap" || path === "meta/warehouses";
  }
  function phys(path) { return isGlobal(path) ? path : "wh/" + (WH || "_none") + "/" + path; }
  function logical(path) {
    if (!/^wh\//.test(path)) return path;
    var pre = "wh/" + (WH || "_none") + "/";
    return path.indexOf(pre) === 0 ? path.slice(pre.length) : null; // null: another warehouse's record
  }
  function storedWh() { try { return localStorage.getItem(WH_KEY) || ""; } catch (e) { return ""; } }
  async function currentUid() {
    try { var r = await sb().auth.getSession(); return r.data && r.data.session ? r.data.session.user.id : null; } catch (e) { return null; }
  }
  async function rawDoc(path) {
    var r = await sb().from(TABLE).select("data").eq("path", path).limit(1);
    if (r.error) throw mapDbError(r.error);
    return r.data && r.data[0] ? r.data[0].data : null;
  }
  async function ensureWh() {
    var uid = await currentUid();
    if (WH_UID === uid && WH) return WH;
    if (whWait && whWaitUid === uid) return whWait;
    whWaitUid = uid;
    whWait = (async function () {
      var list = [], me = null;
      try { list = ((await rawDoc("meta/warehouses")) || {}).list || []; } catch (e) { list = []; }
      if (uid) { try { me = await rawDoc("users/" + uid); } catch (e) { me = null; } }
      var codes = list.map(function (w) { return w.code; });
      var allowed = !me || me.active === false ? [] : me.allWarehouses ? codes
        : (Array.isArray(me.warehouses) ? me.warehouses : []).filter(function (c) { return codes.indexOf(c) >= 0; });
      var want = storedWh();
      var prev = WH;
      WH = allowed.indexOf(want) >= 0 ? want : (allowed[0] || (uid ? "_none" : want || "_none"));
      WH_UID = uid;
      WH_INFO = { list: list, allowed: allowed, me: me, current: WH };
      if (uid && WH !== "_none") { try { localStorage.setItem(WH_KEY, WH); } catch (e) {} }
      whWait = null;
      if (prev && prev !== WH) listeners.forEach(function (l) { l.rebind(); });
      try { window.dispatchEvent(new CustomEvent("bb-warehouse", { detail: WH_INFO })); } catch (e) {}
      return WH;
    })();
    return whWait;
  }

  // ---------- errors ----------
  function FsError(code, message) {
    var e = new Error(message || code);
    e.name = "FirebaseError";
    e.code = code;
    return e;
  }
  function mapDbError(err) {
    if (!err) return FsError("unknown", "Unknown error");
    var c = err.code || "", msg = err.message || String(err);
    if (c === "40001") return FsError("aborted", msg);
    if (c === "42501" || /permission denied|row-level security/i.test(msg)) return FsError("permission-denied", msg);
    if (c === "P0002") return FsError("not-found", msg);
    if (c === "PGRST301" || /JWT expired|invalid JWT/i.test(msg)) return FsError("unauthenticated", msg);
    if (/Failed to fetch|NetworkError|network|fetch failed|Load failed/i.test(msg) || err.name === "TypeError") return FsError("unavailable", msg);
    if (c === "57014") return FsError("deadline-exceeded", msg);
    return FsError(c || "unknown", msg);
  }
  function mapAuthError(err) {
    var msg = (err && err.message) || "", c = (err && err.code) || "";
    var code = "auth/internal-error";
    if (c === "invalid_credentials" || /invalid login credentials/i.test(msg)) code = "auth/invalid-credential";
    else if (c === "user_already_exists" || c === "email_exists" || /already registered|already exists/i.test(msg)) code = "auth/email-already-in-use";
    else if (c === "weak_password" || /password should be|weak password|at least/i.test(msg)) code = "auth/weak-password";
    else if (c === "email_address_invalid" || c === "validation_failed" || /invalid email|email address .* invalid/i.test(msg)) code = "auth/invalid-email";
    else if (c === "over_request_rate_limit" || c === "over_email_send_rate_limit" || (err && err.status === 429) || /rate limit|too many/i.test(msg)) code = "auth/too-many-requests";
    else if (c === "email_not_confirmed" || /email not confirmed/i.test(msg)) code = "auth/email-not-confirmed";
    else if (/Failed to fetch|NetworkError|network/i.test(msg)) code = "auth/network-request-failed";
    var e = new Error(msg || code);
    e.name = "FirebaseError";
    e.code = code;
    return e;
  }

  // ---------- values ----------
  function Timestamp(ms) {
    this.seconds = Math.floor(ms / 1000);
    this.nanoseconds = Math.round((ms - this.seconds * 1000) * 1e6);
  }
  Timestamp.prototype.toMillis = function () { return this.seconds * 1000 + this.nanoseconds / 1e6; };
  Timestamp.prototype.toDate = function () { return new Date(this.toMillis()); };
  Timestamp.prototype.isEqual = function (o) { return o instanceof Timestamp && o.seconds === this.seconds && o.nanoseconds === this.nanoseconds; };
  Timestamp.prototype.valueOf = function () { return String(this.seconds + 1e11).padStart(12, "0") + "." + String(this.nanoseconds).padStart(9, "0"); };
  Timestamp.prototype.toJSON = function () { return { seconds: this.seconds, nanoseconds: this.nanoseconds }; };
  Timestamp.prototype.toString = function () { return "Timestamp(seconds=" + this.seconds + ", nanoseconds=" + this.nanoseconds + ")"; };
  Timestamp.now = function () { return new Timestamp(Date.now()); };
  Timestamp.fromDate = function (d) { return new Timestamp(d.getTime()); };
  Timestamp.fromMillis = function (ms) { return new Timestamp(ms); };

  function FieldOp(op, v) { this.__op = op; if (v !== undefined) this.v = v; }

  function isPlain(o) {
    if (o === null || typeof o !== "object") return false;
    var p = Object.getPrototypeOf(o);
    return p === Object.prototype || p === null;
  }
  // JS value -> JSON stored in the database
  function encode(v) {
    if (v === undefined) return undefined;
    if (v === null || typeof v === "string" || typeof v === "boolean") return v;
    if (typeof v === "number") return isFinite(v) ? v : null;
    if (v instanceof FieldOp) return { __op: v.__op, v: v.v === undefined ? undefined : encode(v.v) };
    if (v instanceof Timestamp) return { __ts: new Date(v.toMillis()).toISOString() };
    if (v instanceof Date) return { __ts: v.toISOString() };
    if (Array.isArray(v)) return v.map(function (x) { var e = encode(x); return e === undefined ? null : e; });
    if (v instanceof DocRef) return { __ref: v.path };
    if (typeof v === "object") {
      var out = {};
      Object.keys(v).forEach(function (k) { var e = encode(v[k]); if (e !== undefined) out[k] = e; });
      return out;
    }
    return null;
  }
  // stored JSON -> JS value
  function decode(v) {
    if (v === null || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map(decode);
    if (typeof v.__ts === "string" && Object.keys(v).length === 1) return new Timestamp(Date.parse(v.__ts));
    if (typeof v.__ref === "string" && Object.keys(v).length === 1) return new DocRef(v.__ref);
    var out = {};
    for (var k in v) out[k] = decode(v[k]);
    return out;
  }
  function clone(v) { return v == null ? v : decode(JSON.parse(JSON.stringify(encode(v)))); }

  // ---------- clients ----------
  var mainClient = null;
  function makeClient(storageKey, persist) {
    if (!window.supabase || !window.supabase.createClient) throw FsError("unavailable", "The Supabase library didn't load.");
    return window.supabase.createClient(CFG.url, CFG.key, {
      auth: { storageKey: storageKey, persistSession: persist, autoRefreshToken: persist, detectSessionInUrl: false },
      realtime: { params: { eventsPerSecond: 20 } },
    });
  }
  function sb() {
    if (!mainClient) mainClient = makeClient("bbc-inv-auth", true);
    return mainClient;
  }

  // ---------- references ----------
  function splitPath(parts) {
    var segs = [];
    parts.forEach(function (p) {
      String(p).split("/").forEach(function (s) { if (s !== "") segs.push(s); });
    });
    return segs;
  }
  function autoId() {
    var c = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789", s = "";
    var a = new Uint8Array(20);
    (window.crypto || window.msCrypto).getRandomValues(a);
    for (var i = 0; i < 20; i++) s += c[a[i] % 62];
    return s;
  }
  function DocRef(path) {
    this.type = "document";
    this.path = path;
    var i = path.lastIndexOf("/");
    this.id = path.slice(i + 1);
    this._col = path.slice(0, i);
    this.firestore = DB;
  }
  Object.defineProperty(DocRef.prototype, "parent", { get: function () { return new ColRef(this._col); } });
  function ColRef(path) {
    this.type = "collection";
    this.path = path;
    this.id = path.slice(path.lastIndexOf("/") + 1);
    this.firestore = DB;
    this._where = [];
    this._order = [];
    this._limit = null;
  }
  function Query(col, where, order, limit) {
    this.type = "query";
    this.path = col;
    this.firestore = DB;
    this._where = where;
    this._order = order;
    this._limit = limit;
  }
  var DB = { type: "firestore", app: null, toJSON: function () { return { app: "supabase" }; } };

  function doc(base) {
    var rest = Array.prototype.slice.call(arguments, 1);
    var prefix = base && base.type === "collection" ? [base.path] : base && base.type === "document" ? [base.path] : [];
    if ((!base || base.type === "firestore" || base === DB) && !rest.length) throw FsError("invalid-argument", "doc() needs a path");
    if (base && base.type === "collection" && !rest.length) rest = [autoId()];
    var segs = splitPath(prefix.concat(rest));
    if (segs.length % 2 !== 0) throw FsError("invalid-argument", "Invalid document reference " + segs.join("/"));
    return new DocRef(segs.join("/"));
  }
  function collection(base) {
    var rest = Array.prototype.slice.call(arguments, 1);
    var prefix = base && (base.type === "document" || base.type === "collection") ? [base.path] : [];
    var segs = splitPath(prefix.concat(rest));
    if (segs.length % 2 !== 1) throw FsError("invalid-argument", "Invalid collection reference " + segs.join("/"));
    return new ColRef(segs.join("/"));
  }
  function where(field, op, value) { return { kind: "where", field: field, op: op, value: value }; }
  function orderBy(field, dir) { return { kind: "orderBy", field: field, dir: dir === "desc" ? "desc" : "asc" }; }
  function limit(n) { return { kind: "limit", n: n }; }
  function query(base) {
    var w = (base._where || []).slice(), o = (base._order || []).slice(), l = base._limit;
    Array.prototype.slice.call(arguments, 1).forEach(function (c) {
      if (!c) return;
      if (c.kind === "where") w.push(c);
      else if (c.kind === "orderBy") o.push(c);
      else if (c.kind === "limit") l = c.n;
    });
    return new Query(base.path, w, o, l);
  }

  // ---------- snapshots ----------
  function DocSnap(ref, row) {
    this.ref = ref;
    this.id = ref.id;
    this._row = row || null;
    this.metadata = { hasPendingWrites: false, fromCache: false };
  }
  DocSnap.prototype.exists = function () { return !!this._row; };
  DocSnap.prototype.data = function () { return this._row ? decode(this._row.data) : undefined; };
  DocSnap.prototype.get = function (f) {
    var d = this.data();
    if (!d) return undefined;
    return String(f).split(".").reduce(function (o, k) { return o == null ? undefined : o[k]; }, d);
  };
  function QuerySnap(q, rows, prev) {
    this.query = q;
    this.docs = rows.map(function (r) { return new DocSnap(new DocRef(r.path), r); });
    this.size = this.docs.length;
    this.empty = this.size === 0;
    this.metadata = { hasPendingWrites: false, fromCache: false };
    this._prev = prev || null; // path -> {version, row, index} of the last snapshot this listener sent
  }
  QuerySnap.prototype.forEach = function (fn, self) { this.docs.forEach(fn, self); };
  QuerySnap.prototype.docChanges = function () {
    var prev = this._prev;
    if (!prev) return this.docs.map(function (d, i) { return { type: "added", doc: d, oldIndex: -1, newIndex: i }; });
    var out = [], seen = {};
    this.docs.forEach(function (d, i) {
      var p = prev.get(d.ref.path);
      seen[d.ref.path] = true;
      if (!p) out.push({ type: "added", doc: d, oldIndex: -1, newIndex: i });
      else if (p.version !== d._row.version) out.push({ type: "modified", doc: d, oldIndex: p.index, newIndex: i });
    });
    prev.forEach(function (p, path) {
      if (!seen[path]) out.push({ type: "removed", doc: new DocSnap(new DocRef(path), p.row), oldIndex: p.index, newIndex: -1 });
    });
    return out;
  };

  // ---------- raw queries from add-on code ----------
  // FS.client().from("fs_docs") filters by col / path with the plain names; send them to this warehouse's records
  // and hand back the plain names, so add-on code written for one warehouse keeps working.
  function physCol(c) { return isGlobal(c) ? c : "wh/" + (WH || "_none") + "/" + c; }
  function logicalCol(c) {
    if (typeof c !== "string" || !/^wh\//.test(c)) return c;
    var pre = "wh/" + (WH || "_none") + "/";
    return c.indexOf(pre) === 0 ? c.slice(pre.length) : null;
  }
  function fixRow(r) {
    if (!r || typeof r !== "object") return r;
    var o = r;
    if (typeof r.path === "string") { var lp = logical(r.path); if (lp == null) return null; o = Object.assign({}, o, { path: lp }); }
    if (typeof r.col === "string") { var lc = logicalCol(r.col); if (lc == null) return null; o = Object.assign({}, o, { col: lc }); }
    return o;
  }
  function wrapBuilder(b) {
    return new Proxy(b, {
      get: function (t, prop) {
        if (prop === "then") {
          if (typeof t.then !== "function") return undefined;
          return function (res, rej) {
            return t.then(function (r) {
              if (r && Array.isArray(r.data)) r.data = r.data.map(fixRow).filter(function (x) { return x != null; });
              return r;
            }).then(res, rej);
          };
        }
        var v = t[prop];
        if (typeof v !== "function") return v;
        return function () {
          var args = Array.prototype.slice.call(arguments);
          if (args[0] === "col" && (prop === "eq" || prop === "neq")) args[1] = physCol(args[1]);
          if (args[0] === "col" && prop === "in") args[1] = (args[1] || []).map(physCol);
          if (args[0] === "path" && (prop === "eq" || prop === "neq")) args[1] = phys(args[1]);
          if (args[0] === "path" && prop === "in") args[1] = (args[1] || []).map(phys);
          var out = v.apply(t, args);
          return out && typeof out === "object" && typeof out.then === "function" ? wrapBuilder(out) : out;
        };
      },
    });
  }
  var scoped = null;
  function scopedClient() {
    var c = sb();
    if (!scoped) {
      scoped = new Proxy(c, {
        get: function (t, prop) {
          if (prop === "from") return function (table) { var q = t.from(table); return table === TABLE ? wrapBuilder(q) : q; };
          var v = t[prop];
          return typeof v === "function" ? v.bind(t) : v;
        },
      });
    }
    return scoped;
  }

  // ---------- reads ----------
  function isTime(value) { return value instanceof Timestamp || value instanceof Date; }
  function jsonCol(field, value) {
    // strings compare as text; numbers, booleans and arrays as JSON
    return typeof value === "string" || value == null ? "data->>" + field : "data->" + field;
  }
  function filterValue(value) {
    if (value instanceof Timestamp) return new Date(value.toMillis()).toISOString();
    if (value instanceof Date) return value.toISOString();
    return value;
  }
  var TIME_SLACK_MS = 5 * 60 * 1000;
  function applyWhere(q, w) {
    var v = filterValue(w.value), c;
    if (isTime(w.value)) {
      // saved times are {"__ts": "2026-12-09T01:02:03.456Z"}: compare that text, which sorts in time order
      c = "data->" + w.field + "->>__ts";
      switch (w.op) {
        case "==": return q.eq(c, v);
        case "!=": return q.neq(c, v);
        case "<": return q.lt(c, v);
        case "<=": return q.lte(c, v);
        // lower bounds start a few minutes early: a server time is stamped when a save starts, not when it
        // becomes visible, so a slow save can show up with an older time than one already read. Callers
        // that use these bounds (incremental loaders) merge by id, so the extra rows are harmless.
        case ">":
        case ">=": return q.gte(c, new Date(Date.parse(v) - TIME_SLACK_MS).toISOString());
      }
    }
    switch (w.op) {
      case "==": c = jsonCol(w.field, v); return v === null ? q.is("data->" + w.field, null) : q.eq(c, typeof v === "string" ? v : JSON.stringify(v));
      case "!=": c = jsonCol(w.field, v); return q.neq(c, typeof v === "string" ? v : JSON.stringify(v));
      case "<": return q.lt(jsonCol(w.field, v), v);
      case "<=": return q.lte(jsonCol(w.field, v), v);
      case ">": return q.gt(jsonCol(w.field, v), v);
      case ">=": return q.gte(jsonCol(w.field, v), v);
      case "in": {
        var arr = (v || []).map(filterValue);
        if (arr.every(function (x) { return typeof x === "string"; })) return q.in("data->>" + w.field, arr);
        return q.in("data->" + w.field, arr.map(function (x) { return JSON.stringify(x); }));
      }
      case "not-in": {
        var arr2 = (v || []).map(filterValue);
        return q.not("data->>" + w.field, "in", "(" + arr2.map(function (x) { return '"' + String(x).replace(/"/g, '\\"') + '"'; }).join(",") + ")");
      }
      case "array-contains": return q.contains("data->" + w.field, JSON.stringify([v]));
      case "array-contains-any": return q.overlaps ? q.filter("data->" + w.field, "ov", JSON.stringify(v)) : q;
    }
    throw FsError("invalid-argument", "Unsupported filter " + w.op);
  }
  function buildSelect(colPath, where, order) {
    var q = sb().from(TABLE).select("path,id,data,version").eq("col", phys(colPath));
    where.forEach(function (w) { q = applyWhere(q, w); });
    order.forEach(function (o) {
      q = q.not("data->" + o.field, "is", null).order("data->" + o.field, { ascending: o.dir !== "desc" });
    });
    return q.order("path", { ascending: true });
  }
  async function run(qb) {
    var res;
    try { res = await qb; } catch (e) { throw mapDbError(e); }
    if (res.error) throw mapDbError(res.error);
    return (res.data || []).map(function (r) {
      if (!r || typeof r.path !== "string") return r;
      var lp = logical(r.path);
      return lp == null ? null : Object.assign({}, r, { path: lp });
    }).filter(Boolean);
  }
  async function fetchRows(colPath, where, order, lim) {
    await ensureWh();
    var out = [], from = 0;
    var cap = lim == null ? Infinity : lim;
    while (out.length < cap) {
      var size = Math.min(PAGE, cap - out.length);
      var rows = await run(buildSelect(colPath, where, order).range(from, from + size - 1));
      out = out.concat(rows);
      if (rows.length < size) break;
      from += rows.length;
    }
    return out;
  }
  async function fetchDoc(path) {
    await ensureWh();
    var rows = await run(sb().from(TABLE).select("path,id,data,version").eq("path", phys(path)).limit(1));
    return rows[0] || null;
  }
  async function getDoc(ref) { return new DocSnap(ref, await fetchDoc(ref.path)); }
  async function getDocs(q) {
    var rows = await fetchRows(q.path, q._where || [], q._order || [], q._limit);
    return new QuerySnap(q, rows);
  }

  // ---------- writes ----------
  async function commit(reads, writes) {
    if (!writes.length) return { ok: true, versions: {} };
    await ensureWh();
    if (WH === "_none" && writes.some(function (w) { return !isGlobal(w.path); })) {
      throw FsError("permission-denied", "Your account has no warehouse yet. Ask the IM Head to give you access to a warehouse.");
    }
    var pr = reads.map(function (r) { return { path: phys(r.path), version: r.version }; });
    var pw = writes.map(function (w) {
      var o = Object.assign({}, w, { path: phys(w.path) });
      // a new account starts with the warehouse the IM Head is working in; change it in Warehouse access
      if (w.op === "set" && /^users\/[^\/]+$/.test(w.path) && w.data && !("warehouses" in w.data) && !("allWarehouses" in w.data) && WH && WH !== "_none") {
        o.data = Object.assign({}, w.data, { warehouses: [WH], allWarehouses: false });
      }
      return o;
    });
    var res;
    try {
      res = await sb().rpc("fs_commit", { p_reads: pr, p_writes: pw });
    } catch (e) { throw mapDbError(e); }
    if (res.error) throw mapDbError(res.error);
    noteLocalWrite(writes);
    return res.data;
  }
  function writeOp(kind, ref, data, opts) {
    if (kind === "delete") return { op: "delete", path: ref.path };
    if (!data || typeof data !== "object") throw FsError("invalid-argument", "Data must be an object");
    var enc = encode(data);
    if (kind === "set") return { op: opts && (opts.merge || opts.mergeFields) ? "merge" : "set", path: ref.path, data: enc };
    return { op: "update", path: ref.path, data: enc };
  }
  function setDoc(ref, data, opts) { return commit([], [writeOp("set", ref, data, opts)]).then(function () {}); }
  function updateDoc(ref, data) {
    if (typeof data === "string") {
      var obj = {}, args = Array.prototype.slice.call(arguments, 1);
      for (var i = 0; i < args.length; i += 2) obj[args[i]] = args[i + 1];
      data = obj;
    }
    return commit([], [writeOp("update", ref, data)]).then(function () {});
  }
  function deleteDoc(ref) { return commit([], [writeOp("delete", ref)]).then(function () {}); }
  function addDoc(colRef, data) {
    var ref = doc(colRef);
    return setDoc(ref, data).then(function () { return ref; });
  }
  function writeBatch() {
    var ops = [], done = false;
    var b = {
      set: function (ref, data, opts) { ops.push(writeOp("set", ref, data, opts)); return b; },
      update: function (ref, data) { ops.push(writeOp("update", ref, data)); return b; },
      delete: function (ref) { ops.push(writeOp("delete", ref)); return b; },
      commit: async function () {
        if (done) throw FsError("failed-precondition", "A write batch can no longer be used after commit() has been called.");
        done = true;
        for (var i = 0; i < ops.length; i += 500) await commit([], ops.slice(i, i + 500));
      },
    };
    return b;
  }
  async function runTransaction(db, fn, opts) {
    var max = (opts && opts.maxAttempts) || 5;
    for (var attempt = 1; ; attempt++) {
      var reads = {}, ops = [], wrote = false;
      var tx = {
        get: async function (ref) {
          if (wrote) throw FsError("invalid-argument", "Firestore transactions require all reads to be executed before all writes.");
          var row = await fetchDoc(ref.path);
          if (!(ref.path in reads)) reads[ref.path] = row ? row.version : 0;
          return new DocSnap(ref, row);
        },
        set: function (ref, data, o) { wrote = true; ops.push(writeOp("set", ref, data, o)); return tx; },
        update: function (ref, data) { wrote = true; ops.push(writeOp("update", ref, data)); return tx; },
        delete: function (ref) { wrote = true; ops.push(writeOp("delete", ref)); return tx; },
      };
      var result = await fn(tx);
      var readList = Object.keys(reads).map(function (p) { return { path: p, version: reads[p] }; });
      try {
        if (ops.length) await commit(readList, ops);
        return result;
      } catch (e) {
        if (e && e.code === "aborted" && attempt < max) {
          await new Promise(function (r) { setTimeout(r, 40 + Math.random() * 160 * attempt); });
          continue;
        }
        throw e;
      }
    }
  }

  // ---------- live updates ----------
  var listeners = new Set();
  var chanSeq = 0;
  function noteLocalWrite(writes) {
    // Let this tab's own listeners see its saves right away, reading back only the saved records.
    var paths = {};
    writes.forEach(function (w) { paths[w.path] = true; });
    listeners.forEach(function (l) { if (l.touches(paths)) l.refreshPaths(Object.keys(paths)); });
  }
  function colOf(path) { return path.slice(0, path.lastIndexOf("/")); }

  function listen(target, next, error) {
    var isDoc = target.type === "document";
    var colPath = isDoc ? colOf(target.path) : target.path;
    var simpleCol = !isDoc && !(target._where || []).length && !(target._order || []).length && target._limit == null;
    var rows = new Map(); // path -> row
    var sent = null;      // what the last snapshot held, for docChanges()
    var stopped = false, timer = null, loading = false, again = false, ready = false;
    var channel = null;

    function emit() {
      if (stopped) return;
      try {
        if (isDoc) next(new DocSnap(target, rows.get(target.path) || null));
        else {
          var list = Array.from(rows.values()).sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
          var snap = new QuerySnap(target, list, sent);
          sent = new Map(list.map(function (r, i) { return [r.path, { version: r.version, row: r, index: i }]; }));
          next(snap);
        }
      } catch (e) { console.error(e); }
    }
    async function load() {
      if (stopped) return;
      if (loading) { again = true; return; }
      loading = true;
      try {
        var fresh = isDoc ? [await fetchDoc(target.path)].filter(Boolean)
                          : await fetchRows(colPath, target._where || [], target._order || [], target._limit);
        rows = new Map(fresh.map(function (r) { return [r.path, r]; }));
        ready = true;
        emit();
      } catch (e) {
        if (!ready && error) { try { error(e); } catch (x) {} }
        else console.warn("Live update reload failed", e);
      } finally {
        loading = false;
        if (again) { again = false; load(); }
      }
    }
    function refreshSoon() {
      clearTimeout(timer);
      timer = setTimeout(load, 120);
    }
    async function refreshPaths(paths) {
      if (stopped || !ready) return;
      if (!isDoc && !simpleCol) { refreshSoon(); return; }
      var mine = paths.filter(function (p) { return isDoc ? p === target.path : colOf(p) === colPath; });
      if (!mine.length) return;
      try {
        var got = [];
        for (var i = 0; i < mine.length; i += 100) {
          got = got.concat(await run(sb().from(TABLE).select("path,id,data,version").in("path", mine.slice(i, i + 100).map(phys))));
        }
        var byPath = new Map(got.map(function (r) { return [r.path, r]; }));
        var changed = false;
        mine.forEach(function (p) {
          var r = byPath.get(p), cur = rows.get(p);
          if (!r) { if (rows.delete(p)) changed = true; return; }
          if (!cur || cur.version < r.version) { rows.set(p, r); changed = true; }
        });
        if (changed) emit();
      } catch (e) { refreshSoon(); }
    }
    function onChange(payload) {
      if (stopped) return;
      var nrow = payload.new && payload.new.path ? payload.new : null;
      var orow = payload.old && payload.old.path ? payload.old : null;
      var path = (nrow || orow || {}).path;
      if (!path) return;
      path = logical(path);
      if (path == null) return;
      if (nrow) nrow = Object.assign({}, nrow, { path: path });
      if (isDoc ? path !== target.path : colOf(path) !== colPath) return;
      if (!ready) { if (loading) again = true; return; }
      if (!simpleCol && !isDoc) { refreshSoon(); return; }
      if (payload.eventType === "DELETE") {
        if (rows.delete(path)) emit();
        return;
      }
      if (!nrow || nrow.data === undefined) { refreshSoon(); return; }
      var cur = rows.get(path);
      if (cur && cur.version >= nrow.version) return;
      rows.set(path, { path: path, id: nrow.id, data: nrow.data, version: nrow.version });
      emit();
    }

    var l = {
      touches: function (paths) {
        for (var p in paths) if (isDoc ? p === target.path : colOf(p) === colPath) return true;
        return false;
      },
      refreshSoon: refreshSoon,
      refreshPaths: refreshPaths,
      rebind: function () { if (stopped) return; subscribe(); ready = false; rows = new Map(); load(); },
    };
    listeners.add(l);

    async function subscribe() {
    await ensureWh();
    if (stopped) return;
    if (channel) { try { sb().removeChannel(channel); } catch (e) {} channel = null; }
    try {
      var filter = isDoc ? "path=eq." + phys(target.path) : "col=eq." + phys(colPath);
      var subscribedOnce = false;
      channel = sb().channel("fs-" + (++chanSeq) + "-" + Date.now())
        .on("postgres_changes", { event: "INSERT", schema: "public", table: TABLE, filter: filter }, onChange)
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: TABLE, filter: filter }, onChange)
        .on("postgres_changes", { event: "DELETE", schema: "public", table: TABLE }, onChange)
        .subscribe(function (status) {
          if (status === "SUBSCRIBED") {
            // first time, and after any reconnect: read again so nothing saved while joining is missed
            if (loading) again = true; else if (ready) refreshSoon();
            subscribedOnce = true;
          }
        });
    } catch (e) {
      console.warn("Live updates unavailable", e);
    }
    }
    subscribe();
    load();

    return function unsubscribe() {
      stopped = true;
      clearTimeout(timer);
      listeners.delete(l);
      if (channel) { try { sb().removeChannel(channel); } catch (e) {} }
    };
  }
  function onSnapshot(target) {
    var args = Array.prototype.slice.call(arguments, 1);
    if (args[0] && typeof args[0] === "object" && typeof args[0].next !== "function" && !(args[0] instanceof Function)) args.shift();
    var next = args[0], error = args[1];
    if (next && typeof next === "object") { error = next.error; next = next.next; }
    return listen(target, next || function () {}, error);
  }

  // ---------- sign-in ----------
  function toUser(u, client) {
    if (!u) return null;
    return {
      uid: u.id,
      email: u.email,
      _client: client,
      getIdToken: function () { return client.auth.getSession().then(function (r) { return r.data.session && r.data.session.access_token; }); },
    };
  }
  function Auth(app) {
    this.app = app;
    this._secondary = app && app.name !== "[DEFAULT]";
    this._client = this._secondary ? makeClient("bbc-inv-tmp-" + app.name, false) : sb();
    this.currentUser = null;
    var self = this;
    if (!this._secondary) {
      this._ready = this._client.auth.getSession().then(function (r) {
        self.currentUser = toUser(r.data && r.data.session && r.data.session.user, self._client);
      }).catch(function () {});
    } else this._ready = Promise.resolve();
  }
  Auth.prototype.signOut = function () {
    var self = this;
    return this._client.auth.signOut({ scope: "local" }).then(function () { self.currentUser = null; });
  };
  var authCache = new Map();
  function getAuth(app) {
    app = app || DEFAULT_APP;
    if (!authCache.has(app.name)) authCache.set(app.name, new Auth(app));
    return authCache.get(app.name);
  }
  async function signInWithEmailAndPassword(auth, email, password) {
    var r = await auth._client.auth.signInWithPassword({ email: String(email).trim().toLowerCase(), password: password });
    if (r.error) throw mapAuthError(r.error);
    auth.currentUser = toUser(r.data.user, auth._client);
    return { user: auth.currentUser };
  }
  async function createUserWithEmailAndPassword(auth, email, password) {
    var em = String(email).trim().toLowerCase();
    var made = await sb().rpc("fs_signup", { p_email: em, p_password: password });
    if (made.error) {
      var m = made.error.message || "";
      if (/already registered/i.test(m)) throw mapAuthError({ code: "user_already_exists", message: m });
      if (/at least 8/i.test(m)) throw mapAuthError({ code: "weak_password", message: m });
      if (/invalid email/i.test(m)) throw mapAuthError({ code: "email_address_invalid", message: m });
      throw mapDbError(made.error);
    }
    auth.currentUser = toUser({ id: made.data, email: em }, auth._client);
    return { user: auth.currentUser };
  }
  async function createUserWithEmailAndPasswordOld(auth, email, password) {
    var r = await auth._client.auth.signUp({ email: String(email).trim().toLowerCase(), password: password });
    if (r.error) throw mapAuthError(r.error);
    // Supabase answers an existing address with an empty identities list when email confirmation is on
    if (r.data && r.data.user && !r.data.session && Array.isArray(r.data.user.identities) && r.data.user.identities.length === 0) {
      throw mapAuthError({ code: "user_already_exists", message: "User already registered" });
    }
    if (!r.data.session) {
      var err = new Error("New logins need email confirmation turned off. In Supabase: Authentication > Sign In / Providers > Email > turn off Confirm email.");
      err.name = "FirebaseError";
      err.code = "auth/email-not-confirmed";
      throw err;
    }
    auth.currentUser = toUser(r.data.user, auth._client);
    return { user: auth.currentUser };
  }
  function onAuthStateChanged(auth, next, error) {
    if (next && typeof next === "object") { error = next.error; next = next.next; }
    var last = undefined, stopped = false;
    function fire(session) {
      if (stopped) return;
      var u = toUser(session && session.user, auth._client);
      auth.currentUser = u;
      var id = u ? u.uid : null;
      if (id === last) return;
      last = id;
      try { next(u); } catch (e) { console.error(e); }
    }
    var sub = auth._client.auth.onAuthStateChange(function (event, session) {
      // keep the callback out of supabase-js's own lock
      setTimeout(function () { fire(session); }, 0);
    });
    return function () { stopped = true; try { sub.data.subscription.unsubscribe(); } catch (e) {} };
  }
  async function reauthenticateWithCredential(user, cred) {
    var tmp = makeClient("bbc-inv-check-" + Date.now(), false);
    var r = await tmp.auth.signInWithPassword({ email: cred.email, password: cred.password });
    if (r.error) throw mapAuthError(r.error);
    if (!r.data.user || r.data.user.id !== user.uid) throw mapAuthError({ code: "invalid_credentials" });
    try { await tmp.auth.signOut({ scope: "local" }); } catch (e) {}
    return { user: user };
  }
  async function updatePassword(user, password) {
    var r = await (user._client || sb()).auth.updateUser({ password: password });
    if (r.error) throw mapAuthError(r.error);
  }
  function credential(email, password) { return { email: email, password: password, providerId: "password" }; }

  // ---------- apps ----------
  // The CW app keeps a copy of items and movements in the browser (bbims-cache), keyed by options.projectId:
  // give each warehouse its own key so switching warehouses never shows another warehouse's copy.
  var DEFAULT_APP = { name: "[DEFAULT]", options: {} };
  Object.defineProperty(DEFAULT_APP.options, "projectId", { enumerable: true, get: function () { return "imbb-" + (WH || storedWh() || "_none"); } });
  function initializeApp(config, name) {
    if (name && typeof name === "object") name = name.name;
    if (!name) return DEFAULT_APP;
    return { name: String(name), options: config || {} };
  }
  async function deleteApp(app) {
    var a = authCache.get(app && app.name);
    if (a && a._secondary) {
      try { await a._client.auth.signOut({ scope: "local" }); } catch (e) {}
      try { a._client.removeAllChannels(); } catch (e) {}
      authCache.delete(app.name);
    }
  }
  function initializeFirestore() { return DB; }

  window.__FS = {
    ok: function () { return OK; },
    config: CFG,
    project: (/^https:\/\/([^.]+)\./.exec(CFG.url || "") || [])[1] || "",
    client: scopedClient,
    phys: phys,
    Timestamp: Timestamp,
    // Firestore
    doc: doc, collection: collection, getDoc: getDoc, getDocs: getDocs, setDoc: setDoc, updateDoc: updateDoc,
    deleteDoc: deleteDoc, addDoc: addDoc, onSnapshot: onSnapshot, query: query, where: where, orderBy: orderBy,
    limit: limit, serverTimestamp: function () { return new FieldOp("serverTs"); },
    arrayUnion: function () { return new FieldOp("arrayUnion", Array.prototype.slice.call(arguments)); },
    arrayRemove: function () { return new FieldOp("arrayRemove", Array.prototype.slice.call(arguments)); },
    increment: function (n) { return new FieldOp("inc", n); },
    deleteField: function () { return new FieldOp("delete"); },
    writeBatch: writeBatch, runTransaction: runTransaction, initializeFirestore: initializeFirestore,
    // Auth and apps
    initializeApp: initializeApp, deleteApp: deleteApp, getAuth: getAuth,
    signInWithEmailAndPassword: signInWithEmailAndPassword,
    createUserWithEmailAndPassword: createUserWithEmailAndPassword,
    signOut: function (auth) { return auth.signOut(); },
    onAuthStateChanged: onAuthStateChanged,
    reauthenticateWithCredential: reauthenticateWithCredential,
    updatePassword: updatePassword,
    credential: credential,
    warehouse: {
      ready: ensureWh,
      info: function () { return WH_INFO; },
      current: function () { return WH; },
      switchTo: function (code) { try { localStorage.setItem(WH_KEY, code); } catch (e) {} location.reload(); },
    },
  };
})();

