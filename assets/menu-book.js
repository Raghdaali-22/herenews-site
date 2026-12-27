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

  var api = { pack: pack, isCoupon: isCoupon };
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
