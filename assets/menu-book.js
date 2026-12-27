// Menu book: the menu (or offers) opens over the page when someone taps
// "Menu", one category per page, flipped by swiping, the arrows or the tabs.
// Coupons sit at the top. Used on business pages and in the business portal's
// preview; pack() is also used when the site is built, so both group the
// pages the same way.
(function (root) {
  // Sections that are coupons rather than a category of the menu.
  function isCoupon(sec, food) {
    var name = String((sec && sec.section) || '');
    if (/weekly ad/i.test(name)) return false;
    return food ? /coupon/i.test(name) : /coupon|offer|deal|clearance|promo/i.test(name);
  }

  // Groups sections into pages: a big category gets its own page, small ones
  // share a page so nobody flips through pages with one item on them.
  function pack(menu, food) {
    var coupons = [], pages = [], cur = [], count = 0;
    function flush() { if (cur.length) pages.push({ title: cur[0].section || (food ? 'Menu' : 'Offers'), sections: cur }); cur = []; count = 0; }
    (menu || []).forEach(function (sec) {
      if (!sec || !sec.items || !sec.items.length) return;
      if (isCoupon(sec, food)) { coupons.push(sec); return; }
      var n = sec.items.length;
      if (cur.length && count + n > 14 && count >= 4) flush();
      cur.push(sec); count += n;
      if (count >= 8) flush();
    });
    flush();
    // "Weekly ad: Produce", "Weekly ad: Dairy"…: say "Weekly ad" once, at the top.
    var series = '';
    if (pages.length > 1) {
      var m = /^(.{2,40}?):\s+\S/.exec(pages[0].sections[0].section || '');
      var pre = m && m[1] + ':';
      if (pre && pages.every(function (pg) { return pg.sections.every(function (s) { return String(s.section || '').indexOf(pre) === 0; }); })) {
        series = m[1];
        pages = pages.map(function (pg) {
          var secs = pg.sections.map(function (s) { var c = {}; for (var k in s) c[k] = s[k]; c.section = String(s.section).slice(pre.length).trim(); return c; });
          return { title: secs[0].section, sections: secs };
        });
      }
    }
    return { coupons: coupons, pages: pages, series: series };
  }

  // ---- Deals: the reader offer, coupons and current sales ----
  // A short label for a card ("10% off", "$5 off", "Buy 1, get 1"), worked out
  // from the wording, unless the editor typed one.
  function dealLabel(text, price) {
    var t = String(text || '');
    var m = /(up to\s+)?(\d+(?:\s*[–-]\s*\d+)?)\s*%\s*off/i.exec(t) || /save\s+()(\d+(?:\s*[–-]\s*\d+)?)\s*%/i.exec(t);
    if (m) return (m[1] ? 'Up to ' : '') + m[2].replace(/\s+/g, '') + '% off';
    m = /\$\s?(\d+(?:\.\d\d)?)\s*\(\s*reg(?:ular|\.)?\s*\$\s?(\d+(?:\.\d\d)?)\s*\)/i.exec(t);
    if (m && Number(m[2]) > Number(m[1])) return Math.round((1 - Number(m[1]) / Number(m[2])) * 100) + '% off';
    m = /(up to\s+)?\$\s?(\d[\d,]*(?:\.\d\d)?)\s*off/i.exec(t) || /save\s+()\$\s?(\d[\d,]*(?:\.\d\d)?)/i.exec(t);
    if (m) return (m[1] ? 'Up to ' : '') + '$' + m[2] + ' off';
    if (/\bBOGO\b|buy\s*(?:one|1)[\s,]*get\s*(?:one|1)/i.test(t)) return 'Buy 1, get 1';
    m = /(\d+)\s*for\s*\$\s?(\d+(?:\.\d\d)?)/i.exec(t);
    if (m) return m[1] + ' for $' + m[2];
    if (/\bfree\b/i.test(t)) return 'Free item';
    if (/discount/i.test(t)) return /military|veteran/i.test(t) ? 'Military discount' : /senior/i.test(t) ? 'Senior discount' : 'Discount';
    if (price && /^\$\s?\d+(?:\.\d\d)?$/.test(String(price).trim())) return String(price).trim() + ' deal';
    return 'Deal';
  }
  // A promo code written into the text, e.g. "USE COUPON CODE: SUBDEAL" or "Code 59TOTE26".
  function findCode(text) {
    var re = /\bcode\s*[:#]?\s*([A-Za-z0-9][A-Za-z0-9_-]{2,19})\b/gi, m;
    while ((m = re.exec(String(text || '')))) {
      if (m[1] === m[1].toUpperCase() && m[1].length >= 4) return m[1];
    }
    return '';
  }
  // "… USE COUPON CODE: FRESH" → "…": the code is shown on its own.
  function withoutCode(text, code) {
    var esc = code.replace(/[-]/g, '\\-');
    return String(text || '').replace(new RegExp('[.,;]?\\s*(?:use\\s+)?(?:coupon\\s+|promo\\s+|online\\s+)?code\\s*[:#]?\\s*' + esc + '\\b\\.?\\s*$', 'i'), '').trim();
  }
  function untilOk(v, now, graceDays) {
    var t = v ? Date.parse(v) : NaN;
    return isNaN(t) || t + (graceDays || 0) * 864e5 > now;
  }
  // Every deal a business has right now. `menu` should already be the current
  // menu (expired sections dropped). Reader offer first.
  function deals(offer, menu, food, now) {
    now = now || Date.now();
    var out = [];
    if (offer && offer.title && untilOk(offer.valid_until, now, 0)) {
      out.push({ kind: 'reader', label: String(offer.badge || '').trim() || dealLabel(offer.title + ' ' + (offer.terms || '')),
        title: offer.title, code: offer.code || '', terms: offer.terms || '', valid_until: offer.valid_until || '' });
    }
    var sale = null;
    (menu || []).forEach(function (sec) {
      if (!sec || !sec.items || !sec.items.length || !untilOk(sec.valid_until, now, 1)) return;
      if (isCoupon(sec, food)) {
        sec.items.forEach(function (it) {
          if (!it || !it.name) return;
          var text = [it.name, it.description].filter(Boolean).join(' '), code = findCode(text);
          // The price column often says it best ("Free gift", "40–80% off").
          var p = String(it.price || '').trim();
          var label = p && p.length <= 16 && /off|free|bogo/i.test(p) ? p.charAt(0).toUpperCase() + p.slice(1) : dealLabel(text, it.price);
          out.push({ kind: 'coupon', label: label, title: it.name, price: it.price || '',
            code: code, terms: code ? withoutCode(it.description, code) : it.description || '', section: sec.section || '', valid_until: sec.valid_until || '' });
        });
      } else if (!sale && /weekly ad|\bsale\b|flyer/i.test(sec.section || '')) {
        var weekly = /weekly ad/i.test(sec.section);
        sale = { kind: 'sale', label: weekly ? 'Weekly ad' : 'On sale', title: weekly ? 'This week\u2019s sale prices' : sec.section, code: '', terms: '', valid_until: sec.valid_until || '' };
      }
    });
    if (sale) out.push(sale);
    return out;
  }
  // The label to put on a directory card: the biggest saving we can tell.
  function dealScore(d) {
    var m = /^(?:Up to )?(\d+)(?:[–-](\d+))?% off/i.exec(d.label);
    if (m) return (/^up/i.test(d.label) ? 950 : 1000) + Number(m[2] || m[1]);
    m = /^(?:Up to )?\$([\d,.]+) off/.exec(d.label);
    if (m) return 900 + Math.min(parseFloat(m[1].replace(/,/g, '')), 99);
    if (d.label === 'Buy 1, get 1') return 800;
    if (/^free/i.test(d.label)) return 700;
    return d.kind === 'reader' ? 600 : d.kind === 'coupon' ? 500 : 100;
  }
  function bestDeal(list) {
    if (!list || !list.length) return null;
    return sortDeals(list)[0];
  }
  // Reader offer first, then the biggest savings.
  function sortDeals(list) {
    return (list || []).map(function (d, i) { return { d: d, i: i }; }).sort(function (a, b) {
      var r = (b.d.kind === 'reader') - (a.d.kind === 'reader');
      return r || dealScore(b.d) - dealScore(a.d) || a.i - b.i;
    }).map(function (x) { return x.d; });
  }

  var api = { pack: pack, isCoupon: isCoupon, deals: deals, bestDeal: bestDeal, sortDeals: sortDeals, dealLabel: dealLabel, findCode: findCode };
  if (typeof module === 'object' && module.exports) { module.exports = api; return; }

  // ---------------------------------------------------------------- browser
  function init(book, opts) {
    var inline = !!(opts && opts.inline);
    if (!book || book.__menuBook) return;
    book.__menuBook = true;
    book.classList.add('js');
    if (inline) book.classList.add('is-open');
    var track = book.querySelector('[data-menu-pages]');
    var pages = [].slice.call(book.querySelectorAll('[data-menu-page]'));
    var tabs = [].slice.call(book.querySelectorAll('[data-menu-go]'));
    var prev = book.querySelector('[data-menu-prev]'), next = book.querySelector('[data-menu-next]');
    var count = book.querySelector('[data-menu-count]');
    var current = 0, lastFocus = null, viaHistory = false;

    function show(i, smooth) {
      if (!pages.length) return;
      current = Math.max(0, Math.min(pages.length - 1, i));
      track.scrollTo({ left: pages[current].offsetLeft - track.offsetLeft, behavior: smooth === false ? 'auto' : 'smooth' });
      mark();
    }
    function mark() {
      tabs.forEach(function (t, k) { var on = k === current; t.classList.toggle('is-current', on); t.setAttribute('aria-current', on ? 'true' : 'false'); if (on && book.classList.contains('is-open') && t.parentNode) t.parentNode.scrollTo({ left: t.offsetLeft - t.parentNode.clientWidth / 2 + t.offsetWidth / 2, behavior: 'smooth' }); });
      if (prev) { prev.disabled = current === 0; prev.querySelector('span').textContent = current > 0 ? pages[current - 1].getAttribute('data-title') : ''; }
      if (next) { next.disabled = current === pages.length - 1; next.querySelector('span').textContent = current < pages.length - 1 ? pages[current + 1].getAttribute('data-title') : ''; }
      if (count) count.textContent = pages.length ? 'Page ' + (current + 1) + ' of ' + pages.length : '';
    }
    // Swiping moves the track; work out which page is showing.
    var t = null;
    if (track) track.addEventListener('scroll', function () {
      clearTimeout(t);
      t = setTimeout(function () {
        var w = track.clientWidth || 1, i = Math.round(track.scrollLeft / w);
        if (i !== current && pages[i]) { current = i; mark(); }
      }, 60);
    }, { passive: true });

    function open(push) {
      if (book.classList.contains('is-open')) return;
      lastFocus = document.activeElement;
      book.hidden = false;
      book.classList.add('is-open');
      document.documentElement.classList.add('menu-book-open');
      if (push !== false && location.hash !== '#' + book.id) { history.pushState({ menuBook: book.id }, '', '#' + book.id); viaHistory = true; }
      show(0, false);
      var c = book.querySelector('[data-menu-close]'); if (c) c.focus({ preventScroll: true });
    }
    function close(fromHistory) {
      if (!book.classList.contains('is-open')) return;
      book.classList.remove('is-open');
      document.documentElement.classList.remove('menu-book-open');
      if (!fromHistory) {
        if (viaHistory) { viaHistory = false; history.back(); }
        else if (location.hash === '#' + book.id) history.replaceState(null, '', location.pathname + location.search);
      }
      viaHistory = false;
      if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
    }
    book.__open = open; book.__close = close;

    book.addEventListener('click', function (e) {
      var go = e.target.closest('[data-menu-go]');
      if (go) { e.preventDefault(); show(Number(go.getAttribute('data-menu-go'))); return; }
      if (e.target.closest('[data-menu-prev]')) { show(current - 1); return; }
      if (e.target.closest('[data-menu-next]')) { show(current + 1); return; }
      if (e.target.closest('[data-menu-close]') || e.target === book) { e.preventDefault(); close(); }
    });
    if (!inline) document.addEventListener('keydown', function (e) {
      if (!book.classList.contains('is-open')) return;
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === 'ArrowRight' && !/INPUT|TEXTAREA/.test(e.target.tagName)) { e.preventDefault(); show(current + 1); }
      else if (e.key === 'ArrowLeft' && !/INPUT|TEXTAREA/.test(e.target.tagName)) { e.preventDefault(); show(current - 1); }
    });
    if (!inline) {
      window.addEventListener('resize', function () { if (book.classList.contains('is-open')) show(current, false); });
      window.addEventListener('popstate', function () {
        if (location.hash === '#' + book.id) open(false); else close(true);
      });
    }
    mark();
    return book;
  }

  function openers(scope) {
    (scope || document).addEventListener('click', function (e) {
      var a = e.target.closest('a[href^="#"][data-menu-open]');
      if (!a) return;
      var book = document.getElementById(a.getAttribute('href').slice(1));
      if (!book || !book.__open) return;
      e.preventDefault();
      book.__open();
    });
  }

  api.init = init;
  api.open = function (book) { if (book && book.__open) book.__open(); };
  root.HereMenuBook = api;
  if (typeof document !== 'undefined') {
    var start = function () {
      [].forEach.call(document.querySelectorAll('[data-menu-book]'), init);
      openers(document);
      // A link straight to /businesses/name/#menu opens the menu.
      var b = location.hash && document.getElementById(location.hash.slice(1));
      if (b && b.__open) b.__open(false);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  }
})(typeof window !== 'undefined' ? window : this);
