/* ============================================================
   دفتر يوسف — القفل
   اللينك هو المفتاح: المفتاح بيمشي في الجزء اللي بعد # في اللينك،
   وعمره ما بيتبعت لسيرفر ولا بيتكتب في الكود. المخزن بيحتفظ
   ببيانات مشفّرة، ومفتاحها جوه اللينك بس.

   قاعدة واحدة: الدفتر ما بيفتحش غير لما البيانات توصل وتتفك.
   مفيش حالة "دفتر فاضي" — يا إما بياناته، يا إما شاشة القفل.
   ============================================================ */
(function () {
  'use strict';

  var LS = 'daftar:key';
  var APP_STATE = 'daftar-yousef:v1';
  var IDB_NAME = 'daftar-store';
  var IDB_STORE = 'kv';
  var META_COLL = 'v_meta';
  var META_ID = 'check';
  var AAD_META = 'daftar-meta';
  var ITER = 100000;
  var BUILD = 'v49';
  var COLLS = ['episodes', 'podcasts', 'books', 'tv', 'authors'];

  /* المخزن مش سِر: بيرجّع شفرة بس، ومن غير المفتاح مفيش حاجة تتقرا.
     عشان كده عنوانه وتوكنه هنا، واللينك محتاج المفتاح بس. */
  var DEFAULT_STORE = {
    u: 'https://script.google.com/macros/s/AKfycbzbSaCG4Lztbsmufc37UoCmS3MEtMJTbmzUXF7AcGV6um7viiTFTG8bXbcnB5BeL--aSg/exec',
    t: 'daftar-yousef-7k3m9q'
  };

  var rawFetch = window.fetch.bind(window);
  var key = null;
  var cred = null;
  var unlocked = false;
  var verified = false;

  document.documentElement.classList.add('locked');
  injectStyles();

  var fromHash = readHash();
  if (fromHash) {
    /* اللينك اتفتح: المفتاح بيتحفظ على الجهاز فورًا (localStorage + IndexedDB)
       عشان أيقونة الشاشة الرئيسية تفتح من غير جزء اللينك. */
    var early = mergeCred(fromHash, null);
    saveCred(early);
  }

  boot();

  window.addEventListener('hashchange', function () {
    if (unlocked) return;
    if ((location.hash || '').indexOf('k=') >= 0) location.reload();
  });

  /* ---------- helpers ---------- */

  function enc(s) { return new TextEncoder().encode(s); }
  function dec(b) { return new TextDecoder().decode(b); }

  function b64(buf) {
    var bytes = new Uint8Array(buf), s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }

  function unb64(str) {
    var s = atob(str), out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  function randomKey() {
    var alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    var out = '';
    var buf = new Uint8Array(32);
    crypto.getRandomValues(buf);
    for (var i = 0; i < buf.length; i++) out += alphabet[buf[i] % alphabet.length];
    return out;
  }

  function readHash() {
    var h = (location.hash || '').replace(/^#/, '');
    if (!h) return null;
    var out = {};
    h.split('&').forEach(function (p) {
      var i = p.indexOf('=');
      if (i < 0) return;
      try {
        var val = decodeURIComponent(p.slice(i + 1)).replace(/[\s\u200e\u200f]+/g, '');
        out[decodeURIComponent(p.slice(0, i))] = val;
      } catch (e) {}
    });
    return out && out.k ? out : null;
  }

  function mergeCred(a, b) {
    if (!a && !b) return null;
    var out = {};
    ['k', 'u', 't'].forEach(function (f) {
      out[f] = (a && a[f]) || (b && b[f]) || DEFAULT_STORE[f] || '';
    });
    if (!/^https?:\/\//.test(out.u)) out.u = DEFAULT_STORE.u;
    return out.k ? out : null;
  }

  function readCredLS() {
    try {
      var raw = localStorage.getItem(LS);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  /* ---------- IndexedDB: المفتاح و آخر نسخة ---------- */

  function idb() {
    return new Promise(function (res, rej) {
      try {
        var req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = function () { req.result.createObjectStore(IDB_STORE); };
        req.onsuccess = function () { res(req.result); };
        req.onerror = function () { rej(req.error); };
      } catch (e) { rej(e); }
    });
  }

  function idbGet(name) {
    return idb().then(function (db) {
      return new Promise(function (res) {
        try {
          var tx = db.transaction(IDB_STORE, 'readonly');
          var rq = tx.objectStore(IDB_STORE).get(name);
          rq.onsuccess = function () { res(rq.result || null); };
          rq.onerror = function () { res(null); };
        } catch (e) { res(null); }
      });
    }).catch(function () { return null; });
  }

  function idbSet(name, value) {
    return idb().then(function (db) {
      return new Promise(function (res) {
        try {
          var tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).put(value, name);
          tx.oncomplete = function () { res(true); };
          tx.onerror = function () { res(false); };
        } catch (e) { res(false); }
      });
    }).catch(function () { return false; });
  }

  /* كبح المحاولات الغلط على الجهاز: ٥ محاولات، بعدها ٣٠ ثانية، وبعدها
     الضعف كل مرة. محفوظ محليًا عشان يفضل بعد إعادة التحميل. */
  function readThrottle() {
    try { return JSON.parse(localStorage.getItem('daftar:throttle') || '{}') || {}; } catch (e) { return {}; }
  }
  function writeThrottle(t) {
    try { localStorage.setItem('daftar:throttle', JSON.stringify(t)); } catch (e) {}
  }
  function throttleWaitMs() {
    var t = readThrottle();
    var left = (t.until || 0) - Date.now();
    return left > 0 ? left : 0;
  }
  function noteFailure() {
    var t = readThrottle();
    t.fails = (t.fails || 0) + 1;
    if (t.fails >= 5) {
      var step = Math.min(t.fails - 5, 6);
      t.until = Date.now() + 30000 * Math.pow(2, step);
    }
    writeThrottle(t);
    return t;
  }
  function noteSuccess() { writeThrottle({ fails: 0, until: 0 }); }

  function saveCred(c) {
    if (!c || !c.k) return;
    try { localStorage.setItem(LS, JSON.stringify(c)); } catch (e) {}
    idbSet('cred', c);
  }

  function buildLink(c) {
    return location.origin + location.pathname + '#k=' + encodeURIComponent(c.k);
  }

  /* ---------- crypto ---------- */

  function deriveKey(pass) {
    return crypto.subtle.digest('SHA-256', enc('daftar-yousef|' + pass)).then(function (digest) {
      var salt = new Uint8Array(digest).slice(0, 16);
      return crypto.subtle.importKey('raw', enc(pass), 'PBKDF2', false, ['deriveKey']).then(function (base) {
        return crypto.subtle.deriveKey(
          { name: 'PBKDF2', salt: salt, iterations: ITER, hash: 'SHA-256' },
          base,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt']
        );
      });
    });
  }

  function itemAad(coll, id) { return enc(coll + '|' + id); }

  function seal(k, aad, text) {
    var iv = new Uint8Array(12);
    crypto.getRandomValues(iv);
    return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv, additionalData: aad }, k, enc(text))
      .then(function (ct) {
        var out = new Uint8Array(iv.length + ct.byteLength);
        out.set(iv, 0);
        out.set(new Uint8Array(ct), iv.length);
        return b64(out);
      });
  }

  function openSealed(k, aad, payload) {
    var all = unb64(payload);
    var iv = all.slice(0, 12);
    var ct = all.slice(12);
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv, additionalData: aad }, k, ct)
      .then(function (raw) { return dec(raw); });
  }

  function encryptItem(coll, id, props) {
    return seal(key, itemAad(coll, id), JSON.stringify(props));
  }

  function decryptItem(coll, id, payload) {
    /* atob() بترمي بشكل متزامن لو السجل مش base64 سليم — لازم نرجّع
       وعد مرفوض بدل ما نكسر سلسلة فتح القفل كلها. */
    try {
      return openSealed(key, itemAad(coll, id), payload).then(function (text) { return JSON.parse(text); });
    } catch (e) {
      return Promise.reject(e);
    }
  }

  /* ---------- المخزن ---------- */

  function storeUrl(c, ops) {
    var u = c.u + '?t=' + encodeURIComponent(c.t || '') + '&n=' + Date.now() + Math.floor(Math.random() * 999);
    if (ops) u += '&q=' + encodeURIComponent(JSON.stringify({ ops: ops }));
    return u;
  }

  function fetchDoc(c) {
    /* من غير cache: 'no-store' — سفاري بيعامله غير كروم، والـ n كفاية. */
    return rawFetch(storeUrl(c, null)).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).then(function (doc) {
      if (!doc || !doc.ok) throw new Error('store');
      return doc;
    });
  }

  /* نافذة أطول: Apps Script بعد سكون ممكن ياخد ثواني، والشبكة على الموبايل
     بتسقط أول طلب كتير. بنسجّل سبب آخر فشل عشان يبان للمستخدم. */
  var lastReason = '';
  function rememberError(err, c) {
    var text = describe(err, c);
    var stack = '';
    try { stack = String((err && err.stack) || '').split('\n')[1] || ''; } catch (e) {}
    try {
      localStorage.setItem('daftar:lastErr', text + (stack ? ' || ' + stack.slice(0, 160) : ''));
    } catch (e) {}
    return text;
  }
  function describe(err, c) {
    var name = (err && err.name) || 'Error';
    var msg = (err && err.message) || 'unknown';
    var host = '';
    try { host = new URL(c.u).host; } catch (e) {}
    var extra = (c && c.u && c.u !== DEFAULT_STORE.u) ? ' · عنوان قديم' : '';
    return name + ': ' + msg + (host ? ' · ' + host : '') + extra;
  }

  /* لو العنوان المحفوظ على الجهاز مش هو عنوان المخزن الحالي (رابط قديم)،
     وطلب عليه فشل، بنجرب عنوان المخزن الحالي مرة قبل ما نستسلم. */
  function fetchDocRetry(c) {
    var waits = [0, 1500, 4000, 9000];
    var i = 0;
    function attempt() {
      return fetchDoc(c).catch(function (err) {
        lastReason = rememberError(err, c);
        i++;
        if (i >= waits.length) throw err;
        return new Promise(function (res) { setTimeout(res, waits[i]); }).then(attempt);
      });
    }
    return attempt().catch(function (err) {
      if (!c || !c.k) throw err;
      /* العنوان أو التوكن المحفوظين ممكن يكونوا من نسخة قديمة. بنجرب
         عنوان المخزن الحالي وتوكنه مع بعض، ولو نجحوا بنستبدل المحفوظ. */
      if (c.u === DEFAULT_STORE.u && c.t === DEFAULT_STORE.t) throw err;
      var alt = { k: c.k, u: DEFAULT_STORE.u, t: DEFAULT_STORE.t };
      return fetchDoc(alt).then(function (doc) {
        cred = alt;
        try { saveCred(alt); } catch (e) {}
        lastReason = '';
        return doc;
      });
    });
  }

  function sampleItems(doc, limit) {
    var cols = (doc && doc.collections) || {};
    var out = [];
    Object.keys(cols).forEach(function (name) {
      if (name.indexOf('v_') !== 0 || name === META_COLL) return;
      (cols[name] || []).forEach(function (it) {
        if (out.length < limit && it && it.id && it.enc) out.push({ coll: name, item: it });
      });
    });
    return out;
  }

  /* المفتاح بيتأكد بفك عناصر حقيقية من البيانات، مش بختم منفصل. */
  function keyWorks(doc) {
    var samples = sampleItems(doc, 4);
    if (!samples.length) return Promise.resolve(false);
    var i = 0;
    function next() {
      if (i >= samples.length) return Promise.resolve(false);
      var s = samples[i++];
      return decryptItem(s.coll, s.item.id, s.item.enc)
        .then(function () { return true; })
        .catch(function () { return next(); });
    }
    return next();
  }

  function installShim(c) {
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url);
      if (!url || String(url).indexOf(c.u) !== 0) return rawFetch(input, init);
      return handle(url, init, false);
    };
  }

  function handle(url, init, isRetry) {
    var u;
    try { u = new URL(url); } catch (e) { return rawFetch(url, init); }
    var q = u.searchParams.get('q');
    var ops = null;
    var job = Promise.resolve();

    /* مفيش كتابة من غير مفتاح متأكد: ده اللي بيمنع أي جهاز بمفتاح
       غلط إنه يكتب فوق البيانات. */
    if (q && !verified) {
      /* مفيش كتابة قبل ما المفتاح يتأكد. بنقول للتطبيق «مش متصل» مش «تم»،
         عشان يفضل محتفظ بالتعديل على الجهاز ويرفعه لما يرجع. */
      return Promise.resolve(new Response(JSON.stringify({ ok: false, error: 'offline' }), { status: 200, headers: { 'content-type': 'application/json' } }));
    }

    if (q) {
      job = Promise.resolve().then(function () {
        var payload = JSON.parse(q);
        ops = (payload && payload.ops) || [];
        var chain = Promise.resolve();
        ops.forEach(function (op) {
          chain = chain.then(function () {
            op.c = 'v_' + op.c;
            if (op.op === 'add' && seen[op.c] && seen[op.c][op.id]) op.op = 'update';
            if (op.op === 'add' || op.op === 'update') {
              var props = {};
              for (var k in op.props) if (k !== 'id' && Object.prototype.hasOwnProperty.call(op.props, k)) props[k] = op.props[k];
              return encryptItem(op.c, op.id, props).then(function (payloadStr) {
                op.props = { enc: payloadStr };
              });
            }
          });
        });
        return chain.then(function () {
          payload.ops = ops;
          u.searchParams.set('q', JSON.stringify(payload));
        });
      });
    }

    function landed(doc) {
      if (!ops) return true;
      return ops.every(function (op) {
        if (op.op !== 'add' && op.op !== 'update') return true;
        var list = (doc.collections || {})[op.c] || [];
        for (var i = 0; i < list.length; i++) {
          if (list[i] && list[i].id === op.id && list[i].enc) return true;
        }
        return false;
      });
    }

    return job
      .then(function () { return rawFetch(u.toString(), init); })
      .then(function (res) { return res.json(); })
      .then(function (doc) {
        if (!doc || !doc.ok) return { ok: false, error: 'store' };
        if (ops && !landed(doc) && !isRetry) {
          var retryUrl = new URL(u.toString());
          retryUrl.searchParams.set('n', String(Date.now()));
          return rawFetch(retryUrl.toString(), init)
            .then(function (r) { return r.json(); })
            .then(function (doc2) { return (doc2 && doc2.ok) ? decryptDoc(doc2) : { ok: false, error: 'store' }; });
        }
        return decryptDoc(doc);
      })
      .then(function (out) { return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } }); })
      .catch(function () {
        return new Response(JSON.stringify({ ok: false, error: 'offline' }), { status: 200, headers: { 'content-type': 'application/json' } });
      });
  }

  /* اللي عرفناه من المخزن آخر مرة: عشان أي 'add' لعنصر موجود يتحوّل
     لـ'update' بدل ما يكرر السجل. */
  var seen = {};

  function rememberIds(name, list) {
    var set = {};
    (list || []).forEach(function (it) { if (it && it.id) set[it.id] = true; });
    seen[name] = set;
  }

  function decryptDoc(doc) {
    if (!doc || !doc.ok) return doc;
    var out = { ok: true, seq: Number(doc.seq) || 0, collections: {} };
    var cols = doc.collections || {};
    var names = Object.keys(cols);
    var chain = Promise.resolve();
    var total = 0, bad = 0, badIds = [];
    var maps = {};

    names.forEach(function (name) {
      if (name.indexOf('v_') !== 0 || name === META_COLL) return;
      var plain = name.slice(2);
      var list = cols[name] || [];
      rememberIds(name, list);
      out.collections[plain] = [];
      /* نسخ مكررة من نفس الـid؟ بنعرض واحدة بس — الأحدث — عشان القائمة
         ما تتكررش، والمسح ما ياخدش أربع سطور مع بعض. */
      maps[plain] = { map: {}, order: [] };
      list.forEach(function (it) {
        if (!it || !it.id || !it.enc) return;
        total++;
        chain = chain.then(function () {
          return decryptItem(name, it.id, it.enc)
            .then(function (props) {
              var item = { id: it.id };
              for (var k in props) if (Object.prototype.hasOwnProperty.call(props, k)) item[k] = props[k];
              var m = maps[plain];
              if (!m.map[it.id]) m.order.push(it.id);
              m.map[it.id] = item;
            })
            .catch(function () { bad++; badIds.push({ coll: name, id: it.id }); });
        });
      });
    });

    return chain.then(function () {
      if (total > 0 && bad === total) return { ok: false, error: 'key' };
      Object.keys(maps).forEach(function (plain) {
        out.collections[plain] = maps[plain].order.map(function (id) { return maps[plain].map[id]; });
      });
      out.bad = bad;
      out.badIds = badIds;
      return out;
    });
  }

  function cacheState(collections) {
    var state = {};
    COLLS.forEach(function (k) { state[k] = Array.isArray(collections[k]) ? collections[k] : []; });
    try { localStorage.setItem(APP_STATE, JSON.stringify(state)); } catch (e) {}
    idbSet('state', state);
  }

  /* ---------- التشغيل ---------- */

  function boot() {
    Promise.all([Promise.resolve(readCredLS()), idbGet('cred')])
      .then(function (both) {
        var storedCred = mergeCred(both[0], both[1]);
        cred = mergeCred(fromHash, storedCred);
        if (!cred || !cred.k) { showLock('', false); return; }
        tryOpen(cred.k);
      });
  }

  /* كلمة السر هي المفتاح. بتتكتب مرة على كل جهاز، والجهاز بيفضل فاكرها. */
  function tryOpen(pass, byHand) {
    cred = { k: pass, u: (cred && cred.u) || DEFAULT_STORE.u, t: (cred && cred.t) || DEFAULT_STORE.t };
    deriveKey(pass)
      .then(function (k) {
        key = k;
        return fetchDocRetry(cred);
      })
      .then(function (doc) {
        return keyWorks(doc).then(function (ok) {
          if (!ok) {
            var t = byHand ? noteFailure() : readThrottle();
            var left = throttleWaitMs();
            if (left > 0) showLock('كلمة السر مش مظبوطة. استنى ' + Math.ceil(left / 1000) + ' ثانية وجرب تاني.', true);
            else showLock('كلمة السر مش مظبوطة.', true);
            return;
          }
          noteSuccess();
          verified = true;
          saveCred(cred);
          installShim(cred);
          window.__STORE = { url: cred.u, token: cred.t || '' };
          /* التنضيف قبل أي رسم: دفعة واحدة، ومن غير أي حفظ من المستخدم معاها. */
          return runDedupe(doc).then(function (cleanDoc) {
            return decryptDoc(cleanDoc || doc);
          }).then(function (full) {
            var pending = false;
            try { pending = localStorage.getItem('daftar-yousef:pending') === '1'; } catch (e) {}
            var badIds = (full && full.badIds) || [];
            rememberList('daftar:skipped', badIds.map(function (b) { return b.coll + '/' + b.id; }));
            /* نسخة الجهاز قبل ما نكتب فوقها — هي اللي فيها العناصر التالفة سليمة. */
            var snapshot = null;
            try { snapshot = JSON.parse(localStorage.getItem(APP_STATE) || 'null'); } catch (e) {}
            /* لو فيه تعديلات مش مرفوعة، منلمسش نسخة الجهاز — التطبيق هيدمجها بنفسه. */
            if (full && full.ok && !pending) cacheState(full.collections);
            loadApp();
            /* إصلاح السجلات التالفة من النسخة السليمة اللي على الجهاز. */
            if (badIds.length) {
              healBroken(badIds, snapshot).then(function (healed) {
                rememberList('daftar:healed', healed);
                if (healed && healed.length) {
                  try { window.dispatchEvent(new Event('daftar:online')); } catch (e) {}
                }
              });
            }
          });
        });
      })
      .catch(function (err) {
        /* أي فشل في السلسلة كلها بيتسجل بنصه الحقيقي، مش «network» جاهزة. */
        lastReason = rememberError(err, cred);
        /* المخزن ما وصلش: نعرض آخر نسخة محفوظة بتحذير، وإلا شاشة القفل.
           عمرنا ما بنعرض دفتر فاضي.
           الأهم: نسخة localStorage هي الأحدث دايمًا (بتتكتب مع كل حفظ)،
           فلازم نستخدمها قبل نسخة IndexedDB — غير كده بنرجع لنسخة أقدم
           ونضيّع أي تعديل مش مرفوع. */
        var lsState = null;
        try { lsState = JSON.parse(localStorage.getItem(APP_STATE) || 'null'); } catch (e) {}
        var hasLS = lsState && COLLS.some(function (k) { return (lsState[k] || []).length > 0; });
        if (hasLS) {
          installShim(cred);
          window.__STORE = { url: '', token: '' };
          loadApp(true);
          startReconnect();
          return null;
        }
        return idbGet('state').then(function (cached) {
          var hasCache = cached && COLLS.some(function (k) { return (cached[k] || []).length > 0; });
          if (hasCache) {
            try { localStorage.setItem(APP_STATE, JSON.stringify(cached)); } catch (e) {}
            installShim(cred);
            /* مفيش مخزن لحد ما المفتاح يتأكد والنت يرجع. التطبيق بيحفظ على
               الجهاز ويستنى إشارة 'daftar:online' عشان يرفع. */
            window.__STORE = { url: '', token: '' };
            loadApp(true);
            startReconnect();
            return;
          }
          showLock('مش قادر أوصل للمخزن. جرّب تحديث الصفحة.', true);
        });
      });
  }

  /* سجل تالف واحد مايوقفش الفتح. ولو عندنا نسخة سليمة على الجهاز،
     بنعيد تشفيره ونكتبه فوق السجل التالف من غير تدخّل. */
  function healBroken(badIds, snapshot) {
    if (!badIds || !badIds.length) return Promise.resolve([]);
    var st = snapshot || null;
    if (!st) { try { st = JSON.parse(localStorage.getItem(APP_STATE) || 'null'); } catch (e) {} }
    var wire = [], healed = [];
    badIds.forEach(function (b) {
      var plain = b.coll.indexOf('v_') === 0 ? b.coll.slice(2) : b.coll;
      var list = (st && st[plain]) || [];
      var item = null;
      for (var i = 0; i < list.length; i++) if (list[i] && list[i].id === b.id) { item = list[i]; break; }
      if (!item) return;
      var props = {};
      for (var k in item) if (k !== 'id' && Object.prototype.hasOwnProperty.call(item, k)) props[k] = item[k];
      wire.push({ coll: b.coll, id: b.id, props: props });
    });
    if (!wire.length) return Promise.resolve([]);
    var chain = Promise.resolve();
    var out = [];
    wire.forEach(function (w) {
      chain = chain.then(function () {
        return encryptItem(w.coll, w.id, w.props).then(function (enc) {
          out.push({ op: 'update', c: w.coll, id: w.id, props: { enc: enc } });
          healed.push(w.coll + '/' + w.id);
        }).catch(function () {});
      });
    });
    return chain.then(function () {
      if (!out.length) return [];
      return rawFetch(storeUrl(cred, out)).then(function (r) { return r.json(); })
        .then(function () { return healed; }).catch(function () { return []; });
    });
  }

  function rememberList(key, arr) {
    try { localStorage.setItem(key, JSON.stringify(arr || [])); } catch (e) {}
  }

  /* ---------- تنضيف التكرار ----------
     المخزن بيقبل نسخ متعددة لنفس الـid. المفتاح عند التطبيق، فهو اللي
     يقدر يفك كل نسخة ويقارن النص: لو كل النسخ بنفس المحتوى بيفضل واحدة،
     ولو مختلفة مابنمسحش حاجة وبنبلّغ. ممنوع يشتغل وفيه تعديلات معلّقة. */

  function dedupeCollection(name, list) {
    var by = {}, order = [];
    (list || []).forEach(function (it) {
      if (!it || !it.id || !it.enc) return;
      if (!by[it.id]) { by[it.id] = []; order.push(it.id); }
      by[it.id].push(it);
    });
    var keep = [], conflicts = [], dups = [];
    var chain = Promise.resolve();
    order.forEach(function (id) {
      chain = chain.then(function () {
        var copies = by[id];
        if (copies.length === 1) { keep.push(copies[0]); return; }
        return Promise.all(copies.map(function (c) {
          return decryptItem(name, id, c.enc)
            .then(function (props) { return { rec: c, text: JSON.stringify(props) }; })
            .catch(function () { return { rec: c, text: null }; });
        })).then(function (dec) {
          var texts = dec.map(function (d) { return d.text; });
          var allReadable = texts.every(function (t) { return t !== null; });
          var same = allReadable && texts.every(function (t) { return t === texts[0]; });
          var chosen = dec[dec.length - 1].rec;
          keep.push(chosen);
          if (!same) conflicts.push(name + '/' + id);
          else dups.push({ coll: name, id: id, enc: chosen.enc });
        });
      });
    });
    return chain.then(function () {
      return { keep: keep, conflicts: conflicts, dups: dups, had: (list || []).length };
    });
  }

  function runDedupe(doc) {
    var pending = false;
    try { pending = localStorage.getItem('daftar-yousef:pending') === '1'; } catch (e) {}
    if (pending) {
      rememberList('daftar:dedupe', { at: Date.now(), skipped: 'pending', before: {}, after: {}, conflicts: [] });
      return Promise.resolve(doc);
    }
    var cols = doc.collections || {};
    var names = Object.keys(cols).filter(function (n) { return n.indexOf('v_') === 0 && n !== META_COLL; });
    var before = {}, conflicts = [], ops = [];
    var chain = Promise.resolve();
    names.forEach(function (name) {
      chain = chain.then(function () {
        return dedupeCollection(name, cols[name]).then(function (res) {
          before[name] = res.had;
          if (res.conflicts.length) conflicts = conflicts.concat(res.conflicts);
          res.dups.forEach(function (d) {
            ops.push({ op: 'remove', c: d.coll, id: d.id });
            ops.push({ op: 'add', c: d.coll, id: d.id, props: { enc: d.enc } });
          });
          cols[name] = res.keep;
        });
      });
    });
    return chain.then(function () {
      if (!ops.length) {
        rememberList('daftar:dedupe', { at: Date.now(), before: before, after: before, conflicts: conflicts, written: 0 });
        return doc;
      }
      var after = {};
      names.forEach(function (n) { after[n] = (cols[n] || []).length; });
      var payload = { ops: ops };
      return rawFetch(storeUrl(cred, ops)).then(function (r) { return r.json(); }).then(function (res) {
        if (!res || !res.ok) throw new Error('dedupe-write');
        rememberList('daftar:dedupe', { at: Date.now(), before: before, after: after, conflicts: conflicts, written: ops.length / 2 });
        return res;
      }).catch(function (err) {
        rememberList('daftar:dedupe', { at: Date.now(), before: before, after: before, conflicts: conflicts, error: String(err && err.message || err) });
        return doc;
      });
    });
  }

  /* أول ما النت يرجع: نتأكد من المفتاح على بيانات حقيقية، وبعدها نوصّل
     المخزن ونقول للتطبيق يرفع اللي على الجهاز. */
  function startReconnect() {
    if (verified) return;
    var busy = false, keyProblem = false;
    function tick() {
      if (verified || busy) return;
      busy = true;
      fetchDoc(cred)
        .then(function (doc) {
          return keyWorks(doc).then(function (ok) { return { doc: doc, ok: ok }; });
        })
        .then(function (res) {
          busy = false;
          if (!res.ok) {
            /* المخزن وصل، بس المفتاح اللي على الجهاز مش بيفتحه.
               مفيش فايدة من إعادة المحاولة — لازم كلمة السر الحالية. */
            keyProblem = true;
            showOfflineBar('key', '');
            return;
          }
          keyProblem = false;
          verified = true;
          noteSuccess();
          window.__STORE = { url: cred.u, token: cred.t || '' };
          removeOfflineBar();
          try { window.dispatchEvent(new Event('daftar:online')); } catch (e) {}
        })
        .catch(function (err) {
          busy = false;
          lastReason = rememberError(err, cred);
          showOfflineBar('net', lastReason);
          setTimeout(tick, 15000);
        });
    }
    window.__LOCK_RETRY = tick;
    window.addEventListener('online', tick);
    setTimeout(tick, 15000);
  }

  /* شريط واضح: سبب المشكلة + زرار محاولة فورية. */
  function removeOfflineBar() {
    var bar = document.getElementById('dfr-offline');
    if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
  }

  function showOfflineBar(kind, why) {
    var bar = document.getElementById('dfr-offline');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'dfr-offline';
      document.body.appendChild(bar);
    }
    var msg = kind === 'key'
      ? 'المفتاح اللي على الجهاز مش بيفتح المخزن'
      : 'مش متصل — دي آخر نسخة محفوظة على الجهاز';
    msg = msg + ' · ' + BUILD;
    var label = kind === 'key' ? 'اكتب كلمة السر' : 'جرّب تاني';
    bar.innerHTML = '';
    var span = document.createElement('span');
    span.className = 'dfr-msg';
    span.textContent = msg;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'dfr-retry';
    btn.textContent = label;
    btn.addEventListener('click', function () {
      if (kind === 'key') { document.documentElement.classList.remove('open'); showLock('', false); return; }
      btn.disabled = true;
      btn.textContent = 'بجرّب…';
      if (window.__LOCK_RETRY) window.__LOCK_RETRY();
      setTimeout(function () { btn.disabled = false; btn.textContent = 'جرّب تاني'; }, 3000);
    });
    bar.appendChild(span);
    bar.appendChild(btn);
    if (why) {
      var small = document.createElement('span');
      small.className = 'dfr-why';
      small.textContent = 'السبب: ' + why;
      bar.appendChild(small);
    }
  }

  function loadApp(offline) {
    var s = document.createElement('script');
    s.src = './app.js?v=49tt';
    s.onload = function () {
      unlocked = true;
      document.documentElement.classList.remove('locked');
      document.documentElement.classList.add('open');
      if (offline) showOfflineBar('net', lastReason || 'network');
      mountControl();
    };
    document.body.appendChild(s);
  }

  /* ---------- واجهة القفل ---------- */

  function injectStyles() {
    var css = document.createElement('style');
    css.textContent = [
      'html.locked body > .topbar,html.locked body > .shell,html.locked body > .foot,',
      'html.locked body > .sheet,html.locked body > .sheet-backdrop,html.locked body > .toast,html.locked body > .grain{display:none!important}',
      'html.open body > #dfr-lock{display:none!important}',
      '#dfr-offline{position:fixed;inset-block-start:0;inset-inline:0;z-index:65;padding:7px 12px;text-align:center;',
      'font-size:11.5px;color:#1a1408;background:linear-gradient(180deg,#e6cb92,#d9b978);display:flex;gap:8px;',
      'align-items:center;justify-content:center;flex-wrap:wrap}',
      '#dfr-offline .dfr-msg{font-weight:600}',
      '#dfr-offline button{height:26px;padding:0 12px;border-radius:999px;border:1px solid rgba(26,20,8,.35);',
      'background:rgba(255,255,255,.55);color:#1a1408;font:inherit;font-size:11.5px;font-weight:600;cursor:pointer}',
      '#dfr-offline .dfr-why{opacity:.7;font-size:10.5px}',
      '#dfr-lock{min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:28px 20px 40px;box-sizing:border-box}',
      '#dfr-lock .lock-card{width:100%;max-width:380px;text-align:center}',
      '#dfr-lock .lock-mark{width:62px;height:62px;margin:0 auto 18px;border-radius:50%;display:grid;place-items:center;',
      'border:1px solid rgba(217,185,120,.45);color:#ffc670;font-family:Amiri,serif;font-size:30px;background:rgba(217,185,120,.06)}',
      '#dfr-lock h1{font-family:Amiri,serif;font-size:27px;margin:0 0 10px;color:#f4efe6;font-weight:400;line-height:1.35}',
      '#dfr-lock p{margin:0 0 18px;color:#b9b3c6;font-size:14px;line-height:1.85}',
      '#dfr-lock .lock-err{color:#ffb457;font-size:13px;margin:0 0 14px;min-height:18px}',
      '#dfr-lock form{display:flex;gap:8px;margin-top:6px}',
      '#dfr-lock input{flex:1;min-width:0;height:46px;border-radius:12px;border:1px solid rgba(255,255,255,.12);',
      'background:rgba(255,255,255,.04);color:#f4efe6;font:inherit;font-size:13px;padding:0 12px;direction:ltr;text-align:left}',
      '#dfr-lock button{height:46px;padding:0 18px;border-radius:12px;border:1px solid rgba(217,185,120,.45);',
      'background:linear-gradient(180deg,#e6cb92,#d9b978);color:#1a1408;font:inherit;font-size:14px;font-weight:600;cursor:pointer}',
      '#dfr-lock .lock-note{margin-top:22px;font-size:11.5px;color:#7f7a91;line-height:1.7}',
      '#dfr-key{position:fixed;inset-block-end:14px;inset-inline-start:14px;z-index:60;width:38px;height:38px;border-radius:50%;',
      'display:grid;place-items:center;border:1px solid rgba(217,185,120,.32);background:rgba(10,14,26,.86);color:#d9b978;cursor:pointer;',
      'backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px)}',
      '#dfr-sheet{position:fixed;inset:0;z-index:70;display:grid;place-items:end center;background:rgba(4,6,12,.62);padding:0}',
      '#dfr-sheet .dfr-panel{width:100%;max-width:430px;background:#0b1020;border:1px solid rgba(255,255,255,.09);',
      'border-radius:20px 20px 0 0;padding:22px 20px calc(22px + env(safe-area-inset-bottom));box-sizing:border-box}',
      '#dfr-sheet h2{font-family:Amiri,serif;font-size:20px;margin:0 0 6px;color:#f4efe6;font-weight:400}',
      '#dfr-sheet p{margin:0 0 16px;color:#b9b3c6;font-size:13px;line-height:1.8}',
      '#dfr-sheet .dfr-row{display:flex;flex-direction:column;gap:9px;margin-bottom:14px}',
      '#dfr-sheet button{height:44px;border-radius:12px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04);',
      'color:#f4efe6;font:inherit;font-size:13.5px;cursor:pointer;padding:0 14px;text-align:center}',
      '#dfr-sheet button.gold{border-color:rgba(217,185,120,.45);background:linear-gradient(180deg,#e6cb92,#d9b978);color:#1a1408;font-weight:600}',
      '#dfr-sheet .dfr-link{direction:ltr;text-align:left;word-break:break-all;font-size:11px;color:#7f7a91;',
      'background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.07);border-radius:10px;padding:10px;margin-bottom:12px;max-height:88px;overflow:auto}',
      '#dfr-sheet .dfr-close{background:none;border:none;color:#7f7a91;height:auto;padding:8px 0 0;font-size:12.5px}'
    ].join('');
    document.head.appendChild(css);
  }

  function showLock(message, isError) {
    document.documentElement.classList.add('locked');
    var host = document.getElementById('dfr-lock');
    if (!host) {
      host = document.createElement('div');
      host.id = 'dfr-lock';
      document.body.appendChild(host);
    }
    host.innerHTML = '';

    var card = document.createElement('div');
    card.className = 'lock-card';

    var mark = document.createElement('div');
    mark.className = 'lock-mark';
    mark.textContent = 'ي';

    var h1 = document.createElement('h1');
    h1.textContent = 'اكتب كلمة السر';

    var p = document.createElement('p');
    p.textContent = 'الدفتر مشفّر. كلمة السر هي المفتاح: من غيرها مفيش حاجة بتظهر هنا — ولا حلقة، ولا كتاب، ولا ملاحظة.';

    var err = document.createElement('p');
    err.className = 'lock-err';
    err.textContent = message || '';

    var form = document.createElement('form');
    var input = document.createElement('input');
    input.type = 'password';
    input.placeholder = 'كلمة السر';
    input.autocapitalize = 'off';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('aria-label', 'كلمة السر');
    input.dir = 'ltr';
    var btn = document.createElement('button');
    btn.type = 'submit';
    btn.textContent = 'افتح';
    form.appendChild(input);
    form.appendChild(btn);

    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var wait = throttleWaitMs();
      if (wait > 0) {
        err.textContent = 'محاولات كتير غلط. استنى ' + Math.ceil(wait / 1000) + ' ثانية وجرب تاني.';
        return;
      }
      var pass = (input.value || '').trim();
      if (!pass) return;
      btn.disabled = true;
      btn.textContent = 'بيفتح…';
      err.textContent = '';
      tryOpen(pass, true);
      setTimeout(function () { btn.disabled = false; btn.textContent = 'افتح'; }, 6000);
    });

    var note = document.createElement('p');
    note.className = 'lock-note';
    note.setAttribute('data-build', BUILD);
    note.textContent = (isError
      ? 'لو كلمة السر صح وبرضه ظهرت الرسالة دي، يمكن النت قطع. جرّب تحديث الصفحة.'
      : 'اكتب كلمة السر مرة واحدة على كل جهاز. الجهاز بيفضلها فاكرها بعد كده، وأيقونة الشاشة الرئيسية بتفتح على طول.') + ' · ' + BUILD;

    card.appendChild(mark);
    card.appendChild(h1);
    card.appendChild(p);
    card.appendChild(err);
    card.appendChild(form);
    if (note.textContent) card.appendChild(note);
    host.appendChild(card);
  }

  /* ---------- زر المفتاح ---------- */

  function mountControl() {
    var btn = document.createElement('button');
    btn.id = 'dfr-key';
    btn.type = 'button';
    btn.setAttribute('aria-label', 'اللينك والمفتاح');
    btn.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="10.5" width="16" height="10" rx="2.5"/><path d="M8 10.5V7a4 4 0 0 1 8 0v3.5"/></svg>';
    btn.addEventListener('click', openSheet);
    /* المفتاح مش فعل أساسي: مكانه في الشريط اللي فوق مع باقي الأيقونات،
       عشان الركن اللي تحت يبقى لزرار الإضافة لوحده. */
    var tools = document.querySelector('.topbar-tools');
    if (tools) {
      btn.className = 'icon-btn';
      btn.style.position = 'static';
      btn.style.inset = 'auto';
      btn.style.color = '#d9b978';
      tools.insertBefore(btn, tools.firstChild);
    } else {
      document.body.appendChild(btn);
    }
  }

  function openSheet() {
    var old = document.getElementById('dfr-sheet');
    if (old) old.remove();

    var sheet = document.createElement('div');
    sheet.id = 'dfr-sheet';

    var panel = document.createElement('div');
    panel.className = 'dfr-panel';

    var h2 = document.createElement('h2');
    h2.textContent = 'كلمة السر';

    var p = document.createElement('p');
    p.textContent = 'دي كلمة السر اللي بتفتح الدفتر. اكتبها مرة واحدة على أي جهاز جديد، والجهاز هيفضلها فاكرها.';

    var linkBox = document.createElement('div');
    linkBox.className = 'dfr-link';
    linkBox.textContent = (cred && cred.k) || '';

    var rows = document.createElement('div');
    rows.className = 'dfr-row';

    var copyBtn = document.createElement('button');
    copyBtn.className = 'gold';
    copyBtn.type = 'button';
    copyBtn.textContent = 'انسخ كلمة السر';
    copyBtn.addEventListener('click', function () {
      var link = (cred && cred.k) || '';
      var done = function () { copyBtn.textContent = 'اتنسخت ✓'; setTimeout(function () { copyBtn.textContent = 'انسخ كلمة السر'; }, 1800); };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(link).then(done, function () { fallbackCopy(link); done(); });
      } else { fallbackCopy(link); done(); }
    });

    var changeBtn = document.createElement('button');
    changeBtn.type = 'button';
    changeBtn.textContent = 'غيّر كلمة السر (القديمة تبقى ميتة)';
    changeBtn.addEventListener('click', function () {
      var fresh = (window.prompt('اكتب كلمة السر الجديدة (٤ حروف أو أرقام على الأقل). هعيد تشفير كل حاجة بيها، والقديمة مش هتفتح تاني.') || '').trim();
      if (!fresh) return;
      if (fresh.length < 4) { window.alert('أقصر مسموح ٤ حروف أو أرقام.'); return; }
      changeKey(changeBtn, linkBox, fresh);
    });

    var forgetBtn = document.createElement('button');
    forgetBtn.type = 'button';
    forgetBtn.textContent = 'امسح المفتاح من الجهاز ده';
    forgetBtn.addEventListener('click', function () {
      if (!confirm('الجهاز ده هينسى المفتاح، وهتحتاج اللينك تاني عشان تفتح.')) return;
      try { localStorage.removeItem(LS); } catch (e) {}
      idbSet('cred', null);
      location.hash = '';
      location.reload();
    });

    var closeBtn = document.createElement('button');
    closeBtn.className = 'dfr-close';
    closeBtn.type = 'button';
    closeBtn.textContent = 'إغلاق';
    closeBtn.addEventListener('click', function () { sheet.remove(); });

    rows.appendChild(copyBtn);
    rows.appendChild(changeBtn);
    rows.appendChild(forgetBtn);

    panel.appendChild(h2);
    panel.appendChild(p);
    panel.appendChild(linkBox);
    panel.appendChild(rows);
    panel.appendChild(closeBtn);
    sheet.appendChild(panel);

    sheet.addEventListener('click', function (ev) { if (ev.target === sheet) sheet.remove(); });
    document.body.appendChild(sheet);
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    ta.remove();
  }

  function changeKey(btn, linkBox, fresh) {
    btn.disabled = true;
    btn.textContent = 'بيتغيّر… (ممكن ياخد دقيقة)';
    var oldKey = key;
    var freshKey = null;

    deriveKey(fresh)
      .then(function (k) { freshKey = k; return fetchDocRetry(cred); })
      .then(function (doc) { return reencryptAll(doc, oldKey, freshKey); })
      .then(function () {
        return seal(freshKey, enc(AAD_META), 'daftar').then(function (tag) {
          return rawFetch(storeUrl(cred, [{ op: 'update', c: META_COLL, id: META_ID, props: { tag: tag, v: 3 } }]))
            .then(function (r) { return r.json(); });
        });
      })
      .then(function () {
        key = freshKey;
        cred = { k: fresh, u: cred.u, t: cred.t };
        saveCred(cred);
        if (linkBox) linkBox.textContent = cred.k;
        btn.textContent = 'اتغيرت ✓ — اكتبها على أجهزتك';
        btn.disabled = false;
        if (fresh.length < 8) showShortNote((linkBox && linkBox.parentNode) || null);
      })
      .catch(function () {
        btn.textContent = 'مش قادر أغير المفتاح دلوقتي';
        btn.disabled = false;
      });
  }

  /* سطر واحد هادي، مرة واحدة، مش بيمنع حاجة. */
  function showShortNote(panel) {
    if (!panel || panel.querySelector('.dfr-short')) return;
    var note = document.createElement('p');
    note.className = 'dfr-short';
    note.style.cssText = 'margin:10px 0 0;font-size:12px;color:#b9b3c6;line-height:1.7;border-top:1px solid rgba(255,255,255,.08);padding-top:10px';
    note.textContent = 'كود قصير أسهل في الكتابة، بس أضعف لو حد شاف المخزن. لو حبيت، غيّره لكلمة أطول في أي وقت.';
    var close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'تمام';
    close.style.cssText = 'margin-top:8px;height:34px;font-size:12px;color:#7f7a91;background:none;border:1px solid rgba(255,255,255,.1)';
    close.addEventListener('click', function () { note.remove(); });
    note.appendChild(document.createElement('br'));
    note.appendChild(close);
    panel.appendChild(note);
  }

  function reencryptAll(doc, oldKey, newKey) {
    var cols = doc.collections || {};
    var ops = [];
    Object.keys(cols).forEach(function (name) {
      if (name.indexOf('v_') !== 0 || name === META_COLL) return;
      (cols[name] || []).forEach(function (it) {
        if (!it || !it.id || !it.enc) return;
        ops.push({ coll: name, id: it.id, payload: it.enc });
      });
    });

    var i = 0;
    function step() {
      if (i >= ops.length) return Promise.resolve();
      var batch = ops.slice(i, i + 4);
      i += 4;
      var chain = Promise.resolve();
      var wire = [];
      batch.forEach(function (o) {
        chain = chain.then(function () {
          return openSealed(oldKey, itemAad(o.coll, o.id), o.payload)
            .then(function (text) { return seal(newKey, itemAad(o.coll, o.id), text); })
            .then(function (fresh) { wire.push({ op: 'update', c: o.coll, id: o.id, props: { enc: fresh } }); })
            .catch(function () {});
        });
      });
      return chain
        .then(function () {
          if (!wire.length) return null;
          return rawFetch(storeUrl(cred, wire)).then(function (r) { return r.json(); });
        })
        .then(step);
    }
    return step();
  }
})();
