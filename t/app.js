/* ============================================================
   دفتر يوسف — التطبيق
   ============================================================ */
(function () {
  'use strict';

  window.APP_BUILD = '20';

  var SEED = window.SEED || { episodes: [], podcasts: [], books: [], tv: [], authors: [] };
  var KEY = 'daftar-yousef:v1';

  var TABS = [
    { id: 'overview', label: 'نظرة عامة' },
    { id: 'podcasts', label: 'البودكاست', count: function (s) { return s.episodes.length; } },
    { id: 'books', label: 'الكتب', count: function (s) { return s.books.length; } },
    { id: 'tv', label: 'التلفزيون', count: function (s) { return s.tv.length; } }
  ];

  var TV_SECTIONS = ['مسلسلات', 'أفلام', 'أنيمي مسلسلات', 'أنيمي أفلام'];
  var BOOK_SECTIONS = ['روايات', 'كتب'];

  /* ---------- state ---------- */

  function clone(v) { return JSON.parse(JSON.stringify(v)); }

  function seedState() {
    return {
      episodes: clone(SEED.episodes || []),
      podcasts: clone(SEED.podcasts || []),
      books: clone(SEED.books || []),
      tv: clone(SEED.tv || []),
      authors: clone(SEED.authors || [])
    };
  }

  var state;
  try {
    var raw = localStorage.getItem(KEY);
    state = raw ? JSON.parse(raw) : seedState();
  } catch (e) { state = seedState(); }
  if (!state || !Array.isArray(state.episodes)) state = seedState();

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); setDirty(true); queueSync(); return true; }
    catch (e) { toast('مش قادر أحفظ على الجهاز'); return false; }
  }

  /* ---------- المخزن المشترك (بيشتغل لما يكون فيه رابط) ---------- */

  /* المخزن بيتقرا وقت الحاجة، مش وقت تحميل الصفحة: القفل بيوصّل المخزن
     بعد ما يتأكد المفتاح، ولو النت رجع بعد ما الصفحة فتحت. */
  function storeCfg() {
    var s = window.__STORE;
    if (s && s.url) return { url: s.url, token: s.token || '' };
    return null;
  }
  var DIRTY = 'daftar-yousef:pending';
  function isDirty() { try { return localStorage.getItem(DIRTY) === '1'; } catch (e) { return false; } }
  function setDirty(on) { try { if (on) localStorage.setItem(DIRTY, '1'); else localStorage.removeItem(DIRTY); } catch (e) {} }
  var COLLS = ['episodes', 'podcasts', 'books', 'tv', 'authors'];
  var lastSynced = null;
  var syncTimer = null;

  function storeUrl(ops) {
    var cfg = storeCfg();
    if (!cfg) return '';
    var u = cfg.url + '?t=' + encodeURIComponent(cfg.token) + '&n=' + Date.now();
    if (ops) u += '&q=' + encodeURIComponent(JSON.stringify({ ops: ops }));
    return u;
  }

  function fromStore(doc) {
    var c = (doc && doc.collections) || {};
    var out = {};
    COLLS.forEach(function (k) { out[k] = Array.isArray(c[k]) ? c[k] : []; });
    return out;
  }

  function diffOps(prev, next) {
    var ops = [];
    COLLS.forEach(function (k) {
      var a = (prev && prev[k]) || [];
      var b = next[k] || [];
      var old = {}, cur = {};
      a.forEach(function (x) { if (x && x.id) old[x.id] = x; });
      b.forEach(function (x) { if (x && x.id) cur[x.id] = x; });
      b.forEach(function (x) {
        if (!x || !x.id) return;
        if (!old[x.id]) ops.push({ op: 'add', c: k, id: x.id, props: x });
        else if (JSON.stringify(old[x.id]) !== JSON.stringify(x)) ops.push({ op: 'update', c: k, id: x.id, props: x });
      });
      a.forEach(function (x) { if (x && x.id && !cur[x.id]) ops.push({ op: 'remove', c: k, id: x.id }); });
    });
    return ops;
  }

  /* رسالة صادقة: لو مفيش مخزن، أو الرفع فشل، بنقولها. */
  function savedToast(base) {
    if (!storeCfg()) { toast(base + ' على الجهاز — هتترفع أول ما النت يرجع'); return; }
    toast(base);
    setTimeout(function () {
      if (isDirty()) toast('مش اترفع على المخزن — محفوظ على الجهاز');
    }, 2400);
  }

  function setSyncBadge(text) {
    var el = document.getElementById('sync-state');
    if (el) el.textContent = text;
  }

  /* ---------- المزامنة ---------- */

  var BADGE = {
    ok: 'محفوظ على كل أجهزتك',
    pushing: 'بيتحفظ…',
    device: 'محفوظ على الجهاز — هيترفع أول ما النت يرجع',
    failed: 'مش محفوظ على المخزن — النسخة على الجهاز',
    offline: 'مش متصل — النسخة على الجهاز',
    offlineDirty: 'مش متصل — تعديلاتك على الجهاز وهتترفع لما النت يرجع'
  };
  function offlineBadge() { setSyncBadge(isDirty() ? BADGE.offlineDirty : BADGE.offline); }

  function scheduleRetry() {
    if (retryTimer) return;
    retryTimer = setTimeout(function () {
      retryTimer = null;
      if (storeCfg()) bootSync(); else scheduleRetry();
    }, 15000);
  }

  function pushChanges() {
    var cfg = storeCfg();
    if (!cfg) { offlineBadge(); scheduleRetry(); return; }
    var ops = diffOps(lastSynced, state);
    if (!ops.length) { setDirty(false); setSyncBadge(BADGE.ok); return; }
    var batches = [];
    for (var i = 0; i < ops.length; i += 10) batches.push(ops.slice(i, i + 10));
    setSyncBadge(BADGE.pushing);
    var chain = Promise.resolve();
    batches.forEach(function (batch) {
      chain = chain.then(function () {
        return fetch(storeUrl(batch), { cache: 'no-store' })
          .then(function (r) { return r.json(); })
          .then(function (doc) {
            if (!doc || !doc.ok) throw new Error('store');
            lastSynced = fromStore(doc);
          });
      });
    });
    chain
      .then(function () {
        setDirty(false);
        try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}
        setSyncBadge(BADGE.ok);
      })
      .catch(function () {
        /* اللي على الجهاز لسه هو الصح: منمسحوش ومنقولش إنه اتحفظ. */
        setDirty(true);
        setSyncBadge(BADGE.failed);
        scheduleRetry();
      });
  }

  function queueSync() {
    if (!storeCfg()) { offlineBadge(); scheduleRetry(); return; }
    clearTimeout(syncTimer);
    syncTimer = setTimeout(pushChanges, 500);
  }

  /* الدمج: اللي على الجهاز بيكسب لو فيه تعديلات مش مرفوعة،
     والباقي من المخزن بيضاف — مفيش استبدال بيمسح شغل. */
  function mergeState(remote, local) {
    var out = {};
    COLLS.forEach(function (k) {
      var byId = {}, order = [];
      (local[k] || []).forEach(function (x) { if (x && x.id && !byId[x.id]) { byId[x.id] = x; order.push(x.id); } });
      (remote[k] || []).forEach(function (x) { if (x && x.id && !byId[x.id]) { byId[x.id] = x; order.push(x.id); } });
      out[k] = order.map(function (id) { return byId[id]; });
    });
    return out;
  }

  function bootSync() {
    var cfg = storeCfg();
    if (!cfg) { offlineBadge(); scheduleRetry(); return; }
    fetch(storeUrl(null), { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (doc) {
        if (!doc || !doc.ok) { setSyncBadge(BADGE.failed); scheduleRetry(); return; }
        var remote = fromStore(doc);
        var filled = COLLS.some(function (k) { return remote[k].length > 0; });
        if (!filled) { lastSynced = clone(remote); pushChanges(); return; }
        if (isDirty()) {
          state = mergeState(remote, state);
          lastSynced = clone(remote);
          try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}
          render();
          pushChanges();
          return;
        }
        state = remote;
        lastSynced = clone(remote);
        try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}
        render();
        setSyncBadge(BADGE.ok);
      })
      .catch(function () { setSyncBadge(BADGE.failed); scheduleRetry(); });
  }

  window.addEventListener('daftar:online', function () { bootSync(); });
  window.addEventListener('online', function () { if (storeCfg()) bootSync(); });

  var ui = {
    tab: 'overview',
    q: '',
    chip: { podcasts: 'all', books: 'all', tv: 'all' },
    bookSection: 'روايات',
    bookView: 'list',
    tvSection: 'مسلسلات',
    open: {},
    notesOpen: {},
    sel: null
  };

  /* ---------- helpers ---------- */

  var AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
  var FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
  var MARKS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;

  function norm(v) {
    return String(v == null ? '' : v)
      .replace(MARKS, '')
      .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627')
      .replace(/\u0649/g, '\u064A')
      .replace(/\u0629/g, '\u0647')
      .replace(/[\u0660-\u0669]/g, function (d) { return String(AR_DIGITS.indexOf(d)); })
      .replace(/[\u06F0-\u06F9]/g, function (d) { return String(FA_DIGITS.indexOf(d)); })
      .toLowerCase();
  }

  function toEn(v) {
    return String(v == null ? '' : v)
      .replace(/[\u0660-\u0669]/g, function (d) { return String(AR_DIGITS.indexOf(d)); })
      .replace(/[\u06F0-\u06F9]/g, function (d) { return String(FA_DIGITS.indexOf(d)); });
  }

  function digits(v) { return toEn(v == null ? '' : v).replace(/[^0-9]/g, ''); }

  var nf = new Intl.NumberFormat('ar-EG');
  function num(n) { return nf.format(Number(n) || 0); }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  var df = new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' });
  function date(v) {
    if (!v) return '';
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v));
    if (!m) return String(v);
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (isNaN(d.getTime())) return String(v);
    return df.format(d);
  }

  function shortDate(v) {
    if (!v) return '';
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v));
    if (!m) return String(v);
    return num(Number(m[3])) + ' ' + new Intl.DateTimeFormat('ar-EG', { month: 'short' }).format(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  }

  function daysBetween(a, b) {
    if (!a || !b) return null;
    var s = /^(\d{4})-(\d{2})-(\d{2})$/.exec(a);
    var e = /^(\d{4})-(\d{2})-(\d{2})$/.exec(b);
    if (!s || !e) return null;
    var d1 = Date.UTC(Number(s[1]), Number(s[2]) - 1, Number(s[3]));
    var d2 = Date.UTC(Number(e[1]), Number(e[2]) - 1, Number(e[3]));
    return Math.round((d2 - d1) / 86400000) + 1;
  }

  function humanDays(n) {
    if (n == null) return '';
    if (n <= 0) return 'يوم واحد';
    if (n === 1) return 'يوم واحد';
    if (n === 2) return 'يومين';
    if (n <= 10) return num(n) + ' أيام';
    return num(n) + ' يوم';
  }

  // "01:46" أو "2 h" أو "34 min." أو "59 min" → دقائق
  function minutes(v) {
    var s = toEn(String(v || '')).trim().toLowerCase();
    if (!s) return 0;
    var m = /^(\d{1,2}):(\d{2})$/.exec(s);
    if (m) return Number(m[1]) * 60 + Number(m[2]);
    m = /^(\d+(?:\.\d+)?)\s*(?:h|hr|hour|ساعة|ساعات)/.exec(s);
    if (m) return Math.round(Number(m[1]) * 60);
    m = /^(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|دقيقة|دقايق|دقائق)/.exec(s);
    if (m) return Math.round(Number(m[1]));
    m = /^(\d+(?:\.\d+)?)$/.exec(s);
    if (m) return Math.round(Number(m[1]));
    return 0;
  }

  function humanMinutes(total) {
    var h = Math.floor(total / 60);
    var m = total % 60;
    if (h && m) return num(h) + ' س ' + num(m) + ' د';
    if (h) return num(h) + ' ساعة';
    return num(m) + ' دقيقة';
  }

  function stars(rating, label) {
    var r = Math.max(0, Math.min(5, Number(rating) || 0));
    var out = '<span class="stars" aria-label="' + num(r) + ' من ٥">';
    for (var i = 1; i <= 5; i++) out += '<span' + (i <= r ? '' : ' class="off"') + '>★</span>';
    out += '</span>';
    if (label) out += '<span class="stars-lbl">' + esc(label) + '</span>';
    return out;
  }

  function has(v) { return v != null && String(v).trim() !== ''; }

  function sortKey(item) { return item.end || item.start || ''; }

  function byDateDesc(a, b) {
    var ka = sortKey(a), kb = sortKey(b);
    if (ka === kb) return String(a.title || a.book || a.episode || a.name || '').localeCompare(String(b.title || b.book || b.episode || b.name || ''), 'ar');
    return ka < kb ? 1 : -1;
  }

  function matches(q, fields) {
    if (!q) return true;
    var tokens = norm(q).split(/\s+/).filter(Boolean);
    var hay = norm(fields.join(' '));
    return tokens.every(function (t) { return hay.indexOf(t) >= 0; });
  }

  function uid(prefix) { return prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

  function toast(msg) {
    var el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.hidden = true; }, 2200);
  }

  /* ---------- جمع كل شيء في قائمة واحدة ---------- */

  function collect(s) {
    var out = [];
    s.episodes.forEach(function (e) { out.push({ kind: 'episode', id: e.id, item: e, title: e.episode || 'حلقة', sub: e.podcast || '', rating: e.rating, date: sortKey(e) }); });
    s.books.forEach(function (b) { out.push({ kind: 'book', id: b.id, item: b, title: b.book || 'كتاب', sub: b.author || '', rating: b.rating, date: sortKey(b) }); });
    s.tv.forEach(function (t) { out.push({ kind: 'tv', id: t.id, item: t, title: t.title || 'عمل', sub: t.section || '', rating: t.rating, date: sortKey(t) }); });
    return out;
  }

  var KIND_LABEL = { episode: 'بودكاست', book: 'كتاب', tv: 'تلفزيون' };

  function stats(s) {
    var mins = 0;
    s.episodes.forEach(function (e) { mins += minutes(e.duration); });
    var booksDone = s.books.filter(function (b) { return has(b.end); }).length;
    var pages = 0;
    s.books.forEach(function (b) { if (has(b.end)) { var p = parseInt(toEn(b.pages || '0').replace(/[^0-9]/g, ''), 10); if (p) pages += p; } });
    var eps = 0;
    s.tv.forEach(function (t) { var c = parseInt(toEn(t.count || '0').replace(/[^0-9]/g, ''), 10); if (c) eps += c; });
    var rated = s.episodes.concat(s.books, s.tv).filter(function (x) { return Number(x.rating) > 0; });
    var avg = rated.length ? rated.reduce(function (a, x) { return a + Number(x.rating); }, 0) / rated.length : 0;
    return { minutes: mins, booksDone: booksDone, pages: pages, tvEps: eps, avg: avg, rated: rated.length };
  }

  /* ---------- نظرة عامة ---------- */

  function viewOverview(s) {
    var st = stats(s);
    var all = collect(s).filter(function (x) { return x.date; }).sort(function (a, b) { return a.date < b.date ? 1 : -1; });
    var recent = all.slice(0, 5);
    var top = collect(s).filter(function (x) { return Number(x.rating) >= 5; }).slice(0, 4);
    var openNow = collect(s).filter(function (x) { return !has(x.item.end); }).slice(0, 5);

    var html = '';
    html += '<section class="hero">';
    html += '<p class="hero-eyebrow">دفتر المتابعة</p>' + '<span class="hero-orn" aria-hidden="true"></span>';
    html += '<h1 class="hero-title">دفتر يوسف</h1>';
    html += '<p class="hero-lede">كل حلقة سمعتها، كل كتاب قريته، وكل عمل تابعته — محفوظ في مكان واحد، بترتيب يفهمه عقلك من أول نظرة.</p>';
    html += '<div class="stats">';
    html += statTile(num(s.episodes.length), 'حلقة بودكاست');
    html += statTile(humanMinutes(st.minutes), 'وقت سماع');
    html += statTile(num(st.booksDone), 'كتاب خلصته');
    html += statTile(num(st.tvEps), 'حلقة تابعتها');
    html += '</div>';
    html += '</section>';

    html += '<div class="section-head"><h2 class="section-title">آخر النشاط</h2><span class="section-note">أحدث ' + num(recent.length) + ' عناصر</span></div>';
    html += recent.length ? '<div class="list">' + recent.map(function (x) {
      return '<article class="card"><button class="card-head" data-open="' + esc(x.kind + ':' + x.id) + '">' +
        '<span class="card-main"><span class="card-title">' + esc(x.title) + '</span>' +
        '<span class="card-sub">' + esc([KIND_LABEL[x.kind], x.sub, date(x.date)].filter(Boolean).join(' · ')) + '</span></span>' +
        '<span class="card-side">' + (Number(x.rating) ? stars(x.rating) : '') + '</span></button></article>';
    }).join('') + '</div>' : emptyBox('لسه الدفتر فاضي', 'ابدأ بأول حلقة أو أول كتاب.');

    if (top.length) {
      html += '<div class="section-head"><h2 class="section-title">أعلى تقييم</h2><span class="section-note">خمس نجوم</span></div>';
      html += '<div class="tile-grid">' + top.map(function (x) {
        return '<article class="tile" data-open="' + esc(x.kind + ':' + x.id) + '" tabindex="0" role="button">' +
          '<h3 class="tile-title">' + esc(x.title) + '</h3>' +
          '<p class="tile-sub">' + esc(KIND_LABEL[x.kind]) + (x.sub ? ' · ' + esc(x.sub) : '') + '</p>' +
          '<div class="tile-foot">' + stars(x.rating) + '<span class="badge badge-gold">' + esc(shortDate(x.date)) + '</span></div></article>';
      }).join('') + '</div>';
    }

    if (openNow.length) {
      html += '<div class="section-head"><h2 class="section-title">لسه مكمل</h2><span class="section-note">من غير تاريخ خلاص</span></div>';
      html += '<div class="list">' + openNow.map(function (x) {
        return '<article class="card"><button class="card-head" data-open="' + esc(x.kind + ':' + x.id) + '">' +
          '<span class="card-main"><span class="card-title">' + esc(x.title) + '</span>' +
          '<span class="card-sub">' + esc([KIND_LABEL[x.kind], x.sub].filter(Boolean).join(' · ')) + '</span></span>' +
          '<span class="card-side"><span class="badge badge-open">مكمل</span></span></button></article>';
      }).join('') + '</div>';
    }

    return html;
  }

  function statTile(value, label) {
    return '<div class="stat"><span class="stat-num">' + value + '</span><span class="stat-label">' + esc(label) + '</span></div>';
  }

  function emptyBox(title, note) {
    return '<div class="empty"><strong>' + esc(title) + '</strong>' + esc(note || '') + '</div>';
  }

  /* ---------- البودكاست ---------- */

  function podcastGroups(s) {
    var map = {};
    function ensure(name) {
      if (!map[name]) map[name] = { name: name, episodes: [], explicit: false, id: null };
      return map[name];
    }
    s.podcasts.forEach(function (p) { var g = ensure(p.name); g.explicit = true; g.id = p.id; });
    s.episodes.forEach(function (e) { ensure(e.podcast || 'بدون اسم').episodes.push(e); });
    var groups = Object.keys(map).map(function (k) {
      var g = map[k];
      g.episodes.sort(function (a, b) { return (a.end || a.start || '') < (b.end || b.start || '') ? 1 : -1; });
      g.last = g.episodes.length ? (g.episodes[0].end || g.episodes[0].start || '') : '';
      var rated = g.episodes.filter(function (e) { return Number(e.rating) > 0; });
      g.avg = rated.length ? rated.reduce(function (a, e) { return a + Number(e.rating); }, 0) / rated.length : 0;
      g.mins = g.episodes.reduce(function (a, e) { return a + minutes(e.duration); }, 0);
      g.open = g.episodes.filter(function (e) { return !has(e.end); }).length;
      return g;
    });
    groups.sort(function (a, b) { return (a.last || '') < (b.last || '') ? 1 : -1; });
    return groups;
  }

  function viewPodcasts(s) {
    var groups = podcastGroups(s);
    var q = ui.q;
    var chip = ui.chip.podcasts;
    var totalOpen = s.episodes.filter(function (e) { return !has(e.end); }).length;

    var filtered = groups.map(function (g) {
      var eps = g.episodes.filter(function (e) {
        if (chip === 'open' && has(e.end)) return false;
        if (chip === 'five' && Number(e.rating) < 5) return false;
        if (q && !matches(q, [g.name, e.episode, e.duration, e.number])) return false;
        return true;
      });
      return { g: g, eps: eps };
    }).filter(function (x) {
      if (q) return x.eps.length > 0 || matches(q, [x.g.name]);
      if (chip === 'open') return x.eps.length > 0;
      if (chip === 'five') return x.eps.length > 0;
      return true;
    });

    var html = '<div class="section-head"><h2 class="section-title">البودكاست</h2><span class="section-note">' +
      num(groups.length) + ' بودكاست · ' + num(s.episodes.length) + ' حلقة</span></div>';

    html += '<div class="chips">' + chipBtn('podcasts', 'all', 'الكل', s.episodes.length) +
      chipBtn('podcasts', 'open', 'لسه مسمعتوش', totalOpen) +
      chipBtn('podcasts', 'five', 'خمس نجوم', s.episodes.filter(function (e) { return Number(e.rating) >= 5; }).length) + '</div>';

    if (!filtered.length) return html + emptyBox('مفيش نتايج', q ? 'جرّب كلمة تانية.' : 'لسه مفيش حلقات هنا.');

    html += '<div class="list">';
    filtered.forEach(function (row) {
      var g = row.g;
      var key = 'pod:' + g.name;
      var isOpen = !!ui.open[key];
      var count = row.eps.length;
      var subBits = [];
      if (count) subBits.push(num(count) + ' حلقة');
      else subBits.push('من غير حلقات');
      if (g.last) subBits.push('آخرها ' + date(g.last));
      if (g.mins) subBits.push(humanMinutes(g.mins));
      if (g.open) subBits.push(num(g.open) + ' لسه');

      html += '<article class="card' + (isOpen ? ' is-open' : '') + '">';
      html += '<button class="card-head" data-toggle="' + esc(key) + '" aria-expanded="' + isOpen + '">' +
        '<span class="card-main"><span class="card-title">' + esc(g.name) + '</span>' +
        '<span class="card-sub">' + esc(subBits.join(' · ')) + '</span></span>' +
        '<span class="card-side">' + (g.avg ? stars(Math.round(g.avg)) : '') +
        '<svg class="chev" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m6 9 6 6 6-6"/></svg></span></button>';

      if (isOpen) {
        html += '<div class="card-body">';
        if (count) {
          html += '<ul class="eps">' + row.eps.map(function (e) {
            var d = daysBetween(e.start, e.end);
            var meta = [];
            if (e.end) meta.push(date(e.end));
            else if (e.start) meta.push('بدأ ' + date(e.start));
            if (e.duration) meta.push(e.duration);
            if (d && d > 1) meta.push(humanDays(d));
            if (has(e.days)) meta.push(num(e.days) + ' يوم');
            if (has(e.number)) meta.push('#' + e.number);
            return '<li class="ep"><span class="ep-mark"></span><span class="ep-main">' +
              '<p class="ep-title">' + esc(e.episode || 'بدون عنوان') + '</p>' +
              '<p class="ep-meta">' + esc(meta.join(' · ')) + '</p>' +
              (has(e.note) ? noteLine('episode', e) : '') +
              '</span><span class="ep-side">' + (Number(e.rating) ? stars(e.rating) : '<span class="badge">بدون تقييم</span>') +
              (!has(e.end) ? '<span class="badge badge-open">مكمل</span>' : '') +
              '<span class="ep-acts">' +
              '<button class="note-btn' + (has(e.note) ? ' has-note' : '') + '" data-note="episode:' + esc(e.id) + '" aria-label="' + (has(e.note) ? 'افتح الملاحظة' : 'اكتب ملاحظة') + '">' +
              noteGlyph() + '</button>' +
              '<button class="dots" data-more="episode:' + esc(e.id) + '" aria-label="أوامر الحلقة" aria-haspopup="dialog">' +
              '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg></button>' +
              '</span></span></li>';
          }).join('') + '</ul>';
        } else {
          html += '<p class="section-note">لسه مفيش حلقات للبودكاست ده.</p>';
        }
        html += '<div class="row-actions">' +
          '<button class="btn btn-gold" data-add-episode="' + esc(g.name) + '">+ حلقة</button>' +
          '<button class="btn" data-edit-podcast="' + esc(g.name) + '">تعديل الاسم</button>' +
          (g.explicit ? '<button class="btn btn-danger" data-del-podcast="' + esc(g.id) + '">حذف البودكاست</button>' : '') +
          '</div>';
        html += '</div>';
      }
      html += '</article>';
    });
    html += '</div>';
    return html;
  }

  function chipBtn(scope, value, label, count) {
    var on = ui.chip[scope] === value;
    return '<button class="chip" data-chip="' + scope + ':' + value + '" aria-pressed="' + on + '">' + esc(label) +
      (count != null ? '<span class="chip-n">' + num(count) + '</span>' : '') + '</button>';
  }

  /* ---------- الكتب ---------- */

  var SPINES = ['#2f5d57', '#6b4a3a', '#7a3f45', '#3f4a5f', '#6d5a2f', '#474747', '#5a4a6b', '#3c5a4a'];

  function spineColor(seed) {
    var s = String(seed || '');
    var h = 0;
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 9973;
    return SPINES[h % SPINES.length];
  }

  function bookPasses(b, chip, q) {
    if (chip === 'open' && has(b.end)) return false;
    if (chip === 'done' && !has(b.end)) return false;
    if (chip === 'five' && Number(b.rating) < 5) return false;
    if (q && !matches(q, [b.book, b.author, b.kind, b.nationality, b.year, b.pages])) return false;
    return true;
  }

  function viewBooks(s) {
    var sec = ui.bookSection;
    var all = s.books.filter(function (b) { return b.section === sec; });
    var list = all.filter(function (b) { return bookPasses(b, ui.chip.books, ui.q); }).sort(byDateDesc);
    var done = all.filter(function (b) { return has(b.end); }).length;
    var open = all.length - done;
    var pages = all.reduce(function (a, b) { var p = parseInt(toEn(b.pages || '0').replace(/[^0-9]/g, ''), 10); return a + (p || 0); }, 0);

    var html = '<div class="section-head"><h2 class="section-title">الكتب</h2>' +
      '<span class="section-note">' + num(all.length) + ' ' + (sec === 'روايات' ? 'رواية' : 'كتاب') + ' · ' + num(pages) + ' صفحة</span></div>';

    html += '<div class="viewswitch">' +
      '<button data-bookview="list" aria-pressed="' + (ui.bookView === 'list') + '">القائمة</button>' +
      '<button data-bookview="shelf" aria-pressed="' + (ui.bookView === 'shelf') + '">الرف</button>' +
      '<button data-bookview="authors" aria-pressed="' + (ui.bookView === 'authors') + '">المؤلفون</button></div>';

    if (ui.bookView === 'authors') return html + authorsBlock(s);

    html += '<div class="subtabs">' + BOOK_SECTIONS.map(function (x) {
      return '<button class="subtab" data-booksec="' + esc(x) + '" aria-selected="' + (x === sec) + '">' + esc(x) +
        ' <span class="tab-count">' + num(s.books.filter(function (b) { return b.section === x; }).length) + '</span></button>';
    }).join('') + '</div>';

    if (ui.bookView === 'shelf') {
      html += '<div class="shelf-block">' + (all.length ? '<div class="shelf">' + all.map(function (b) {
        var pgs = parseInt(toEn(b.pages || '0').replace(/[^0-9]/g, ''), 10) || 240;
        var h = 96 + Math.min(80, Math.round(pgs / 7));
        return '<button class="spine" data-spine="' + esc(b.id) + '" style="background:' + spineColor(b.book) + ';height:' + h + 'px" title="' + esc(b.book) + '">' +
          '<span class="spine-title">' + esc(b.book) + '</span></button>';
      }).join('') + '</div>' : emptyBox('الرف فاضي', 'أول ' + (sec === 'روايات' ? 'رواية' : 'كتاب') + ' يتحط هنا.')) + '</div>';
      var picked = all.filter(function (b) { return b.id === ui.sel; })[0];
      if (picked) html += '<div class="book-detail">' + bookDetailHtml(picked) + '</div>';
      else if (all.length) html += '<p class="section-note">دوس على أي كعب تشوف تفاصيله.</p>';
      return html;
    }

    html += '<div class="chips">' + chipBtn('books', 'all', 'الكل', all.length) +
      chipBtn('books', 'open', 'لسه بقرا', open) + chipBtn('books', 'done', 'خلصتها', done) +
      chipBtn('books', 'five', 'خمس نجوم', all.filter(function (b) { return Number(b.rating) >= 5; }).length) + '</div>';

    if (!list.length) return html + emptyBox('مفيش نتايج', ui.q ? 'جرّب كلمة تانية.' : 'لسه مفيش حاجة في القسم ده.');

    html += '<div class="tile-grid">';
    list.forEach(function (b) {
      var d = daysBetween(b.start, b.end);
      var tags = [];
      if (has(b.kind)) tags.push(b.kind);
      if (digits(b.pages)) tags.push(num(digits(b.pages)) + ' صفحة');
      if (has(b.year)) tags.push(b.year);
      if (has(b.part)) tags.push(b.part);
      html += '<article class="tile" data-detail="book:' + esc(b.id) + '" tabindex="0" role="button" style="--spine:' + spineColor(b.book) + '">' +
        '<h3 class="tile-title">' + esc(b.book || 'بدون عنوان') + '</h3>' +
        '<p class="tile-sub">' + esc(b.author || 'بدون مؤلف') + (has(b.nationality) ? ' · ' + esc(b.nationality) : '') + '</p>' +
        (tags.length ? '<div class="tile-tags" style="margin-top:9px">' + tags.map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</div>' : '') +
        (has(b.note) ? noteLine('book', b) : '') +
        '<div class="tile-foot">' + (Number(b.rating) ? stars(b.rating) : '<span class="badge">بدون تقييم</span>') +
        '<span style="display:flex;align-items:center;gap:8px">' +
        (has(b.end) ? '<span class="badge">' + esc(date(b.end)) + '</span>' : '<span class="badge badge-open">' + (d ? 'مكمل' : 'لسه') + '</span>') +
        '<button class="note-btn' + (has(b.note) ? ' has-note' : '') + '" data-note="book:' + esc(b.id) + '" aria-label="' + (has(b.note) ? 'افتح الملاحظة' : 'اكتب ملاحظة') + '">' +
        noteGlyph() + '</button>' +
        '<button class="dots" data-more="book:' + esc(b.id) + '" aria-label="أوامر الكتاب" aria-haspopup="dialog">' +
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg></button></span>' +
        '</div></article>';
    });
    html += '</div>';
    return html;
  }

  /* ---------- التلفزيون ---------- */

  function viewTv(s) {
    var sec = ui.tvSection;
    var all = s.tv.filter(function (t) { return t.section === sec; });
    var list = all.filter(function (t) {
      if (ui.chip.tv === 'open' && has(t.end)) return false;
      if (ui.chip.tv === 'five' && Number(t.rating) < 5) return false;
      if (ui.q && !matches(ui.q, [t.title, t.genre, t.country, t.character, t.part, t.year])) return false;
      return true;
    }).sort(byDateDesc);
    var open = all.filter(function (t) { return !has(t.end); }).length;

    var html = '<div class="section-head"><h2 class="section-title">التلفزيون</h2><span class="section-note">' +
      num(s.tv.length) + ' عمل · ' + num(all.length) + ' في القسم ده</span></div>';

    html += '<div class="subtabs">' + TV_SECTIONS.map(function (x) {
      return '<button class="subtab" data-tvsec="' + esc(x) + '" aria-selected="' + (x === sec) + '">' + esc(x) +
        ' <span class="tab-count">' + num(s.tv.filter(function (t) { return t.section === x; }).length) + '</span></button>';
    }).join('') + '</div>';

    html += '<div class="chips">' + chipBtn('tv', 'all', 'الكل', all.length) +
      chipBtn('tv', 'open', 'لسه بتفرج', open) +
      chipBtn('tv', 'five', 'خمس نجوم', all.filter(function (t) { return Number(t.rating) >= 5; }).length) + '</div>';

    if (!list.length) return html + emptyBox('مفيش نتايج', ui.q ? 'جرّب كلمة تانية.' : 'لسه مفيش حاجة في القسم ده.');

    html += '<div class="tile-grid">';
    list.forEach(function (t) {
      var tags = [];
      if (has(t.part)) tags.push(t.part);
      if (digits(t.count)) tags.push(num(digits(t.count)) + ' حلقة');
      if (has(t.year)) tags.push(t.year);
      if (has(t.country)) tags.push(t.country);
      html += '<article class="tile" data-detail="tv:' + esc(t.id) + '" tabindex="0" role="button" style="--spine:' + spineColor(t.title) + '">' +
        '<h3 class="tile-title">' + esc(t.title || 'بدون عنوان') + '</h3>' +
        '<p class="tile-sub">' + esc(t.genre || '') + '</p>' +
        (tags.length ? '<div class="tile-tags" style="margin-top:9px">' + tags.map(function (x) { return '<span class="tag">' + esc(x) + '</span>'; }).join('') + '</div>' : '') +
        (has(t.note) ? noteLine('tv', t) : '') +
        '<div class="tile-foot">' + (Number(t.rating) ? stars(t.rating) : '<span class="badge">بدون تقييم</span>') +
        (has(t.end) ? '<span class="badge">' + esc(date(t.end)) + '</span>' : '<span class="badge badge-open">مكمل</span>') +
        '<button class="note-btn' + (has(t.note) ? ' has-note' : '') + '" data-note="tv:' + esc(t.id) + '" aria-label="' + (has(t.note) ? 'افتح الملاحظة' : 'اكتب ملاحظة') + '">' +
        noteGlyph() + '</button>' +
        '<button class="dots" data-more="tv:' + esc(t.id) + '" aria-label="أوامر العمل" aria-haspopup="dialog">' +
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg></button>' +
        '</div></article>';
    });
    html += '</div>';
    return html;
  }

  /* ---------- المؤلفون ---------- */

  function authorBooks(s, name) {
    return s.books.filter(function (b) { return norm(b.author) === norm(name); });
  }

  function authorsBlock(s) {
    var rows = s.authors.slice();
    s.books.forEach(function (b) {
      if (!has(b.author)) return;
      if (!rows.some(function (a) { return norm(a.name) === norm(b.author); })) {
        rows.push({ id: 'auto-' + norm(b.author), name: b.author, nationality: b.nationality || '', auto: true });
      }
    });
    rows = rows.filter(function (a) { return !ui.q || matches(ui.q, [a.name, a.nationality]); });
    rows.sort(function (a, b) { return a.name.localeCompare(b.name, 'ar'); });

    var html = '<p class="section-note" style="margin:0 0 12px">' + num(rows.length) + ' مؤلف · دوس على أي اسم تشوف كتبه</p>';
    if (!rows.length) return html + emptyBox('مفيش مؤلفين', 'ضيف مؤلف أو اكتب اسمه في كتاب.');

    html += '<div class="list">';
    rows.forEach(function (a) {
      var books = authorBooks(s, a.name);
      var key = 'auth:' + a.id;
      var isOpen = !!ui.open[key];
      var done = books.filter(function (b) { return has(b.end); }).length;
      html += '<article class="card' + (isOpen ? ' is-open' : '') + '">';
      html += '<button class="card-head" data-toggle="' + esc(key) + '" aria-expanded="' + isOpen + '">' +
        '<span class="card-main"><span class="card-title">' + esc(a.name) + '</span>' +
        '<span class="card-sub">' + esc([a.nationality, num(books.length) + ' كتاب', done ? num(done) + ' خلصتهم' : ''].filter(Boolean).join(' · ')) + '</span></span>' +
        '<span class="card-side"><svg class="chev" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m6 9 6 6 6-6"/></svg></span></button>';
      if (isOpen) {
        html += '<div class="card-body">';
        if (books.length) {
          html += '<ul class="eps">' + books.map(function (b) {
            return '<li class="ep"><span class="ep-mark"></span><span class="ep-main">' +
              '<p class="ep-title">' + esc(b.book) + '</p>' +
              '<p class="ep-meta">' + esc([b.section, b.year, digits(b.pages) ? num(digits(b.pages)) + ' صفحة' : '', has(b.end) ? date(b.end) : ''].filter(Boolean).join(' · ')) + '</p></span>' +
              '<span class="ep-side">' + (Number(b.rating) ? stars(b.rating) : '') + '</span></li>';
          }).join('') + '</ul>';
        } else {
          html += '<p class="section-note">لسه مفيش كتب مسجلة للمؤلف ده.</p>';
        }
        html += '<div class="row-actions">' +
          '<button class="dots" data-more="author:' + esc(a.id) + '" aria-label="أوامر المؤلف" aria-haspopup="dialog">' +
          '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg></button>' +
          '</div></div>';
      }
      html += '</article>';
    });
    html += '</div>';
    return html;
  }

  /* ---------- المكتبة ---------- */

  function viewLibrary(s) {
    var html = '<div class="section-head"><h2 class="section-title">المكتبة</h2><span class="section-note">الكتب واقفة على الرف</span></div>';
    var any = false;
    BOOK_SECTIONS.forEach(function (sec) {
      var books = s.books.filter(function (b) { return b.section === sec; });
      if (!books.length) return;
      any = true;
      html += '<div class="shelf-block"><div class="section-head"><h3 class="section-title" style="font-size:18px">' + esc(sec) +
        '</h3><span class="section-note">' + num(books.length) + '</span></div><div class="shelf">';
      books.forEach(function (b) {
        var pages = parseInt(toEn(b.pages || '0').replace(/[^0-9]/g, ''), 10) || 240;
        var h = 96 + Math.min(80, Math.round(pages / 7));
        html += '<button class="spine" data-spine="' + esc(b.id) + '" style="background:' + spineColor(b.book) + ';height:' + h + 'px" title="' + esc(b.book) + '">' +
          '<span class="spine-title">' + esc(b.book) + '</span></button>';
      });
      html += '</div></div>';
    });
    if (!any) return html + emptyBox('الرف فاضي', 'أول كتاب يتحط هنا.');

    var sel = ui.sel && s.books.filter(function (b) { return b.id === ui.sel; })[0];
    if (sel) html += '<div class="book-detail">' + bookDetailHtml(sel) + '</div>';
    else html += '<p class="section-note" style="margin-top:6px">دوس على أي كعب كتاب تشوف تفاصيله.</p>';
    return html;
  }

  function bookDetailHtml(b) {
    var d = daysBetween(b.start, b.end);
    var rows = [];
    if (has(b.author)) rows.push(['المؤلف', esc(b.author)]);
    if (has(b.nationality)) rows.push(['الجنسية', esc(b.nationality)]);
    if (has(b.kind)) rows.push(['النوع', esc(b.kind)]);
    if (has(b.year)) rows.push(['سنة الإصدار', esc(b.year)]);
    if (digits(b.pages)) rows.push(['الصفحات', num(digits(b.pages))]);
    if (has(b.part)) rows.push(['الجزء', esc(b.part)]);
    if (has(b.parts)) rows.push(['الأجزاء', esc(b.parts)]);
    if (has(b.start)) rows.push(['بدأت', date(b.start)]);
    if (has(b.end)) rows.push(['خلصت', date(b.end)]);
    if (d) rows.push(['المدة', humanDays(d)]);
    return '<div class="card-main"><h3 class="card-title" style="font-size:20px">' + esc(b.book) + '</h3>' +
      '<div style="margin-top:6px">' + (Number(b.rating) ? stars(b.rating, 'تقييمك') : '<span class="badge">بدون تقييم</span>') + '</div></div>' +
      '<dl class="facts" style="margin-top:14px">' + rows.map(function (r) {
        return '<div><dt>' + r[0] + '</dt><dd>' + r[1] + '</dd></div>';
      }).join('') + '</dl>' +
      (has(b.note) ? '<p class="sheet-note" style="margin-top:14px">' + esc(b.note) + '</p>' : '') +
      '<div class="row-actions"><button class="btn btn-gold" data-detail="book:' + esc(b.id) + '">التفاصيل والتعديل</button></div>';
  }

  /* ---------- الرسم ---------- */

  var viewEl = document.getElementById('view');
  var tabsEl = document.getElementById('tabs');

  function renderTabs() {
    tabsEl.innerHTML = TABS.map(function (t) {
      var c = t.count ? t.count(state) : null;
      return '<button class="tab" role="tab" data-tab="' + t.id + '" aria-selected="' + (ui.tab === t.id) + '">' +
        esc(t.label) + (c != null ? '<span class="tab-count">' + num(c) + '</span>' : '') + '</button>';
    }).join('');
  }

  /* الرسم بيعيد بناء القائمة كلها، وده بيلخبط مكان الوقوف. بنقيس مكان
     العنصر اللي بنشتغل عليه قبل الرسم وبعدين نرجّع الصفحة لنفس المكان. */
  function withAnchor(selector, fn) {
    var a = selector ? document.querySelector(selector) : null;
    var top = a ? a.getBoundingClientRect().top : null;
    var y = window.scrollY;
    fn();
    if (top === null) { if (Math.abs(window.scrollY - y) > 0.5) window.scrollTo(0, y); return; }
    function fix() {
      var b = document.querySelector(selector);
      if (!b) return;
      var d = b.getBoundingClientRect().top - top;
      if (Math.abs(d) > 0.5) window.scrollTo(0, window.scrollY + d);
    }
    fix();
    /* سطر الملاحظة وإغلاق الورقة بيتأخروا عن الرسم، فبنعيد الضبط كذا مرة
       لحد ما الصفحة تسكن — بدون أي حركة ناعمة، عشان مفيش انزلاق. */
    if (window.requestAnimationFrame) {
      requestAnimationFrame(function () { fix(); requestAnimationFrame(fix); });
    }
    setTimeout(fix, 120);
    setTimeout(fix, 300);
    setTimeout(fix, 650);
  }

  function render() {
    renderTabs();
    var html;
    if (ui.tab === 'overview') html = viewOverview(state);
    else if (ui.tab === 'podcasts') html = viewPodcasts(state);
    else if (ui.tab === 'books') html = viewBooks(state);
    else html = viewTv(state);

    if (ui.tab === 'podcasts') {
      /* الزرار بيقول اللي هيضيفه فعلًا: بودكاست في القائمة، وحلقة جوه بودكاست. */
      var openPod = null;
      Object.keys(ui.open).forEach(function (k) {
        if (ui.open[k] && k.indexOf('pod:') === 0) openPod = k.slice(4);
      });
      html += openPod
        ? '<button class="add-fab" data-add-episode="' + esc(openPod) + '">' +
          '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>حلقة</button>'
        : '<button class="add-fab" data-add="podcast">' +
          '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>بودكاست</button>';
    } else if (ui.tab === 'books') {
      var addKind = ui.bookView === 'authors' ? 'author' : 'book';
      html += '<button class="add-fab" data-add="' + addKind + '"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>' +
        (addKind === 'author' ? 'مؤلف' : 'كتاب') + '</button>';
    } else if (ui.tab === 'tv') {
      html += '<button class="add-fab" data-add="tv"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>عمل</button>';
    }

    viewEl.innerHTML = html;
    var fc = document.getElementById('foot-count');
    if (fc) fc.textContent = num(state.episodes.length + state.books.length + state.tv.length) + ' عنصر محفوظ';
    /* لو الورقة مفتوحة، الكلام اللي اتكتب فيها مايضيعش مع أي إعادة رسم. */
    reapplyDraft();
  }

  function go(tab) {
    ui.tab = tab;
    ui.q = '';
    var q = document.getElementById('q');
    if (q) q.value = '';
    var sc = document.getElementById('search-clear');
    if (sc) sc.hidden = true;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ---------- التفاصيل ---------- */

  function openDetail(kind, id) {
    var item, title, rows = [];
    if (kind === 'book') {
      item = state.books.filter(function (b) { return b.id === id; })[0];
      if (!item) return;
      title = item.book;
      var d = daysBetween(item.start, item.end);
      if (has(item.author)) rows.push(['المؤلف', esc(item.author)]);
      if (has(item.section)) rows.push(['القسم', esc(item.section)]);
      if (has(item.nationality)) rows.push(['الجنسية', esc(item.nationality)]);
      if (has(item.kind)) rows.push(['النوع', esc(item.kind)]);
      if (has(item.year)) rows.push(['سنة الإصدار', esc(item.year)]);
      if (has(item.pages)) rows.push(['الصفحات', num(item.pages)]);
      if (has(item.part)) rows.push(['الجزء', esc(item.part)]);
      if (has(item.parts)) rows.push(['الأجزاء', esc(item.parts)]);
      if (has(item.start)) rows.push(['بدأت', date(item.start)]);
      if (has(item.end)) rows.push(['خلصت', date(item.end)]);
      if (d) rows.push(['المدة', humanDays(d)]);
    } else if (kind === 'tv') {
      item = state.tv.filter(function (t) { return t.id === id; })[0];
      if (!item) return;
      title = item.title;
      if (has(item.section)) rows.push(['القسم', esc(item.section)]);
      if (has(item.genre)) rows.push(['النوع', esc(item.genre)]);
      if (has(item.year)) rows.push(['السنة', esc(item.year)]);
      if (has(item.part)) rows.push(['الجزء', esc(item.part)]);
      if (has(item.count)) rows.push(['عدد الحلقات', num(item.count)]);
      if (has(item.country)) rows.push(['البلد', esc(item.country)]);
      if (has(item.character)) rows.push(['الشخصية', esc(item.character).replace(/\n/g, '<br>')]);
      if (has(item.start)) rows.push(['بدأت', date(item.start)]);
      if (has(item.end)) rows.push(['خلصت', date(item.end)]);
    } else {
      item = state.episodes.filter(function (e) { return e.id === id; })[0];
      if (!item) return;
      title = item.episode;
      if (has(item.podcast)) rows.push(['البودكاست', esc(item.podcast)]);
      if (has(item.number)) rows.push(['رقم الحلقة', esc(item.number)]);
      if (has(item.duration)) rows.push(['المدة', esc(item.duration)]);
      if (has(item.start)) rows.push(['سمعتها في', date(item.start)]);
      if (has(item.end)) rows.push(['خلصتها', date(item.end)]);
      var dd = daysBetween(item.start, item.end);
      if (dd) rows.push(['المدة', humanDays(dd)]);
    }

    var body = '<div>' + (Number(item.rating) ? stars(item.rating, 'تقييمك') : '<span class="badge">بدون تقييم</span>') + '</div>' +
      (has(item.note) ? '<p class="sheet-note">' + esc(item.note) + '</p>' : '') +
      '<dl class="facts">' + rows.map(function (r) { return '<div><dt>' + r[0] + '</dt><dd>' + r[1] + '</dd></div>'; }).join('') + '</dl>' +
      '<div class="sheet-actions"><button class="btn btn-gold" data-edit="' + kind + ':' + esc(id) + '">تعديل</button>' +
      '<button class="btn btn-danger" data-del="' + kind + ':' + esc(id) + '">حذف</button></div>';
    openSheet(title || 'تفاصيل', body);
  }

  /* ---------- الورقة (نموذج) ---------- */

  var sheet = document.getElementById('sheet');
  var backdrop = document.getElementById('sheet-backdrop');
  var sheetTitle = document.getElementById('sheet-title');
  var sheetBody = document.getElementById('sheet-body');

  /* الورقة بتقعد على الـvisual viewport: لما الكيبورد يطلع أو الصفحة تتزوم،
     بتترفع فوقه بدل ما تتغطى، ومبتتحركش أفقيًا. */
  var sheetCommitted = false;
  var formDraft = null;
  var vv = window.visualViewport || null;

  function sheetValues() {
    var out = {};
    sheetBody.querySelectorAll('input[name], select[name], textarea[name]').forEach(function (el) {
      out[el.name] = el.value;
    });
    var only = document.getElementById('f-note-only');
    if (only) out['__noteOnly'] = only.value;
    var ri = sheetBody.querySelector('[data-rating]');
    if (ri) out['__rating'] = ri.getAttribute('data-rating');
    return out;
  }

  function snapshotDraft() {
    if (sheet.hidden) return;
    formDraft = { initial: sheetValues(), current: sheetValues() };
  }

  function trackDraft() {
    if (sheet.hidden || !formDraft) return;
    formDraft.current = sheetValues();
  }

  function sheetDirty() {
    if (!formDraft || sheetCommitted) return false;
    var a = formDraft.initial, b = formDraft.current || {};
    return Object.keys(b).some(function (k) { return String(b[k] == null ? '' : b[k]) !== String(a[k] == null ? '' : a[k]); });
  }

  /* أي إعادة رسم والورقة مفتوحة: الكلام اللي اتكتب بيرجع زي ما هو. */
  function reapplyDraft() {
    if (!formDraft || sheet.hidden) return;
    var v = formDraft.current || {};
    sheetBody.querySelectorAll('input[name], select[name], textarea[name]').forEach(function (el) {
      if (v[el.name] != null && el.value !== v[el.name]) el.value = v[el.name];
    });
    var only = document.getElementById('f-note-only');
    if (only && v['__noteOnly'] != null && only.value !== v['__noteOnly']) only.value = v['__noteOnly'];
  }

  function fitSheet() {
    if (sheet.hidden) return;
    var vvh = (vv && vv.height) ? vv.height : window.innerHeight;
    var vtop = (vv && vv.offsetTop) ? vv.offsetTop : 0;
    var kb = Math.max(0, Math.round(window.innerHeight - vvh - vtop));
    sheet.style.setProperty('--kb', kb + 'px');
    sheet.style.maxHeight = Math.round(vvh * 0.92) + 'px';
    var act = document.activeElement;
    if (act && sheetBody.contains(act) && act.getBoundingClientRect) {
      var r = act.getBoundingClientRect();
      var sr = sheet.getBoundingClientRect();
      if (r.bottom > sr.bottom - 12) sheet.scrollTop += (r.bottom - sr.bottom + 28);
      else if (r.top < sr.top + 12) sheet.scrollTop -= (sr.top + 12 - r.top);
    }
  }

  function onViewportChange() { fitSheet(); }

  if (vv) {
    vv.addEventListener('resize', onViewportChange);
    vv.addEventListener('scroll', onViewportChange);
  }
  window.addEventListener('resize', onViewportChange);
  window.addEventListener('orientationchange', function () { setTimeout(onViewportChange, 140); });

  function openSheet(title, html) {
    sheetTitle.textContent = title;
    sheetBody.innerHTML = html;
    sheet.hidden = false;
    backdrop.hidden = false;
    document.body.style.overflow = 'hidden';
    sheetCommitted = false;
    sheet.scrollTop = 0;
    fitSheet();
    snapshotDraft();
  }

  function closeSheet(force) {
    if (!force && sheetDirty()) {
      if (!confirm('في كلام مكتوب لسه مااتحفظش. تقفل من غير حفظ؟')) return;
    }
    sheet.hidden = true;
    backdrop.hidden = true;
    document.body.style.overflow = '';
    sheet.style.removeProperty('--kb');
    sheet.style.maxHeight = '';
    formDraft = null;
    sheetCommitted = false;
  }

  sheetBody.addEventListener('input', trackDraft);
  sheetBody.addEventListener('change', trackDraft);

  function fieldHtml(label, name, value, type, placeholder) {
    return '<div class="field"><label for="f-' + name + '">' + esc(label) + '</label>' +
      '<input id="f-' + name + '" name="' + name + '" type="' + (type || 'text') + '" value="' + esc(value == null ? '' : value) + '" placeholder="' + esc(placeholder || '') + '" />' +
      '</div>';
  }

  function ratingHtml(value) {
    var v = Number(value) || 0;
    var out = '<div class="field"><label>التقييم</label><div class="rating-input" data-rating="' + v + '">';
    for (var i = 1; i <= 5; i++) out += '<button type="button" data-rate="' + i + '" aria-pressed="' + (i <= v) + '" aria-label="' + num(i) + ' نجوم">★</button>';
    out += '</div></div>';
    return out;
  }

  function readForm() {
    sheetCommitted = true;
    var out = {};
    sheetBody.querySelectorAll('input[name], select[name], textarea[name]').forEach(function (el) {
      out[el.name] = el.value.trim();
    });
    var ri = sheetBody.querySelector('[data-rating]');
    if (ri) out.rating = Number(ri.getAttribute('data-rating')) || 0;
    return out;
  }

  /* ---------- النماذج ---------- */

  function podcastNames() {
    var names = {};
    state.podcasts.forEach(function (p) { names[p.name] = 1; });
    state.episodes.forEach(function (e) { if (e.podcast) names[e.podcast] = 1; });
    return Object.keys(names).sort(function (a, b) { return a.localeCompare(b, 'ar'); });
  }

  function noteFieldHtml(value) {
    return '<div class="field"><label for="f-note">ملاحظات</label>' +
      '<textarea id="f-note" name="note" rows="3" placeholder="اللي استفدته أو اتعلمته… سطر أو اتنين">' +
      esc(value == null ? '' : value) + '</textarea></div>';
  }

  function openEpisodeForm(id, preset) {
    editingId = id || null;
    var e = id ? state.episodes.filter(function (x) { return x.id === id; })[0] : null;
    var names = podcastNames();
    var html = '<div class="field"><label for="f-podcast">البودكاست</label>' +
      '<input id="f-podcast" name="podcast" list="pods" value="' + esc(e ? e.podcast : (preset || '')) + '" placeholder="اسم البودكاست" />' +
      '<datalist id="pods">' + names.map(function (n) { return '<option value="' + esc(n) + '"></option>'; }).join('') + '</datalist></div>' +
      fieldHtml('الحلقة', 'episode', e ? e.episode : '', 'text', 'عنوان الحلقة') +
      '<div class="field-row">' + fieldHtml('رقم الحلقة', 'number', e ? e.number : '', 'text', 'اختياري') +
      fieldHtml('المدة', 'duration', e ? e.duration : '', 'text', 'مثال 01:15 أو 45 min') + '</div>' +
      '<div class="field-row">' + fieldHtml('سمعتُها في', 'start', e ? e.start : '', 'date') +
      fieldHtml('خلصتُها', 'end', e ? e.end : '', 'date') + '</div>' +
      fieldHtml('أيام (لو مفيش تواريخ)', 'days', e ? e.days : '', 'text', 'اختياري') +
      noteFieldHtml(e ? e.note : '') +
      ratingHtml(e ? e.rating : 0) +
      '<div class="sheet-actions"><button class="btn btn-gold" data-save="episode">حفظ</button>' +
      '<button class="btn" data-cancel="1">إلغاء</button>' +
      (e ? '<button class="btn btn-danger" data-del-ep="' + esc(e.id) + '">حذف</button>' : '') + '</div>';
    openSheet(e ? 'تعديل حلقة' : 'حلقة جديدة', html);
  }

  function openPodcastForm(name) {
    var html = fieldHtml('اسم البودكاست', 'name', name || '', 'text', 'مثال: Finjan') +
      '<div class="sheet-actions"><button class="btn btn-gold" data-save="podcast">حفظ</button><button class="btn" data-cancel="1">إلغاء</button></div>';
    openSheet(name ? 'تعديل اسم البودكاست' : 'بودكاست جديد', html);
  }

  function openBookForm(id) {
    editingId = id || null;
    var b = id ? state.books.filter(function (x) { return x.id === id; })[0] : null;
    var secs = BOOK_SECTIONS.map(function (x) {
      return '<option value="' + esc(x) + '"' + ((b ? b.section : ui.bookSection) === x ? ' selected' : '') + '>' + esc(x) + '</option>';
    }).join('');
    var html = '<div class="field"><label for="f-section">القسم</label><select id="f-section" name="section">' + secs + '</select></div>' +
      fieldHtml('اسم الكتاب', 'book', b ? b.book : '', 'text', '') +
      '<div class="field-row">' + fieldHtml('المؤلف', 'author', b ? b.author : '', 'text', '') + fieldHtml('الجنسية', 'nationality', b ? b.nationality : '', 'text', '') + '</div>' +
      '<div class="field-row">' + fieldHtml('النوع', 'kind', b ? b.kind : '', 'text', 'رعب، تشويق…') + fieldHtml('سنة الإصدار', 'year', b ? b.year : '', 'text', '') + '</div>' +
      '<div class="field-row">' + fieldHtml('الصفحات', 'pages', b ? b.pages : '', 'text', '') + fieldHtml('الترتيب', 'order', b ? b.order : '', 'text', 'اختياري') + '</div>' +
      '<div class="field-row">' + fieldHtml('الجزء', 'part', b ? b.part : '', 'text', 'اختياري') + fieldHtml('الأجزاء', 'parts', b ? b.parts : '', 'text', 'منتهي / له أجزاء') + '</div>' +
      '<div class="field-row">' + fieldHtml('بدأت', 'start', b ? b.start : '', 'date') + fieldHtml('خلصت', 'end', b ? b.end : '', 'date') + '</div>' +
      noteFieldHtml(b ? b.note : '') +
      ratingHtml(b ? b.rating : 0) +
      '<div class="sheet-actions"><button class="btn btn-gold" data-save="book">حفظ</button><button class="btn" data-cancel="1">إلغاء</button></div>';
    openSheet(b ? 'تعديل كتاب' : 'كتاب جديد', html);
  }

  function openTvForm(id) {
    editingId = id || null;
    var t = id ? state.tv.filter(function (x) { return x.id === id; })[0] : null;
    var secs = TV_SECTIONS.map(function (x) {
      return '<option value="' + esc(x) + '"' + ((t ? t.section : ui.tvSection) === x ? ' selected' : '') + '>' + esc(x) + '</option>';
    }).join('');
    var html = '<div class="field"><label for="f-section">القسم</label><select id="f-section" name="section">' + secs + '</select></div>' +
      fieldHtml('الاسم', 'title', t ? t.title : '', 'text', '') +
      '<div class="field-row">' + fieldHtml('النوع', 'genre', t ? t.genre : '', 'text', 'Action, Drama…') + fieldHtml('السنة', 'year', t ? t.year : '', 'text', '') + '</div>' +
      '<div class="field-row">' + fieldHtml('الجزء', 'part', t ? t.part : '', 'text', 'S. 1') + fieldHtml('عدد الحلقات', 'count', t ? t.count : '', 'text', '') + '</div>' +
      '<div class="field-row">' + fieldHtml('البلد', 'country', t ? t.country : '', 'text', '') + fieldHtml('الشخصية', 'character', t ? t.character : '', 'text', 'اختياري') + '</div>' +
      '<div class="field-row">' + fieldHtml('بدأت', 'start', t ? t.start : '', 'date') + fieldHtml('خلصت', 'end', t ? t.end : '', 'date') + '</div>' +
      ratingHtml(t ? t.rating : 0) +
      '<div class="sheet-actions"><button class="btn btn-gold" data-save="tv">حفظ</button><button class="btn" data-cancel="1">إلغاء</button></div>';
    openSheet(t ? 'تعديل عمل' : 'عمل جديد', html);
  }

  function openAuthorForm(id) {
    editingId = id || null;
    var a = state.authors.filter(function (x) { return x.id === id; })[0];
    var html = fieldHtml('الاسم', 'name', a ? a.name : '', 'text', '') +
      fieldHtml('الجنسية', 'nationality', a ? a.nationality : '', 'text', 'اختياري') +
      '<div class="sheet-actions"><button class="btn btn-gold" data-save="author">حفظ</button><button class="btn" data-cancel="1">إلغاء</button></div>';
    openSheet(a ? 'تعديل مؤلف' : 'مؤلف جديد', html);
  }

  function noteTarget(kind, id) {
    var list = kind === 'book' ? state.books : kind === 'tv' ? state.tv : state.episodes;
    return list.filter(function (x) { return x.id === id; })[0];
  }

  /* سطر الملاحظة: ظاهر دايمًا تحت الميتا، سطرين بحد أقصى، وبيفتح ورقة
     الملاحظة لوحده — مش نموذج الحلقة. */
  function noteGlyph() {
    return '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H8l-4 4V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2Z"/></svg>';
  }

  function noteLine(kind, item) {
    var key = kind + ':' + item.id;
    return '<button type="button" class="note-line" data-note="' + esc(key) + '" aria-label="افتح الملاحظة">' +
      '<span class="note-text">' + esc(item.note) + '</span>' +
      '</button>';
  }

  function openNoteSheet(kind, id) {
    var item = noteTarget(kind, id);
    if (!item) return;
    var label = kind === 'book' ? (item.book || 'كتاب') : (item.episode || 'حلقة');
    var sub = kind === 'book' ? (item.author || '') : (item.podcast || '');
    var html = '<div class="note-sheet-head">' +
      '<p class="note-sheet-title">' + esc(label) + '</p>' +
      (sub ? '<p class="note-sheet-sub">' + esc(sub) + '</p>' : '') + '</div>' +
      '<div class="field"><label for="f-note-only">' + (kind === 'book' ? 'اللي استفدته من الكتاب' : kind === 'tv' ? 'اللي استفدته من العمل' : 'اللي استفدته من الحلقة') + '</label>' +
      '<textarea id="f-note-only" rows="5" placeholder="سطر أو اتنين…">' + esc(item.note || '') + '</textarea></div>' +
      '<div class="sheet-actions">' +
      '<button class="btn btn-gold" data-note-save="' + kind + ':' + esc(id) + '">حفظ الملاحظة</button>' +
      '<button class="btn" data-cancel="1">إلغاء</button>' +
      (has(item.note) ? '<button class="btn btn-danger" data-note-clear="' + kind + ':' + esc(id) + '">مسح</button>' : '') +
      '</div>';
    openSheet('ملاحظة', html);
    setTimeout(function () {
      var t = document.getElementById('f-note-only');
      if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); }
    }, 80);
  }

  /* ورقة أوامر الصف: زرار واحد «⋯» بيفتح كل حاجة في مكان واحد. */
  function openActionsSheet(kind, id) {
    var item = kind === 'book' ? state.books.filter(function (x) { return x.id === id; })[0]
      : kind === 'tv' ? state.tv.filter(function (x) { return x.id === id; })[0]
      : kind === 'author' ? state.authors.filter(function (x) { return x.id === id; })[0]
      : state.episodes.filter(function (x) { return x.id === id; })[0];
    if (!item) return;
    var title = kind === 'book' ? (item.book || 'كتاب') : kind === 'tv' ? (item.title || 'عمل')
      : kind === 'author' ? (item.name || 'مؤلف') : (item.episode || 'حلقة');
    var sub = kind === 'book' ? [item.author, item.section].filter(Boolean).join(' · ')
      : kind === 'tv' ? [item.genre, item.section].filter(Boolean).join(' · ')
      : kind === 'author' ? (item.nationality || '') : (item.podcast || '');
    var editLabel = kind === 'book' ? 'تعديل الكتاب' : kind === 'tv' ? 'تعديل العمل' : kind === 'author' ? 'تعديل المؤلف' : 'تعديل الحلقة';
    var delLabel = kind === 'book' ? 'حذف الكتاب' : kind === 'tv' ? 'حذف العمل' : kind === 'author' ? 'حذف المؤلف' : 'حذف الحلقة';
    var canDelete = !(kind === 'author' && item.auto);
    var html = '<div class="menu-head"><p class="menu-title">' + esc(title) + '</p>' +
      (sub ? '<p class="menu-sub">' + esc(sub) + '</p>' : '') + '</div>' +
      '<div class="menu">' +
      '<button class="menu-act" data-more-edit="' + kind + ':' + esc(id) + '">' +
      '<span class="menu-ic"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg></span>' +
      esc(editLabel) + '</button>' +
      (canDelete
        ? '<button class="menu-act menu-danger" data-more-del="' + kind + ':' + esc(id) + '">' +
          '<span class="menu-ic"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg></span>' +
          esc(delLabel) + '</button>'
        : '') +
      '</div>';
    openSheet('أوامر', html);
  }

  function openForm(kind, id) {
    if (kind === 'episode') return openEpisodeForm(id);
    if (kind === 'podcast') return openPodcastForm(null);
    if (kind === 'book') return openBookForm(id);
    if (kind === 'tv') return openTvForm(id);
    if (kind === 'author') return openAuthorForm(id);
  }

  /* ---------- الحفظ والحذف ---------- */

  var editingId = null;

  function commit(kind, values, id) {
    if (kind === 'episode') {
      var ep = { id: id || uid('ep'), podcast: values.podcast || 'بدون اسم', episode: values.episode || 'بدون عنوان',
        number: values.number || '', duration: values.duration || '', start: values.start || '', end: values.end || '',
        days: values.days || '', note: values.note || '', rating: Number(values.rating) || 0 };
      if (!values.episode && !values.podcast) { toast('اكتب اسم الحلقة أو البودكاست'); return; }
      if (id) { replaceIn('episodes', ep); } else { state.episodes.push(ep); }
      if (values.podcast && !state.podcasts.some(function (p) { return norm(p.name) === norm(values.podcast); })) {
        state.podcasts.push({ id: uid('pod'), name: values.podcast });
      }
    } else if (kind === 'book') {
      var bk = { id: id || uid('bk'), section: values.section || 'روايات', book: values.book || 'بدون عنوان',
        author: values.author || '', nationality: values.nationality || '', kind: values.kind || '', year: values.year || '',
        pages: values.pages || '', order: values.order || '', part: values.part || '', parts: values.parts || '',
        start: values.start || '', end: values.end || '', note: values.note || '', rating: Number(values.rating) || 0 };
      if (!values.book) { toast('اكتب اسم الكتاب'); return; }
      if (id) replaceIn('books', bk); else state.books.push(bk);
    } else if (kind === 'tv') {
      var prevTv = id ? state.tv.filter(function (x) { return x.id === id; })[0] : null;
      var tv = { id: id || uid('tv'), section: values.section || 'مسلسلات', title: values.title || 'بدون عنوان',
        genre: values.genre || '', year: values.year || '', part: values.part || '', count: values.count || '',
        country: values.country || '', character: values.character || '', start: values.start || '', end: values.end || '',
        note: prevTv && prevTv.note ? prevTv.note : '', rating: Number(values.rating) || 0 };
      if (!values.title) { toast('اكتب اسم العمل'); return; }
      if (id) replaceIn('tv', tv); else state.tv.push(tv);
    } else if (kind === 'author') {
      var au = { id: id || uid('au'), name: values.name || '', nationality: values.nationality || '' };
      if (!values.name) { toast('اكتب الاسم'); return; }
      if (id) replaceIn('authors', au); else state.authors.push(au);
    } else if (kind === 'podcast') {
      if (!values.name) { toast('اكتب الاسم'); return; }
      renamePodcast(editingId, values.name);
    }
    var keepSel = null;
    if (kind === 'episode') keepSel = '[data-ep-edit="' + (id || '') + '"]';
    withAnchor(keepSel, function () { save(); closeSheet(); render(); });
    savedToast('تم الحفظ');
  }

  function replaceIn(coll, item) {
    state[coll] = state[coll].map(function (x) { return x.id === item.id ? item : x; });
  }

  function removeFrom(coll, id) {
    state[coll] = state[coll].filter(function (x) { return x.id !== id; });
    save(); closeSheet(); render(); toast('اتحذف');
  }

  function renamePodcast(oldName, newName) {
    if (!oldName) {
      state.podcasts.push({ id: uid('pod'), name: newName });
    } else {
      state.podcasts.forEach(function (p) { if (norm(p.name) === norm(oldName)) p.name = newName; });
      state.episodes.forEach(function (e) { if (norm(e.podcast) === norm(oldName)) e.podcast = newName; });
      Object.keys(ui.open).forEach(function (k) {
        if (k === 'pod:' + oldName) { ui.open['pod:' + newName] = ui.open[k]; delete ui.open[k]; }
      });
    }
  }

  /* ---------- بيانات الدفتر ---------- */

  /* مسار الاسترجاع الداخلي: بيتفعّل بالرابط ?recover=1 ومش ظاهر في أي قائمة. */
  var RECOVER = /[?&]recover=1(&|$)/.test(location.search);

  function openDataMenu() {
    var html = '<p class="section-note" style="margin:0">التعديلات بتتحفظ على الجهاز ده تلقائيًا، وبتترفع على مخزنك لما النت يبقى موجود.</p>' +
      '<div class="sheet-actions" style="flex-wrap:wrap">' +
      '<button class="btn btn-gold" data-export="1">تنزيل نسخة</button>' +
      '<button class="btn" data-import="1">دمج نسخة من ملف</button>' +
      '</div>' +
      '<p class="section-note" style="margin:14px 0 6px">الدمج بيضيف العناصر اللي في الملف وبيحدّث اللي بنفس الرقم — مش بيمسح حاجة من اللي عندك.</p>' +
      /* مفيش زرار استبدال في الواجهة: القاعدة إن مفيش حاجة هو كتبها بتتستبدل
         بنسخة أقدم. مسار الاسترجاع باقي للاستخدام الداخلي بس (?recover=1). */
      (RECOVER ?
        '<div class="sheet-actions" style="flex-wrap:wrap;margin-top:16px;padding-top:14px;border-top:1px solid rgba(255,255,255,.08)">' +
        '<button class="btn btn-danger" data-reset="1">استبدال اللي على الجهاز بنسخة المخزن</button>' +
        '</div>' +
        '<p class="section-note" style="margin:8px 0 0;color:#ff9a7a">ده بيمسح أي تعديل على الجهاز لسه ماترفعش، ويجيب اللي في المخزن مكانه. محتاج تأكيد مرتين.</p>' : '') +
      '<input type="file" id="import-file" accept="application/json" hidden />' +
      '<p class="section-note" style="margin:14px 0 0">' + num(state.episodes.length) + ' حلقة · ' + num(state.books.length) + ' كتاب · ' + num(state.tv.length) + ' عمل · ' + num(state.authors.length) + ' مؤلف</p>';
    openSheet('بيانات الدفتر', html);
  }

  function exportData() {
    var blob = new Blob([JSON.stringify(state, null, 1)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'daftar-yousef-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    toast('نزلت النسخة');
  }

  /* ---------- الأحداث ---------- */

  document.addEventListener('click', function (ev) {
    var t = ev.target;
    if (!t || !t.closest) return;
    var el;

    if ((el = t.closest('[data-tab]'))) { go(el.getAttribute('data-tab')); return; }

    if ((el = t.closest('[data-toggle]'))) {
      var k = el.getAttribute('data-toggle');
      if (ui.open[k]) delete ui.open[k]; else ui.open[k] = true;
      render();
      return;
    }

    if ((el = t.closest('[data-chip]'))) {
      var parts = el.getAttribute('data-chip').split(':');
      ui.chip[parts[0]] = parts[1];
      render();
      return;
    }

    if ((el = t.closest('[data-booksec]'))) { ui.bookSection = el.getAttribute('data-booksec'); ui.sel = null; render(); return; }
    if ((el = t.closest('[data-bookview]'))) { ui.bookView = el.getAttribute('data-bookview'); render(); return; }
    if ((el = t.closest('[data-tvsec]'))) { ui.tvSection = el.getAttribute('data-tvsec'); render(); return; }

    if ((el = t.closest('[data-spine]'))) {
      var sid = el.getAttribute('data-spine');
      ui.sel = ui.sel === sid ? null : sid;
      render();
      var det = document.querySelector('.book-detail');
      if (det) det.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    if ((el = t.closest('[data-note-toggle]'))) {
      var nk = el.getAttribute('data-note-toggle');
      if (ui.notesOpen[nk]) delete ui.notesOpen[nk]; else ui.notesOpen[nk] = true;
      render();
      return;
    }

    if ((el = t.closest('[data-note]'))) {
      var nt = el.getAttribute('data-note').split(':');
      openNoteSheet(nt[0], nt.slice(1).join(':'));
      return;
    }
    if ((el = t.closest('[data-more]'))) {
      var mk = el.getAttribute('data-more').split(':');
      openActionsSheet(mk[0], mk.slice(1).join(':'));
      return;
    }
    if ((el = t.closest('[data-edit]'))) {
      var ep0 = el.getAttribute('data-edit').split(':');
      openForm(ep0[0], ep0.slice(1).join(':'));
      return;
    }

    if ((el = t.closest('[data-detail]'))) {
      var dparts = el.getAttribute('data-detail').split(':');
      openDetail(dparts[0], dparts.slice(1).join(':'));
      return;
    }

    if ((el = t.closest('[data-add]'))) { openForm(el.getAttribute('data-add')); return; }

    if ((el = t.closest('[data-add-episode]'))) { openEpisodeForm(null, el.getAttribute('data-add-episode')); return; }

    if ((el = t.closest('[data-ep-edit]'))) { openEpisodeForm(el.getAttribute('data-ep-edit')); return; }

    if ((el = t.closest('[data-more-edit]'))) {
      var me = el.getAttribute('data-more-edit').split(':');
      closeSheet();
      openForm(me[0], me.slice(1).join(':'));
      return;
    }
    if ((el = t.closest('[data-more-note]'))) {
      var mn = el.getAttribute('data-more-note').split(':');
      closeSheet();
      openNoteSheet(mn[0], mn.slice(1).join(':'));
      return;
    }
    if ((el = t.closest('[data-more-del]'))) {
      var md = el.getAttribute('data-more-del').split(':');
      var mkind = md[0], mid = md.slice(1).join(':');
      var coll = mkind === 'book' ? 'books' : mkind === 'tv' ? 'tv' : mkind === 'author' ? 'authors' : 'episodes';
      var q = mkind === 'book' ? 'أحذف الكتاب ده؟' : mkind === 'tv' ? 'أحذف العمل ده؟' : mkind === 'author' ? 'أحذف المؤلف؟' : 'أحذف الحلقة دي؟';
      if (confirm(q)) {
        var sel = '[data-more="' + mkind + ':' + mid + '"]';
        closeSheet();
        withAnchor(sel, function () { removeFrom(coll, mid); });
      }
      return;
    }


    if ((el = t.closest('[data-note-save]'))) {
      var ns = el.getAttribute('data-note-save').split(':');
      var nkind = ns[0], nid = ns.slice(1).join(':');
      var box = document.getElementById('f-note-only');
      var target = noteTarget(nkind, nid);
      if (target) {
        sheetCommitted = true;
        target.note = box ? box.value.trim() : '';
        var anchorSel = '[data-note="' + nkind + ':' + nid + '"]';
        withAnchor(anchorSel, function () { save(); closeSheet(); render(); });
        savedToast(target.note ? 'الملاحظة اتحفظت' : 'الملاحظة اتفضّت');
      }
      return;
    }

    if ((el = t.closest('[data-note-clear]'))) {
      var nc = el.getAttribute('data-note-clear').split(':');
      var ctarget = noteTarget(nc[0], nc.slice(1).join(':'));
      if (ctarget) {
        sheetCommitted = true;
        withAnchor('[data-note="' + nc[0] + ':' + nc.slice(1).join(':') + '"]', function () { ctarget.note = ''; save(); closeSheet(); render(); });
        toast('الملاحظة اتمسحت');
      }
      return;
    }

    if ((el = t.closest('[data-del-ep]'))) {
      if (confirm('أحذف الحلقة؟')) removeFrom('episodes', el.getAttribute('data-del-ep'));
      return;
    }

    if ((el = t.closest('[data-edit-podcast]'))) {
      editingId = el.getAttribute('data-edit-podcast');
      openPodcastForm(editingId);
      return;
    }

    if ((el = t.closest('[data-del-podcast]'))) {
      var pid = el.getAttribute('data-del-podcast');
      var pod = state.podcasts.filter(function (p) { return p.id === pid; })[0];
      if (pod && confirm('أحذف البودكاست "' + pod.name + '"؟ الحلقات هتفضل زي ما هي.')) {
        state.podcasts = state.podcasts.filter(function (p) { return p.id !== pid; });
        save(); render(); toast('اتحذف البودكاست');
      }
      return;
    }

    if ((el = t.closest('[data-edit-author]'))) { openAuthorForm(el.getAttribute('data-edit-author')); return; }
    if ((el = t.closest('[data-del-author]'))) {
      var aid = el.getAttribute('data-del-author');
      if (confirm('أحذف المؤلف؟')) removeFrom('authors', aid);
      return;
    }

    if ((el = t.closest('[data-edit]'))) {
      var ep = el.getAttribute('data-edit').split(':');
      openForm(ep[0], ep.slice(1).join(':'));
      return;
    }

    if ((el = t.closest('[data-del]'))) {
      var dp = el.getAttribute('data-del').split(':');
      var kind = dp[0], did = dp.slice(1).join(':');
      var coll = kind === 'book' ? 'books' : kind === 'tv' ? 'tv' : 'episodes';
      if (confirm('متأكد من الحذف؟')) removeFrom(coll, did);
      return;
    }

    if ((el = t.closest('[data-rate]'))) {
      var wrap = el.closest('[data-rating]');
      var val = Number(el.getAttribute('data-rate'));
      var cur = Number(wrap.getAttribute('data-rating'));
      var next = cur === val ? 0 : val;
      wrap.setAttribute('data-rating', next);
      wrap.querySelectorAll('[data-rate]').forEach(function (b) {
        b.setAttribute('aria-pressed', Number(b.getAttribute('data-rate')) <= next);
      });
      return;
    }

    if ((el = t.closest('[data-save]'))) {
      var sk = el.getAttribute('data-save');
      var values = readForm();
      commit(sk, values, editingId);
      editingId = null;
      return;
    }

    if ((el = t.closest('[data-cancel]'))) { closeSheet(); return; }
    if ((el = t.closest('[data-export]'))) { exportData(); return; }
    if ((el = t.closest('[data-import]'))) {
      var inp = document.getElementById('import-file');
      if (inp) inp.click();
      return;
    }
    if ((el = t.closest('[data-reset]'))) {
      var ok1 = confirm('ده هيمسح أي تعديل على الجهاز لسه ماترفعش، ويجيب نسخة المخزن مكانها. تكمل؟');
      if (!ok1) return;
      var ok2 = confirm('أكيد؟ مفيش رجوع بعد كده.');
      if (!ok2) return;
      closeSheet(); toast('بيجيب أحدث نسخة…'); bootSync();
      return;
    }

    if (t.closest('#sheet-close')) { closeSheet(); return; }
    if (t.closest('#sheet-backdrop')) { closeSheet(); return; }
  });

  document.addEventListener('change', function (ev) {
    if (ev.target && ev.target.id === 'import-file' && ev.target.files && ev.target.files[0]) {
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var data = JSON.parse(String(reader.result));
          if (!data || !Array.isArray(data.episodes)) throw new Error('bad');
          var incoming = {
            episodes: data.episodes || [], podcasts: data.podcasts || [],
            books: data.books || [], tv: data.tv || [], authors: data.authors || []
          };
          /* دمج: اللي في الملف بيكسب لو نفس الـid، والباقي من عندك بيفضل. */
          state = mergeState(state, incoming);
          save(); closeSheet(); render(); toast('اتدمجت النسخة');
        } catch (e) { toast('الملف مش صالح'); }
      };
      reader.readAsText(ev.target.files[0]);
    }
  });

  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && !sheet.hidden) { closeSheet(); return; }
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target && ev.target.getAttribute && ev.target.getAttribute('role') === 'button') {
      ev.preventDefault();
      ev.target.click();
    }
  });

  var searchToggle = document.getElementById('search-toggle');
  var searchbar = document.getElementById('searchbar');
  var qInput = document.getElementById('q');
  var qClear = document.getElementById('search-clear');

  if (searchToggle) {
    searchToggle.addEventListener('click', function () {
      var open = searchbar.hidden;
      searchbar.hidden = !open;
      searchToggle.setAttribute('aria-expanded', String(open));
      if (open) setTimeout(function () { qInput.focus(); }, 40);
    });
  }

  var deb;
  if (qInput) {
    qInput.addEventListener('input', function () {
      var v = qInput.value;
      if (qClear) qClear.hidden = !v;
      clearTimeout(deb);
      deb = setTimeout(function () {
        ui.q = v.trim();
        if (ui.q && ui.tab === 'overview') ui.tab = 'podcasts';
        render();
      }, 120);
    });
  }
  if (qClear) {
    qClear.addEventListener('click', function () {
      qInput.value = ''; ui.q = ''; qClear.hidden = true; qInput.focus(); render();
    });
  }

  var refreshBtn = document.getElementById('refresh-btn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', function () {
      if (refreshBtn.disabled) return;
      refreshBtn.disabled = true;
      refreshBtn.style.opacity = '0.5';
      toast('بيجيب أحدث نسخة…');
      var done = false;
      var go = function () {
        if (done) return;
        done = true;
        location.replace(location.pathname + '?r=' + Date.now());
      };
      var step = Promise.resolve();
      if ('serviceWorker' in navigator) {
        step = navigator.serviceWorker.getRegistration()
          .then(function (reg) {
            if (!reg) return;
            return reg.update()
              .then(function () {
                if (reg.waiting) {
                  reg.waiting.postMessage({ type: 'SKIP_WAITING' });
                  return new Promise(function (r) { setTimeout(r, 600); });
                }
              });
          })
          .catch(function () {});
      }
      step.then(function () { setTimeout(go, 150); });
      setTimeout(go, 3500);
    });
  }

  /* سحب الورقة لتحت بيقفلها — زي أي تطبيق على الآيفون. */
  (function sheetSwipe() {
    var el = document.getElementById('sheet');
    if (!el) return;
    var startY = null, dy = 0;
    el.addEventListener('touchstart', function (e) {
      if (!e.touches || !e.touches[0]) return;
      startY = e.touches[0].clientY; dy = 0;
      el.style.transition = 'none';
    }, { passive: true });
    el.addEventListener('touchmove', function (e) {
      if (startY === null || !e.touches || !e.touches[0]) return;
      dy = Math.max(0, e.touches[0].clientY - startY);
      el.style.transform = 'translateY(' + dy + 'px)';
    }, { passive: true });
    el.addEventListener('touchend', function () {
      if (startY === null) return;
      var moved = dy;
      startY = null;
      el.style.transition = 'transform .18s ease';
      el.style.transform = '';
      if (moved > 70) closeSheet();
      setTimeout(function () { el.style.transition = ''; }, 220);
    });
  })();

  var dataBtn = document.getElementById('data-menu-btn');
  if (dataBtn) {
    dataBtn.addEventListener('click', function () {
      dataBtn.setAttribute('aria-expanded', 'true');
      openDataMenu();
    });
  }
  document.addEventListener('click', function () {
    if (dataBtn) dataBtn.setAttribute('aria-expanded', 'false');
  }, true);

  /* ---------- تشغيل ---------- */

  render();
  bootSync();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').then(function (reg) {
        /* نسخة جديدة تاخد مكان القديمة من غير ما نطلب منه يمسح أي حاجة. */
        try { reg.update(); } catch (e) {}
      }).catch(function () {});
    });
  }
})();
