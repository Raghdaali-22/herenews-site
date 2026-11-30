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
  var NEARBY_KM = 20;
  var root = document.querySelector('[data-dir]');
  var grid = document.querySelector('[data-business-grid]');
  if (!root || !grid || !window.fetch || !window.HereDirSearch) return;
  var S = window.HereDirSearch;

  var q = root.querySelector('[data-dir-q]');
  var sortSel = root.querySelector('[data-dir-sort]');
  var toggle = root.querySelector('[data-dir-toggle]');
  var panel = root.querySelector('[data-dir-panel]');
  var countEl = root.querySelector('[data-dir-count]');
  var status = root.querySelector('[data-dir-status]');
  var empty = document.querySelector('[data-dir-empty]');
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
    var p = new URLSearchParams(location.search), st = { q: p.get('q') || '', sort: p.get('sort') || '', offers: p.get('offers') === '1' };
    SINGLE.forEach(function (n) { st[n] = p.get(n) || ''; });
    MULTI.forEach(function (n) { st[n] = p.getAll(n); });
    return st;
  }
  var urlTimer;
  function toUrl(st) {
    clearTimeout(urlTimer);
    urlTimer = setTimeout(function () {
      var p = new URLSearchParams();
      if (st.q) p.set('q', st.q);
      if (st.sort) p.set('sort', st.sort);
      SINGLE.forEach(function (n) { if (st[n]) p.set(n, st[n]); });
      MULTI.forEach(function (n) { (st[n] || []).forEach(function (v) { p.append(n, v); }); });
      if (st.offers) p.set('offers', '1');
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
  function distanceTo(b) {
    var place = window.herePlace;
    if (!place || !place.point || !window.HereSmart) return Infinity;
    if (place.covered && S.normalize(place.covered.name) === S.normalize(b.location)) return 0;
    var p = pointOfArea(b.location);
    return p ? window.HereSmart.distanceKm(place.point, p) : Infinity;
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
    ranked.forEach(function (r) { r.d = distanceTo(r.entry.b); });
    var defaultOrder = function (a, b) {
      var an = a.d <= NEARBY_KM, bn = b.d <= NEARBY_KM;
      return (bn - an) || (a.entry.b.tier - b.entry.b.tier) || (an ? a.d - b.d : 0) || a.entry.b.name.localeCompare(b.entry.b.name);
    };
    if (sort === 'near') ranked.sort(function (a, b) { return (a.d - b.d) || defaultOrder(a, b); });
    else if (sort === 'az') ranked.sort(function (a, b) { return a.entry.b.name.localeCompare(b.entry.b.name); });
    else if (!parsed.groups.length) ranked.sort(defaultOrder);
    // (with a search, keep best-match order; rank() already sorted it)

    var shown = {};
    ranked.forEach(function (r) {
      var card = cards[r.entry.b.id];
      if (!card) return;
      shown[r.entry.b.id] = true;
      card.hidden = false;
      grid.appendChild(card);
      var why = card.querySelector('[data-match-reason]');
      if (why) {
        why.textContent = r.reasons.length ? 'Matches: ' + r.reasons.slice(0, 3).join(' · ') : '';
        why.hidden = !r.reasons.length;
      }
    });
    Object.keys(cards).forEach(function (id) { if (!shown[id]) cards[id].hidden = true; });

    var n = ranked.length;
    var active = !!(st.q || f.type || f.area || f.open || f.maxPrice || f.offers || f.vibe.length || f.act.length || f.amen.length || f.lang.length);
    var filterCount = [st.type, st.area, st.open, st.price, st.offers ? 1 : ''].filter(Boolean).length + st.vibe.length + st.act.length + st.amen.length + st.lang.length;
    countEl.textContent = filterCount ? ' (' + filterCount + ')' : '';
    var extras = [];
    if (!st.open && it.open) extras.push({ now: 'open now', late: 'open late', early: 'opens early', weekend: 'open weekends' }[it.open]);
    if (!st.price && it.maxPrice) extras.push('affordable');
    if (!st.offers && it.offers) extras.push('with a reader offer');
    if (!st.sort && it.sort === 'near') extras.push('nearest first');
    status.textContent = active ? (n === 1 ? '1 place' : n + ' places') + (extras.length ? ' · ' + extras.join(', ') : '') : '';
    if (empty) empty.hidden = n > 0;
    Array.prototype.forEach.call(root.querySelectorAll('[data-quick]'), function (b) {
      var k = b.getAttribute('data-quick'), v = b.getAttribute('data-value');
      var on = k === 'open' ? st.open === v : k === 'offers' ? st.offers : (st[k] || []).indexOf(v) !== -1;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    toUrl(st);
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
  sortSel.addEventListener('change', function () { track('directory_filter', { filter: 'sort', value: sortSel.value || 'best' }); apply(); });
  panel.addEventListener('change', function (e) {
    var t = e.target;
    if (t && t.name) track('directory_filter', { filter: t.name, value: t.type === 'checkbox' && !t.checked ? '(off) ' + t.value : t.value });
    apply();
  });
  toggle.addEventListener('click', function () {
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded', panel.hidden ? 'false' : 'true');
  });
  root.addEventListener('click', function (e) {
    var b = e.target.closest('[data-quick]');
    if (!b) return;
    var k = b.getAttribute('data-quick'), v = b.getAttribute('data-value');
    var st = readForm();
    if (k === 'open') st.open = st.open === v ? '' : v;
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
  document.addEventListener('here:place', function () { apply(); });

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
    apply();
    setInterval(badges, 60 * 1000);
  }).catch(function () { /* search unavailable: the plain list still works */ });
})();
