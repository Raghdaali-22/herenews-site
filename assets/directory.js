/* Here News local business directory: search, filters and sorting.
 * The understanding (synonyms, English/Arabic, typos, intents, opening
 * hours) lives in assets/dirsearch-core.js; this file is the page.
 *
 * Data: /data/businesses.json (built from Businesses & Sponsors) and
 * /data/directory.json (Site Settings > Directory vocabulary).
 * Filters are kept in the address (?q=...&vibe=...) so a search can be shared.
 * Google Analytics: directory_search (search_term, results) and
 * directory_filter (filter, value). */
(function () {
  var PER_OPTIONS = ['20', '50', '100', 'all'];
  var root = document.querySelector('[data-dir]');
  var grid = document.querySelector('[data-business-grid]');
  if (!root || !grid || !window.fetch || !window.HereDirSearch) return;
  var S = window.HereDirSearch;

  var q = root.querySelector('[data-dir-q]');
  var sortSel = root.querySelector('[data-dir-sort]');
  var toggle = root.querySelector('[data-dir-toggle]');
  var panel = root.querySelector('[data-dir-panel]');
  var countEl = root.querySelector('[data-dir-count]');
  var shownEl = root.querySelector('[data-dir-shown]');
  var status = root.querySelector('[data-dir-status]');
  var empty = document.querySelector('[data-dir-empty]');
  var perSel = root.querySelector('[data-dir-per]');
  var pager = document.querySelector('[data-dir-pager]');
  var page = 1;
  function stored(k, ok, dflt) { try { var v = localStorage.getItem(k); return ok.indexOf(v) !== -1 ? v : dflt; } catch (e) { return dflt; } }
  function store(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  var per = stored('hn-dir-per', PER_OPTIONS, '20');
  var view = stored('hn-dir-view', ['cards', 'list'], 'cards');
  var cards = {};
  Array.prototype.forEach.call(grid.querySelectorAll('.business-card[data-id]'), function (c) { cards[c.getAttribute('data-id')] = c; });

  var MULTI = ['vibe', 'act', 'amen', 'lang'];
  var SINGLE = ['type', 'area', 'open', 'price'];
  var entries = [], concepts = [], byId = {};

  function track(e, d) { if (window.hereTrack) window.hereTrack(e, d); }

  // ---------- state <-> form <-> address ----------
  function readForm() {
    var st = { q: q.value.trim(), sort: sortSel.value };
    SINGLE.forEach(function (n) {
      var el = panel.querySelector('[name="' + n + '"]:checked') || panel.querySelector('select[name="' + n + '"]');
      st[n] = el ? el.value : '';
    });
    MULTI.forEach(function (n) {
      st[n] = Array.prototype.map.call(panel.querySelectorAll('[name="' + n + '"]:checked'), function (i) { return i.value; });
    });
    var off = panel.querySelector('[name="offers"]');
    st.offers = !!(off && off.checked);
    return st;
  }
  function writeForm(st) {
    q.value = st.q || '';
    sortSel.value = st.sort || '';
    SINGLE.forEach(function (n) {
      var sel = panel.querySelector('select[name="' + n + '"]');
      if (sel) { sel.value = st[n] || ''; return; }
      Array.prototype.forEach.call(panel.querySelectorAll('[name="' + n + '"]'), function (i) { i.checked = i.value === (st[n] || ''); });
    });
    MULTI.forEach(function (n) {
      Array.prototype.forEach.call(panel.querySelectorAll('[name="' + n + '"]'), function (i) { i.checked = (st[n] || []).indexOf(i.value) !== -1; });
    });
    var off = panel.querySelector('[name="offers"]');
    if (off) off.checked = !!st.offers;
  }
  function fromUrl() {
    var p = new URLSearchParams(location.search), st = { q: p.get('q') || '', sort: p.get('sort') === 'near' ? '' : p.get('sort') || '', offers: p.get('offers') === '1' };
    SINGLE.forEach(function (n) { st[n] = p.get(n) || ''; });
    MULTI.forEach(function (n) { st[n] = p.getAll(n); });
    return st;
  }
  var urlTimer;
  function toUrl(st, pg) {
    clearTimeout(urlTimer);
    urlTimer = setTimeout(function () {
      var p = new URLSearchParams();
      if (st.q) p.set('q', st.q);
      if (st.sort) p.set('sort', st.sort);
      SINGLE.forEach(function (n) { if (st[n]) p.set(n, st[n]); });
      MULTI.forEach(function (n) { (st[n] || []).forEach(function (v) { p.append(n, v); }); });
      if (st.offers) p.set('offers', '1');
      if (pg > 1) p.set('page', pg);
      var qs = p.toString();
      history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
    }, 600);
  }

  // ---------- filtering ----------
  function pointOfArea(name) {
    var place = window.herePlace;
    var list = (place && place.locations) || [];
    for (var i = 0; i < list.length; i++) if (S.normalize(list[i].name) === S.normalize(name)) return window.HereSmart ? window.HereSmart.pointOf(list[i]) : null;
    return null;
  }
  // Where distances are measured from: the reader's place, or Springfield
  // (the site's home) when it isn't known.
  function origin() {
    var place = window.herePlace;
    if (place && place.point) return { point: place.point, name: place.covered ? place.covered.name : '' };
    var home = pointOfArea('Springfield');
    return home ? { point: home, name: 'Springfield' } : null;
  }
  function distanceTo(b, from) {
    if (!from || !b.location || !window.HereSmart) return Infinity;
    if (from.name && S.normalize(from.name) === S.normalize(b.location)) return 0;
    var p = pointOfArea(b.location);
    return p ? window.HereSmart.distanceKm(from.point, p) : Infinity;
  }
  function hasAll(list, wanted) {
    var have = (list || []).map(S.normalize);
    return wanted.every(function (w) { return have.indexOf(S.normalize(w)) !== -1; });
  }
  function passes(b, f, now) {
    if (f.type && S.normalize(b.type) !== S.normalize(f.type)) return false;
    if (f.area && S.normalize(b.location) !== S.normalize(f.area)) return false;
    if (f.maxPrice && (!b.price || Number(b.price) > Number(f.maxPrice))) return false;
    if (f.offers && !b.offer) return false;
    if (!hasAll(b.vibes, f.vibe) || !hasAll(b.activities, f.act) || !hasAll(b.amenities, f.amen) || !hasAll(b.languages, f.lang)) return false;
    if (f.open) {
      if (!b.hours.length) return false;
      if (f.open === 'now' && !S.openAt(b.hours, now.day, now.min)) return false;
      if (f.open === 'late' && !S.closesLate(b.hours)) return false;
      if (f.open === 'early' && !S.opensEarly(b.hours)) return false;
      if (f.open === 'weekend' && !S.openWeekend(b.hours)) return false;
    }
    return true;
  }

  function apply(source) {
    var st = readForm();
    var parsed = S.parseQuery(st.q, concepts);
    var it = parsed.intents;
    // Words like "open now", "cheap", "near me" act as filters/sort unless set by hand.
    var f = {
      type: st.type, area: st.area, open: st.open || it.open || '', maxPrice: st.price || it.maxPrice || '',
      vibe: st.vibe, act: st.act, amen: st.amen, lang: st.lang, offers: st.offers || !!it.offers
    };
    var sort = st.sort || it.sort || '';
    var now = S.localNow();
    var pool = entries.filter(function (e) { return passes(e.b, f, now); });
    var ranked;
    if (parsed.groups.length) {
      ranked = S.rank(pool, parsed);
    } else {
      ranked = pool.map(function (e) { return { entry: e, score: 0, matched: 0, reasons: [] }; });
    }
    var from = origin();
    ranked.forEach(function (r) { r.d = distanceTo(r.entry.b, from); });
    // Nearest first (businesses without a city, e.g. national brands, last);
    // same distance: partners first, then A-Z.
    // With a search, clear matches come first (each group nearest first), so a
    // near-miss next door doesn't push a real match down.
    var top = parsed.groups.length && ranked.length ? Math.max.apply(null, ranked.map(function (r) { return r.score; })) : 0;
    ranked.forEach(function (r) { r.strong = !top || r.score >= top * 0.5 ? 1 : 0; });
    var nearest = function (a, b) {
      var ad = a.d === Infinity ? 1e9 : a.d, bd = b.d === Infinity ? 1e9 : b.d;
      return (b.strong - a.strong) || (ad - bd) || (a.entry.b.tier - b.entry.b.tier) || a.entry.b.name.localeCompare(b.entry.b.name);
    };
    if (sort === 'az') ranked.sort(function (a, b) { return a.entry.b.name.localeCompare(b.entry.b.name); });
    else if (sort !== 'best' || !parsed.groups.length) ranked.sort(nearest);
    // ("Best match" keeps rank()'s order; search still drops weak matches either way.)

    var n = ranked.length;
    var size = per === 'all' ? n || 1 : Number(per);
    var pages = Math.max(1, Math.ceil(n / size));
    if (source !== 'page') page = source === 'start' ? Math.min(Math.max(1, Number(new URLSearchParams(location.search).get('page')) || 1), pages) : 1;
    page = Math.min(page, pages);
    var first = (page - 1) * size, last = Math.min(n, first + size);

    var shown = {};
    ranked.forEach(function (r, i) {
      var card = cards[r.entry.b.id];
      if (!card) return;
      grid.appendChild(card);
      if (i < first || i >= last) return;
      shown[r.entry.b.id] = true;
      card.hidden = false;
      var why = card.querySelector('[data-match-reason]');
      if (why) {
        why.textContent = r.reasons.length ? 'Matches: ' + r.reasons.slice(0, 3).join(' · ') : '';
        why.hidden = !r.reasons.length;
      }
    });
    Object.keys(cards).forEach(function (id) { if (!shown[id]) cards[id].hidden = true; });

    var active = !!(st.q || f.type || f.area || f.open || f.maxPrice || f.offers || f.vibe.length || f.act.length || f.amen.length || f.lang.length);
    var filterCount = [st.type, st.area, st.open, st.price, st.offers ? 1 : ''].filter(Boolean).length + st.vibe.length + st.act.length + st.amen.length + st.lang.length;
    countEl.textContent = filterCount ? ' (' + filterCount + ')' : '';
    var extras = [];
    if (!st.open && it.open) extras.push({ now: 'open now', late: 'open late', early: 'opens early', weekend: 'open weekends' }[it.open]);
    if (!st.price && it.maxPrice) extras.push('affordable');
    if (!st.offers && it.offers) extras.push('with deals');
    if (!st.sort && it.sort === 'near') extras.push('nearest first');
    var count = n === 1 ? '1 place' : n + ' places';
    if (pages > 1) count = 'Showing ' + (first + 1) + '–' + last + ' of ' + n + ' places';
    status.textContent = (active || pages > 1 ? count : '') + (extras.length ? ' · ' + extras.join(', ') : '');
    renderPager(pages);
    if (empty) empty.hidden = n > 0;
    if (shownEl) shownEl.textContent = n;
    Array.prototype.forEach.call(root.querySelectorAll('[data-quick]'), function (b) {
      var k = b.getAttribute('data-quick'), v = b.getAttribute('data-value');
      var on = k === 'open' || k === 'type' ? st[k] === v : k === 'offers' ? st.offers : (st[k] || []).indexOf(v) !== -1;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    toUrl(st, page);
    if (source === 'typing') trackSearch(st.q, n);
  }

  var lastTracked = '', trackTimer;
  function trackSearch(term, n) {
    clearTimeout(trackTimer);
    trackTimer = setTimeout(function () {
      var t = term.trim().toLowerCase();
      if (t.length < 3 || t === lastTracked) return;
      lastTracked = t;
      track('directory_search', { search_term: t, search_results: n });
    }, 1200);
  }

  // ---------- pages and view ----------
  function renderPager(pages) {
    if (!pager) return;
    pager.hidden = pages < 2;
    if (pages < 2) { pager.innerHTML = ''; return; }
    var html = '<button type="button" class="pill" data-page="' + (page - 1) + '"' + (page === 1 ? ' disabled' : '') + '>← Previous</button>';
    for (var i = 1; i <= pages; i++) html += '<button type="button" class="pill' + (i === page ? ' active' : '') + '" data-page="' + i + '"' + (i === page ? ' aria-current="page"' : '') + '>' + i + '</button>';
    html += '<button type="button" class="pill" data-page="' + (page + 1) + '"' + (page === pages ? ' disabled' : '') + '>Next →</button>';
    pager.innerHTML = html;
  }
  if (pager) pager.addEventListener('click', function (e) {
    var b = e.target.closest('[data-page]');
    if (!b || b.disabled) return;
    page = Number(b.getAttribute('data-page'));
    apply('page');
    track('directory_filter', { filter: 'page', value: String(page) });
    var top = root.getBoundingClientRect().top + window.pageYOffset - 10;
    window.scrollTo({ top: top, behavior: 'smooth' });
  });
  function setView(v) {
    view = v;
    grid.classList.toggle('is-list', v === 'list');
    Array.prototype.forEach.call(root.querySelectorAll('[data-dir-view]'), function (b) {
      var on = b.getAttribute('data-dir-view') === v;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  root.addEventListener('click', function (e) {
    var b = e.target.closest('[data-dir-view]');
    if (!b) return;
    setView(b.getAttribute('data-dir-view'));
    store('hn-dir-view', view);
    track('directory_filter', { filter: 'view', value: view });
  });
  if (perSel) {
    perSel.value = per;
    perSel.addEventListener('change', function () {
      per = perSel.value;
      store('hn-dir-per', per);
      track('directory_filter', { filter: 'per_page', value: per });
      apply();
    });
  }
  setView(view);

  // ---------- open-now badges ----------
  function badges() {
    var now = S.localNow();
    entries.forEach(function (e) {
      var card = cards[e.b.id], badge = card && card.querySelector('[data-open-badge]');
      if (!badge || !e.b.hours.length) return;
      var open = S.openAt(e.b.hours, now.day, now.min);
      badge.textContent = open ? 'Open now' : 'Closed now';
      badge.classList.toggle('is-open', open);
      badge.hidden = false;
    });
  }

  // ---------- events ----------
  var typing;
  q.addEventListener('input', function () { clearTimeout(typing); typing = setTimeout(function () { apply('typing'); }, 120); });
  sortSel.addEventListener('change', function () { track('directory_filter', { filter: 'sort', value: sortSel.value || 'nearest' }); apply(); });
  panel.addEventListener('change', function (e) {
    var t = e.target;
    if (t && t.name) track('directory_filter', { filter: t.name, value: t.type === 'checkbox' && !t.checked ? '(off) ' + t.value : t.value });
    apply();
  });
  // Filters open in a panel at the side; results update behind it as you choose.
  function setPanel(open) {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    document.documentElement.classList.toggle('dir-filters-open', open);
    if (open) { var c = panel.querySelector('[data-dir-close]'); if (c) c.focus(); } else toggle.focus();
  }
  toggle.addEventListener('click', function () { setPanel(panel.hidden); });
  Array.prototype.forEach.call(panel.querySelectorAll('[data-dir-close]'), function (b) {
    b.addEventListener('click', function () { setPanel(false); });
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !panel.hidden) setPanel(false); });
  root.addEventListener('click', function (e) {
    var b = e.target.closest('[data-quick]');
    if (!b) return;
    var k = b.getAttribute('data-quick'), v = b.getAttribute('data-value');
    var st = readForm();
    if (k === 'open' || k === 'type') st[k] = st[k] === v ? '' : v;
    else if (k === 'offers') st.offers = !st.offers;
    else { var i = st[k].indexOf(v); if (i === -1) st[k].push(v); else st[k].splice(i, 1); }
    writeForm(st);
    track('directory_filter', { filter: k, value: v });
    apply();
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-dir-clear]'), function (btn) {
    btn.addEventListener('click', function () {
      writeForm({ q: '', sort: '', vibe: [], act: [], amen: [], lang: [] });
      apply();
      q.focus();
    });
  });
  document.addEventListener('here:place', function () { apply('page'); });

  // ---------- start ----------
  Promise.all([
    fetch('/data/businesses.json', { credentials: 'omit' }).then(function (r) { return r.ok ? r.json() : []; }),
    fetch('/data/directory.json', { credentials: 'omit' }).then(function (r) { return r.ok ? r.json() : {}; }).catch(function () { return {}; })
  ]).then(function (res) {
    concepts = S.buildConcepts(res[1] || {});
    entries = (res[0] || []).map(function (b) { var e = S.indexBusiness(b, concepts); byId[b.id] = e; return e; });
    writeForm(fromUrl());
    root.hidden = false;
    badges();
    apply('start');
    setInterval(badges, 60 * 1000);
  }).catch(function () { /* search unavailable: the plain list still works */ });
})();
