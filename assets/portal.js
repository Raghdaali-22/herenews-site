/* Here News business portal (herenews.net/portal/).
 * Business owners sign in with an emailed code and edit their own listing.
 * The portal server checks every request, so this page only shows what the
 * signed-in person is allowed to see. */
(function () {
  'use strict';
  var root = document.querySelector('[data-portal]');
  if (!root) return;

  var TOKEN_KEY = 'hn-portal-token';
  var DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  var api = '', contact = '', token = localStorage.getItem(TOKEN_KEY) || '';
  var me = null, biz = null, version = null, dirty = false, pendingEmail = '';
  var allBusinesses = null;

  // ---------- small helpers ----------
  function $(sel, el) { return (el || root).querySelector(sel); }
  function $$(sel, el) { return Array.prototype.slice.call((el || root).querySelectorAll(sel)); }
  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') el.textContent = attrs[k];
      else if (k === 'on') Object.keys(attrs.on).forEach(function (ev) { el.addEventListener(ev, attrs.on[ev]); });
      else if (attrs[k] !== false && attrs[k] != null) el.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return el;
  }
  function show(name) {
    $$('[data-view]').forEach(function (v) { v.hidden = v.getAttribute('data-view') !== name; });
    error('');
    window.scrollTo(0, 0);
  }
  function error(msg) { var e = $('[data-error]'); e.textContent = msg || ''; e.hidden = !msg; }
  function status(msg) { $('[data-status]').textContent = msg || ''; }
  function setEmail(email) { $$('[data-email]').forEach(function (e) { e.textContent = email; }); }

  function call(method, path, body, opts) {
    opts = opts || {};
    var headers = {};
    if (token) headers.authorization = 'Bearer ' + token;
    var init = { method: method, headers: headers };
    if (opts.raw) { init.body = opts.raw; headers['content-type'] = opts.type; }
    else if (body !== undefined) { init.body = JSON.stringify(body); headers['content-type'] = 'application/json'; }
    return fetch(api + path, init).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.status === 401 && token && path.indexOf('/auth/') !== 0) { signOutLocal(); show('email'); }
        if (!res.ok) { var err = new Error(data.error || 'Something went wrong. Please try again.'); err.status = res.status; throw err; }
        return data;
      });
    }, function () { throw new Error("Couldn't reach the portal. Check your connection and try again."); });
  }
  function signOutLocal() { token = ''; me = null; localStorage.removeItem(TOKEN_KEY); }

  // ---------- start ----------
  fetch('/data/portal.json', { cache: 'no-store' }).then(function (r) { return r.json(); }).catch(function () { return {}; }).then(function (cfg) {
    api = String(cfg.api_url || '').replace(/\/+$/, '');
    contact = cfg.contact_email || '';
    var c = $('[data-contact]');
    if (contact) c.appendChild(h('span', {}, ['Contact ', h('a', { href: 'mailto:' + contact, text: contact }), " if you think this is a mistake or you'd like to upgrade."]));
    else c.appendChild(h('span', {}, ['See ', h('a', { href: '/advertise/', text: 'Advertise with Here News' }), ' for plans that include editing your own listing.']));
    if (!api) return show('soon');
    if (token) loadMe(); else show('email');
  });

  window.addEventListener('beforeunload', function (e) { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

  // ---------- sign-in ----------
  $('[data-view="email"]').addEventListener('submit', function (e) {
    e.preventDefault();
    var email = this.email.value.trim(), btn = this.querySelector('button');
    btn.disabled = true;
    call('POST', '/auth/start', { email: email }).then(function () {
      pendingEmail = email; setEmail(email); show('code'); $('#portal-code').focus();
    }, function (err) { error(err.message); }).then(function () { btn.disabled = false; });
  });
  $('[data-view="code"]').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = this.querySelector('button[type=submit]');
    btn.disabled = true;
    call('POST', '/auth/verify', { email: pendingEmail, code: this.code.value.trim() }).then(function (data) {
      token = data.token; localStorage.setItem(TOKEN_KEY, token); loadMe();
    }, function (err) { error(err.message); }).then(function () { btn.disabled = false; });
  });

  root.addEventListener('click', function (e) {
    var a = e.target.closest('[data-action]');
    if (!a) return;
    var act = a.getAttribute('data-action');
    if (act === 'restart') { show('email'); }
    else if (act === 'logout') { e.preventDefault(); if (dirty && !confirm('You have unsaved changes. Sign out anyway?')) return; call('POST', '/auth/logout').catch(function () {}); signOutLocal(); dirty = false; show('email'); }
    else if (act === 'back') { e.preventDefault(); if (dirty && !confirm('You have unsaved changes. Leave anyway?')) return; dirty = false; home(); }
    else if (act === 'add-hours') { addHoursRow({ days: [], open: '09:00', close: '17:00' }); markDirty(); }
    else if (act === 'add-section') { addSection({ section: '', items: [{}] }); markDirty(); }
  });

  function loadMe() {
    show('loading');
    call('GET', '/me').then(function (data) { me = data; setEmail(data.email); home(); }, function (err) {
      if (err.status !== 401) { show('email'); error(err.message); }
    });
  }

  function home() {
    if (me.admin) return staffHome();
    var ok = me.businesses.filter(function (b) { return b.allowed; });
    if (!ok.length) return show('none');
    if (ok.length === 1) return openBusiness(ok[0].slug);
    var ul = $('[data-pick]'); ul.textContent = '';
    ok.forEach(function (b) {
      ul.appendChild(h('li', {}, [h('button', { type: 'button', class: 'btn', text: b.title, on: { click: function () { openBusiness(b.slug); } } })]));
    });
    show('pick');
  }

  // ---------- staff ----------
  function loadAllBusinesses() {
    if (allBusinesses) return Promise.resolve(allBusinesses);
    return fetch('/data/businesses.json').then(function (r) { return r.json(); }).then(function (list) {
      allBusinesses = list.map(function (b) {
        return {
          slug: b.id, title: b.name, type: b.type || '', location: b.location || '',
          hay: norm([b.name, b.name_ar, b.type, b.location, b.address, (b.tags || []).join(' ')].join(' '))
        };
      }).sort(function (a, b) { return a.title.localeCompare(b.title); });
      return allBusinesses;
    });
  }
  function titleOf(slug) {
    var b = (allBusinesses || []).filter(function (x) { return x.slug === slug; })[0];
    return b ? b.title : slug;
  }
  function norm(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }

  // A search box that lists matching businesses as you type.
  function picker(el, list, onPick) {
    var input = $('input[type=search]', el), ul = $('ul', el), hidden = $('input[type=hidden]', el);
    var shown = [], active = -1;
    ul.hidden = true;
    function highlight() { $$('li', ul).forEach(function (li, i) { li.classList.toggle('is-active', i === active); }); }
    function choose(i) { var b = shown[i]; if (!b) return; ul.hidden = true; onPick(b); }
    function render() {
      if (hidden) hidden.value = '';
      var q = norm(input.value).trim();
      ul.textContent = ''; active = -1;
      if (!q) { shown = []; ul.hidden = true; return; }
      var words = q.split(/\s+/);
      shown = list.filter(function (b) { return words.every(function (w) { return b.hay.indexOf(w) >= 0; }); }).slice(0, 8);
      if (!shown.length) ul.appendChild(h('li', { class: 'small portal-picker-none', text: 'No business matches “' + input.value.trim() + '”.' }));
      shown.forEach(function (b, i) {
        ul.appendChild(h('li', { role: 'option', class: 'portal-picker-item', on: {
          mousedown: function (e) { e.preventDefault(); },
          click: function () { choose(i); }
        } }, [h('strong', { text: b.title }), h('span', { class: 'small', text: [b.type, b.location].filter(Boolean).join(' · ') })]));
      });
      if (shown.length) { active = 0; highlight(); }
      ul.hidden = false;
    }
    input.addEventListener('input', render);
    input.addEventListener('focus', function () { if (input.value && !(hidden && hidden.value)) render(); });
    input.addEventListener('blur', function () { setTimeout(function () { ul.hidden = true; }, 150); });
    input.addEventListener('keydown', function (e) {
      if (ul.hidden || !shown.length) { if (e.key === 'Enter' && !(hidden && hidden.value)) e.preventDefault(); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(shown.length - 1, active + 1); highlight(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); highlight(); }
      else if (e.key === 'Enter') { e.preventDefault(); choose(active); }
      else if (e.key === 'Escape') { ul.hidden = true; }
    });
    return {
      set: function (b) { input.value = b ? b.title : ''; if (hidden) hidden.value = b ? b.slug : ''; ul.hidden = true; }
    };
  }
  var editPicker = null, ownerPicker = null;
  function staffHome() {
    show('staff');
    loadAllBusinesses().then(function (list) {
      if (!editPicker) {
        editPicker = picker($('[data-picker="edit"]'), list, function (b) { editPicker.set(null); openBusiness(b.slug); });
        ownerPicker = picker($('[data-picker="owner"]'), list, function (b) { ownerPicker.set(b); });
      }
      loadOwners();
    });
  }
  function loadOwners() {
    call('GET', '/admin/owners').then(function (data) {
      var tb = $('[data-owners]'); tb.textContent = '';
      var rows = 0;
      data.owners.forEach(function (o) {
        o.businesses.forEach(function (slug) {
          rows++;
          tb.appendChild(h('tr', {}, [
            h('td', { text: o.email }), h('td', { text: titleOf(slug) }),
            h('td', {}, [h('button', { type: 'button', class: 'btn', text: 'Remove', on: { click: function () {
              if (!confirm('Remove ' + o.email + "'s access to " + titleOf(slug) + '?')) return;
              call('DELETE', '/admin/owners', { email: o.email, slug: slug }).then(loadOwners, function (err) { error(err.message); });
            } } })])
          ]));
        });
      });
      if (!rows) tb.appendChild(h('tr', {}, [h('td', { colspan: '3', class: 'small', text: 'No business owners yet.' })]));
    }, function (err) { error(err.message); });
  }
  $('[data-owner-form]').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = this;
    if (!f.slug.value) { error('Search for the business and choose it from the list.'); return; }
    call('POST', '/admin/owners', { email: f.email.value.trim(), slug: f.slug.value }).then(function () {
      f.email.value = ''; ownerPicker.set(null); error(''); loadOwners();
    }, function (err) { error(err.message); });
  });

  // ---------- the editor ----------
  var form = $('[data-view="edit"]');
  var TEXT = ['description', 'body', 'hours', 'phone', 'address', 'website', 'booking_url', 'instagram', 'facebook', 'tiktok', 'youtube', 'x', 'linkedin', 'yelp'];

  function openBusiness(slug) {
    if (!slug) return;
    show('loading');
    call('GET', '/business/' + encodeURIComponent(slug)).then(function (data) {
      biz = data.business; version = data.version; fill(); dirty = false; status('');
      form.classList.remove('show-preview'); $$('[data-mode]').forEach(function (x) { x.setAttribute('aria-selected', String(x.getAttribute('data-mode') === 'edit')); });
      show('edit'); renderPreview();
    }, function (err) { show(me && me.admin ? 'staff' : 'none'); error(err.message); });
  }

  // Restaurants and cafés get a menu; other businesses use the same section
  // for flyers, weekly ads and coupon books.
  var LABELS = {
    food: {
      legend: 'Menu',
      intro: 'Type your menu, upload photos or PDFs of your printed menu, or both. Text in uploaded menus is read automatically so people can find your dishes when they search, in English or Arabic.',
      filesHeading: 'Menu photos or PDFs', upload: 'Upload menu', typedHeading: 'Typed menu', addSection: 'Add a menu section',
      sectionPh: 'Section name, e.g. Mains (optional)', namePh: 'Dish or product', pricePh: 'Price', descPh: 'Description (optional)',
      reading: 'Reading the menu… this can take a minute.',
      notFound: "We couldn't find menu text in this file. It will still be shown on your page.",
      cantRead: "We couldn't read this menu's text",
      addItems: function (n) { return 'Add these ' + n + ' items to my typed menu'; },
      added: 'Added. Check the typed menu below, then save.',
      limitsFiles: 'Menu files:', limitsTyped: 'Typed menu:', heading: 'Menu', button: 'Menu', fileWord: 'menu',
      pdf: 'PDF menu', page: 'Menu page', uploading: 'Uploading menu…',
      tooMany: 'You already have 10 menu files. Remove one to add another.',
      wait: 'Please wait until we finish reading your menu.'
    },
    offers: {
      legend: 'Flyers, weekly ads & coupons',
      intro: 'Upload your weekly ad, flyer, coupon book or the mailer you send out, as photos or PDFs. You can also type your current offers, or do both. Offers in uploaded files are read automatically so people can find them when they search, in English or Arabic. Replace them when they expire.',
      filesHeading: 'Flyers, weekly ads or coupon books (photos or PDFs)', upload: 'Upload a flyer or coupons', typedHeading: 'Typed offers', addSection: 'Add a group of offers',
      sectionPh: "Group name, e.g. This week's deals (optional)", namePh: 'Offer, e.g. Free estimate', pricePh: 'Price or discount', descPh: 'Details, e.g. valid until Jan 31 (optional)',
      reading: 'Reading the offers… this can take a minute.',
      notFound: "We couldn't find any offers in this file. It will still be shown on your page.",
      cantRead: "We couldn't read the offers in this file",
      addItems: function (n) { return 'Add these ' + n + ' offers to my typed offers'; },
      added: 'Added. Check the typed offers below, then save.',
      limitsFiles: 'Flyer and coupon files:', limitsTyped: 'Typed offers:', heading: 'Offers & coupons', button: 'Offers', fileWord: 'flyer',
      pdf: 'PDF flyer', page: 'Flyer page', uploading: 'Uploading…',
      tooMany: 'You already have 10 files here. Remove one to add another.',
      wait: 'Please wait until we finish reading your flyer.'
    }
  };
  var L = LABELS.food;

  function fill() {
    L = biz.food === false ? LABELS.offers : LABELS.food;
    $$('[data-l]').forEach(function (el) { var v = L[el.getAttribute('data-l')]; if (typeof v === 'string') el.textContent = v; });
    $('[data-biz-title]').textContent = biz.title;
    $('[data-biz-link]').href = '/businesses/' + biz.slug + '/';
    TEXT.forEach(function (k) { form.elements[k].value = biz[k] || ''; });
    form.elements.highlights.value = (biz.highlights || []).join('\n');
    var hw = $('[data-hours]'); hw.textContent = '';
    (biz.opening_hours || []).forEach(addHoursRow);
    ['logo', 'image'].forEach(function (k) { renderSingle(k); });
    renderGallery();
    renderMenuFiles();
    var mw = $('[data-menu]'); mw.textContent = '';
    (biz.menu || []).forEach(addSection);
  }

  function markDirty() { dirty = true; status('Unsaved changes'); schedulePreview(); }
  form.addEventListener('input', markDirty);

  // hours rows
  function addHoursRow(r) {
    var days = r.days || [];
    var row = h('div', { class: 'portal-hours-row' }, [
      h('div', { class: 'portal-days' }, DAYS.map(function (d) {
        return h('label', { class: 'portal-day' }, [h('input', { type: 'checkbox', value: d, checked: days.indexOf(d) >= 0 }), d]);
      })),
      h('label', {}, ['Opens ', h('input', { type: 'time', 'data-open': true, value: r.open || '09:00', required: true })]),
      h('label', {}, ['Closes ', h('input', { type: 'time', 'data-close': true, value: r.close || '17:00', required: true })]),
      h('button', { type: 'button', class: 'btn', text: 'Remove', on: { click: function () { row.remove(); markDirty(); } } })
    ]);
    $('[data-hours]').appendChild(row);
  }
  function readHours() {
    return $$('.portal-hours-row').map(function (row) {
      return {
        days: $$('input[type=checkbox]:checked', row).map(function (c) { return c.value; }),
        open: $('[data-open]', row).value, close: $('[data-close]', row).value
      };
    }).filter(function (r) { return r.days.length; });
  }

  // typed menu
  function addSection(sec) {
    var items = h('div', { class: 'portal-menu-items' });
    var box = h('div', { class: 'portal-menu-section' }, [
      h('div', { class: 'portal-row' }, [
        h('input', { 'data-section': true, placeholder: L.sectionPh, value: sec.section || '', maxlength: '80' }),
        h('label', { class: 'portal-valid' }, [h('span', { class: 'small', text: 'Valid until (optional)' }), h('input', { type: 'date', 'data-valid': true, value: sec.valid_until || '' })]),
        h('button', { type: 'button', class: 'btn', text: 'Remove section', on: { click: function () { if (confirm('Remove this whole section?')) { box.remove(); markDirty(); } } } })
      ]),
      items,
      h('button', { type: 'button', class: 'btn', text: 'Add an item', on: { click: function () { addItem(items, {}); markDirty(); } } })
    ]);
    (sec.items && sec.items.length ? sec.items : [{}]).forEach(function (it) { addItem(items, it); });
    $('[data-menu]').appendChild(box);
  }
  function addItem(wrap, it) {
    var row = h('div', { class: 'portal-menu-item' }, [
      h('input', { 'data-name': true, placeholder: L.namePh, value: it.name || '', maxlength: '120', 'aria-label': 'Name' }),
      h('input', { 'data-price': true, placeholder: L.pricePh, value: it.price || '', maxlength: '30', 'aria-label': 'Price' }),
      h('input', { 'data-desc': true, placeholder: L.descPh, value: it.description || '', maxlength: '300', 'aria-label': 'Description' }),
      h('button', { type: 'button', class: 'btn', text: '✕', title: 'Remove item', 'aria-label': 'Remove item', on: { click: function () { row.remove(); markDirty(); } } })
    ]);
    wrap.appendChild(row);
  }
  function readMenu() {
    return $$('.portal-menu-section').map(function (box) {
      return {
        section: $('[data-section]', box).value.trim(),
        valid_until: $('[data-valid]', box).value,
        items: $$('.portal-menu-item', box).map(function (r) {
          return { name: $('[data-name]', r).value.trim(), price: $('[data-price]', r).value.trim(), description: $('[data-desc]', r).value.trim() };
        }).filter(function (i) { return i.name; })
      };
    }).filter(function (s) { return s.items.length; });
  }

  // ---------- uploads ----------
  function isPdf(p) { return /\.pdf$/i.test(p); }

  // Shrinks photos before upload so they load fast on phones.
  function prepare(file, kind) {
    if (file.type === 'application/pdf') return Promise.resolve({ blob: file, type: file.type });
    var max = kind === 'logo' ? 800 : kind === 'menu' ? 2400 : 1800;
    return new Promise(function (resolve, reject) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        URL.revokeObjectURL(url);
        var scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        if (scale === 1 && file.size < 1.5 * 1024 * 1024) return resolve({ blob: file, type: file.type });
        var c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        var type = kind === 'logo' && file.type === 'image/png' ? 'image/png' : 'image/jpeg';
        c.toBlob(function (b) { b ? resolve({ blob: b, type: type }) : reject(new Error("Couldn't read that photo.")); }, type, 0.86);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("Couldn't read that photo. Try a JPG or PNG.")); };
      img.src = url;
    });
  }
  function uploadFile(file, kind) {
    return prepare(file, kind).then(function (p) {
      return call('POST', '/business/' + encodeURIComponent(biz.slug) + '/upload?kind=' + kind, undefined, { raw: p.blob, type: p.type });
    });
  }
  // Shows a just-uploaded file before the site has rebuilt.
  var previews = {};
  function srcFor(path) { return previews[path] || path; }
  // A file uploaded a moment ago isn't on the site until it rebuilds.
  function thumb(path, alt) {
    var img = h('img', { src: srcFor(path), alt: alt || '' });
    img.addEventListener('error', function () {
      img.replaceWith(h('span', { class: 'portal-pending small', text: 'Uploaded ✓ Preview appears once your page updates.' }));
    });
    return img;
  }
  function rememberPreview(path, file) { if (file.type !== 'application/pdf') previews[path] = URL.createObjectURL(file); }

  function renderSingle(k) {
    var box = $('[data-single="' + k + '"]'), holder = $('[data-thumb]', box);
    holder.textContent = '';
    if (biz[k]) holder.appendChild(thumb(biz[k]));
    else holder.appendChild(h('span', { class: 'small', text: 'None yet' }));
    $('[data-remove]', box).hidden = !biz[k];
  }
  ['logo', 'image'].forEach(function (k) {
    var box = $('[data-single="' + k + '"]');
    $('input[type=file]', box).addEventListener('change', function () {
      var file = this.files[0], input = this;
      if (!file) return;
      status('Uploading…');
      uploadFile(file, k).then(function (res) {
        rememberPreview(res.path, file); biz[k] = res.path; renderSingle(k); markDirty(); status('Uploaded. Save changes to put it on your page.');
      }, function (err) { status(''); error(err.message); }).then(function () { input.value = ''; });
    });
    $('[data-remove]', box).addEventListener('click', function () { biz[k] = ''; renderSingle(k); markDirty(); });
  });

  function renderGallery() {
    var g = $('[data-gallery]'); g.textContent = '';
    (biz.gallery || []).forEach(function (p, i) {
      g.appendChild(h('div', { class: 'portal-thumb' }, [
        thumb(p),
        h('button', { type: 'button', class: 'btn', text: 'Remove', on: { click: function () { biz.gallery.splice(i, 1); renderGallery(); markDirty(); } } })
      ]));
    });
  }
  $('[data-gallery-input]').addEventListener('change', function () {
    var files = Array.prototype.slice.call(this.files), input = this;
    biz.gallery = biz.gallery || [];
    files = files.slice(0, Math.max(0, 12 - biz.gallery.length));
    if (!files.length) { error('You already have 12 photos. Remove one to add another.'); input.value = ''; return; }
    var n = 0;
    status('Uploading 1 of ' + files.length + '…');
    files.reduce(function (p, file) {
      return p.then(function () {
        return uploadFile(file, 'gallery').then(function (res) {
          rememberPreview(res.path, file); biz.gallery.push(res.path); renderGallery(); markDirty();
          n++; if (n < files.length) status('Uploading ' + (n + 1) + ' of ' + files.length + '…');
        });
      });
    }, Promise.resolve()).then(function () { status('Uploaded. Save changes to put them on your page.'); }, function (err) { status(''); error(err.message); })
      .then(function () { input.value = ''; });
  });

  // menu files + reading their text
  function scanFor(file) { return (biz.menu_scans || []).filter(function (s) { return s.file === file; })[0]; }
  function renderMenuFiles() {
    var w = $('[data-menu-files]'); w.textContent = '';
    (biz.menu_files || []).forEach(function (p, i) {
      var scan = scanFor(p);
      var info = h('div', { class: 'portal-menu-file-info' });
      if (scan && scan.reading) info.appendChild(h('p', { class: 'small', text: L.reading }));
      else if (scan && scan.failed) info.appendChild(h('p', { class: 'small', text: scan.failed }));
      else if (scan && scan.text) {
        var count = scan.items || (scan.text.split('\n').filter(Boolean).length);
        info.appendChild(h('p', { class: 'small', text: 'Text read for search ✓' }));
        if (scan.sections && scan.sections.length) {
          info.appendChild(h('button', { type: 'button', class: 'btn', text: L.addItems(count), on: { click: function () {
            scan.sections.forEach(function (s) { addSection({ section: s.section, items: s.items }); });
            markDirty(); status(L.added);
            $('[data-menu]').lastElementChild && $('[data-menu]').lastElementChild.scrollIntoView({ behavior: 'smooth', block: 'center' });
          } } }));
        }
        var details = h('details', {}, [h('summary', { text: 'Show the text we read' }), h('pre', { text: scan.text })]);
        info.appendChild(details);
      }
      w.appendChild(h('div', { class: 'portal-menu-file' }, [
        isPdf(p) ? h('a', { class: 'portal-pdf', href: srcFor(p), target: '_blank', rel: 'noopener', text: L.pdf }) : thumb(p, L.page),
        info,
        h('button', { type: 'button', class: 'btn', text: 'Remove', on: { click: function () {
          biz.menu_files.splice(i, 1);
          biz.menu_scans = (biz.menu_scans || []).filter(function (s) { return s.file !== p; });
          renderMenuFiles(); markDirty();
        } } })
      ]));
    });
  }
  $('[data-menu-input]').addEventListener('change', function () {
    var files = Array.prototype.slice.call(this.files), input = this;
    biz.menu_files = biz.menu_files || []; biz.menu_scans = biz.menu_scans || [];
    files = files.slice(0, Math.max(0, 10 - biz.menu_files.length));
    if (!files.length) { error(L.tooMany); input.value = ''; return; }
    status(L.uploading);
    files.reduce(function (p, file) {
      return p.then(function () {
        return uploadFile(file, 'menu').then(function (res) {
          rememberPreview(res.path, file);
          biz.menu_files.push(res.path);
          var scan = { file: res.path, reading: true };
          biz.menu_scans.push(scan); renderMenuFiles(); markDirty();
          readMenuText(scan);
        });
      });
    }, Promise.resolve()).then(function () { status('Uploaded. Save changes to put it on your page.'); }, function (err) { status(''); error(err.message); })
      .then(function () { input.value = ''; });
  });
  function readMenuText(scan) {
    call('POST', '/business/' + encodeURIComponent(biz.slug) + '/read-menu', { file: scan.file }).then(function (res) {
      delete scan.reading;
      if (!res.is_menu) { scan.failed = L.notFound; }
      else {
        scan.text = res.text; scan.text_ar = res.text_ar; scan.sections = res.sections;
        scan.items = res.sections.reduce(function (n, s) { return n + s.items.length; }, 0);
      }
      renderMenuFiles(); markDirty();
    }, function (err) {
      delete scan.reading; scan.failed = L.cantRead + ' (' + err.message + ') It will still be shown on your page.';
      renderMenuFiles();
    });
  }

  function collect() {
    var changes = {};
    TEXT.forEach(function (k) { changes[k] = form.elements[k].value; });
    changes.highlights = form.elements.highlights.value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
    changes.opening_hours = readHours();
    changes.logo = biz.logo || ''; changes.image = biz.image || '';
    changes.gallery = biz.gallery || [];
    changes.menu_files = biz.menu_files || [];
    changes.menu_scans = (biz.menu_scans || []).filter(function (s) { return s.text; }).map(function (s) { return { file: s.file, text: s.text, text_ar: s.text_ar || '' }; });
    changes.menu = readMenu();
    return changes;
  }

  // ---------- preview ----------
  // Builds the directory card and the business page the same way the site's
  // templates do (templates/business-card.njk and business-pages.njk), from
  // what's in the form right now.
  var TIER_LABELS = { featured: 'Featured Partner', sponsor: 'Partner' };
  var SOCIALS = [
    ['instagram', 'Instagram', '<rect x="3.2" y="3.2" width="17.6" height="17.6" rx="5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="17.4" cy="6.6" r="1.25"/>'],
    ['facebook', 'Facebook', '<path d="M13.6 21v-7.4h2.5l.4-3h-2.9V8.8c0-.9.3-1.4 1.5-1.4h1.5V4.7c-.3 0-1.2-.1-2.2-.1-2.2 0-3.7 1.3-3.7 3.8v2.2H8.2v3h2.5V21z"/>'],
    ['tiktok', 'TikTok', '<path d="M16.4 3c.3 2 1.6 3.4 3.6 3.6v2.9c-1.3 0-2.5-.4-3.6-1.1v6.1A5.6 5.6 0 1 1 10.8 9v3a2.7 2.7 0 1 0 2.7 2.6V3z"/>'],
    ['youtube', 'YouTube', '<path fill-rule="evenodd" d="M21.6 7.2a2.8 2.8 0 0 0-2-2C17.9 4.8 12 4.8 12 4.8s-5.9 0-7.6.4a2.8 2.8 0 0 0-2 2C2 8.9 2 12 2 12s0 3.1.4 4.8a2.8 2.8 0 0 0 2 2c1.7.4 7.6.4 7.6.4s5.9 0 7.6-.4a2.8 2.8 0 0 0 2-2c.4-1.7.4-4.8.4-4.8s0-3.1-.4-4.8zM10 15.2V8.8l5.3 3.2z"/>'],
    ['x', 'X', '<path d="M4 4h4.7l3.9 5.4L17.3 4h2.6l-6.1 7.1L20.4 20h-4.7l-4.2-5.8L6.5 20H3.9l6.4-7.5z"/>'],
    ['linkedin', 'LinkedIn', '<path fill-rule="evenodd" d="M4.5 3h15A1.5 1.5 0 0 1 21 4.5v15a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 19.5v-15A1.5 1.5 0 0 1 4.5 3zM6.8 10v7.5h2.5V10zM8 6a1.45 1.45 0 1 0 0 2.9A1.45 1.45 0 0 0 8 6zm3.2 4v7.5h2.5v-3.9c0-1.1.5-1.8 1.4-1.8s1.3.6 1.3 1.8v3.9h2.5v-4.6c0-2.2-1.2-3.1-2.8-3.1-1.1 0-1.9.5-2.3 1.2V10z"/>'],
    ['yelp', 'Yelp', '<path d="M12 3.2l2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>']
  ];
  function time12(v) {
    var m = /^(\d{1,2}):(\d{2})/.exec(String(v || ''));
    if (!m) return v || '';
    var hr = Number(m[1]) % 24, min = m[2];
    return (hr === 0 ? 12 : hr > 12 ? hr - 12 : hr) + (min === '00' ? '' : ':' + min) + '\u00a0' + (hr < 12 ? 'AM' : 'PM');
  }
  function offerActive(o) {
    if (!o || !o.title) return false;
    var t = o.valid_until ? Date.parse(o.valid_until) : NaN;
    return isNaN(t) || t > Date.now();
  }
  function openBadge(hours) {
    var S = window.HereDirSearch, badge = h('span', { class: 'chip-sm open-badge' });
    if (!S || !hours.length) { badge.hidden = true; return badge; }
    var now = S.localNow(), open = S.openAt(hours, now.day, now.min);
    badge.textContent = open ? 'Open now' : 'Closed now';
    if (open) badge.classList.add('is-open');
    return badge;
  }
  function chipsRow(cls, hours, price, chips) {
    var p = h('p', { class: cls }, [openBadge(hours)]);
    if (price) p.appendChild(h('span', { class: 'chip-sm', text: '$'.repeat(Number(price) || 0) }));
    chips.forEach(function (c) { p.appendChild(h('span', { class: 'chip-sm', text: c })); });
    return p;
  }
  function metaLine(cls, d) {
    var p = h('p', { class: cls });
    if (TIER_LABELS[biz.tier]) p.appendChild(h('span', { class: 'partner-badge', text: TIER_LABELS[biz.tier] }));
    p.appendChild(document.createTextNode((biz.business_type || '') + (d.location ? ' · ' + d.location : '')));
    return p;
  }
  function previewData() {
    var c = collect(), d = biz.display || {};
    c.title = biz.title; c.display = d;
    // Like the site: a section stops showing the day after its "Valid until" date.
    c.menu = (c.menu || []).filter(function (sec) { var t = sec.valid_until ? Date.parse(sec.valid_until) : NaN; return isNaN(t) || t + 864e5 > Date.now(); });
    return c;
  }
  // Deals as the site shows them (assets/menu-book.js): label on the card, codes on the page.
  function dealsFor(c, d) {
    var MB = window.HereMenuBook;
    if (!MB || !MB.deals) return offerActive(d.offer) ? [{ kind: 'reader', label: 'Offer', title: d.offer.title, code: d.offer.code || '', terms: d.offer.terms || '', valid_until: d.offer.valid_until || '' }] : [];
    return MB.sortDeals(MB.deals(d.offer, c.menu, biz.food !== false));
  }
  function dealLine(dl) {
    if (!dl.length) return null;
    return h('p', { class: 'business-deal' }, [h('span', { class: 'deal-badge', text: dl[0].label }),
      h('span', { class: 'deal-text' }, [dl[0].title, dl.length > 1 ? h('span', { class: 'deal-more', text: ' +' + (dl.length - 1) + ' more' }) : null])]);
  }
  function renderCard(c) {
    var d = c.display, thumbSrc = c.logo || c.image;
    var head = h('div', { class: 'business-card-head' }, [
      thumbSrc ? h('img', { class: 'business-logo' + (c.logo ? '' : ' business-thumb'), src: srcFor(thumbSrc), alt: '' }) : null,
      h('div', {}, [metaLine('small business-meta', d), h('h2', {}, [h('a', { href: '#', text: c.title })])])
    ]);
    var chips = (d.vibes || []).concat(d.amenities || [], c.highlights).slice(0, 4);
    return h('article', { class: 'card business-card' + (TIER_LABELS[biz.tier] ? ' is-partner' : '') }, [
      head,
      c.description ? h('p', { class: 'business-desc', text: c.description }) : null,
      chipsRow('business-chips', c.opening_hours, d.price_level, chips),
      dealLine(dealsFor(c, d)),
      h('a', { class: 'publication-read', href: '#', text: 'View business →' })
    ]);
  }
  // The menu book, as the business page shows it (assets/menu-book.js). In the
  // preview it's shown open, inside the page, rather than over the screen.
  function fmtDay(v) { return new Date(v).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }); }
  function codeOf(it) { var MB = window.HereMenuBook; return MB && MB.findCode ? MB.findCode([it.name, it.description].filter(Boolean).join(' ')) : ''; }
  function renderMenuBook(c, d) {
    var food = biz.food !== false, book = window.HereMenuBook ? window.HereMenuBook.pack(c.menu, food) : { coupons: [], pages: c.menu.map(function (s) { return { title: s.section || L.heading, sections: [s] }; }), series: '' };
    var files = c.menu_files, pageCount = book.pages.length + (files.length ? 1 : 0), printed = 'Printed ' + L.fileWord;
    var coupons = [];
    if (offerActive(d.offer)) coupons.push(h('div', { class: 'menu-coupon is-reader' }, [
      h('p', { class: 'menu-coupon-label', text: 'Here News reader offer' }),
      h('p', { class: 'menu-coupon-title', text: d.offer.title }),
      d.offer.code ? h('p', { class: 'menu-coupon-code' }, [h('span', { text: d.offer.code })]) : null,
      d.offer.terms ? h('p', { class: 'menu-coupon-small', text: d.offer.terms }) : null
    ]));
    book.coupons.forEach(function (sec) {
      sec.items.forEach(function (it) {
        coupons.push(h('div', { class: 'menu-coupon' }, [
          h('p', { class: 'menu-coupon-label', text: sec.section }),
          h('p', { class: 'menu-coupon-title', text: it.name }),
          it.price ? h('p', { class: 'menu-coupon-price', text: it.price }) : null,
          it.description ? h('p', { class: 'menu-coupon-small', text: it.description }) : null,
          codeOf(it) ? h('p', { class: 'menu-coupon-code' }, [h('span', { text: codeOf(it) })]) : null,
          sec.valid_until ? h('p', { class: 'menu-coupon-small', text: 'Valid until ' + fmtDay(sec.valid_until) }) : null
        ]));
      });
    });
    var pages = book.pages.map(function (pg) {
      return h('section', { class: 'menu-page', 'data-menu-page': true, 'data-title': pg.title }, pg.sections.map(function (sec) {
        return h('div', { class: 'menu-section' }, [
          sec.section ? h('h3', { text: sec.section }) : null,
          sec.valid_until ? h('p', { class: 'menu-valid', text: 'Valid until ' + fmtDay(sec.valid_until) }) : null,
          h('ul', { class: 'menu-items' }, sec.items.map(function (it) {
            return h('li', {}, [
              h('span', { class: 'menu-item-name', text: it.name }),
              it.price ? h('span', { class: 'menu-item-price', text: it.price }) : null,
              it.description ? h('span', { class: 'menu-item-desc', text: it.description }) : null
            ]);
          }))
        ]);
      }));
    });
    if (files.length) pages.push(h('section', { class: 'menu-page', 'data-menu-page': true, 'data-title': printed }, [
      h('h3', { text: printed }),
      h('div', { class: 'menu-files' }, files.map(function (f, i) {
        return isPdf(f)
          ? h('a', { class: 'btn', href: '#', text: 'View ' + L.fileWord + ' (PDF)' + (files.length > 1 ? ' ' + (i + 1) : '') })
          : h('a', { class: 'menu-file-thumb', href: '#' }, [thumb(f, L.page + ' ' + (i + 1))]);
      }))
    ]));
    var tabs = book.pages.map(function (pg, i) { return h('button', { type: 'button', 'data-menu-go': String(i), text: pg.title }); });
    if (files.length) tabs.push(h('button', { type: 'button', 'data-menu-go': String(book.pages.length), text: printed }));
    var el = h('div', { class: 'menu-book is-inline', 'data-preview-menu': true }, [h('div', { class: 'menu-book-card' + (pageCount ? '' : ' is-coupons-only') }, [
      h('header', { class: 'menu-book-top' }, [h('div', {}, [
        h('p', { class: 'menu-book-kicker', text: c.title }),
        h('h2', { text: L.heading }),
        book.series ? h('p', { class: 'menu-book-series', text: book.series }) : null
      ])]),
      coupons.length ? h('div', { class: 'menu-coupons' }, coupons) : null,
      pageCount > 1 ? h('nav', { class: 'menu-book-tabs' }, tabs) : null,
      pageCount ? h('div', { class: 'menu-book-pages', 'data-menu-pages': true }, pages) : null,
      pageCount > 1 ? h('footer', { class: 'menu-book-nav' }, [
        h('button', { type: 'button', class: 'menu-flip', 'data-menu-prev': true }, ['← ', h('span')]),
        h('p', { class: 'menu-book-count', 'data-menu-count': true }),
        h('button', { type: 'button', class: 'menu-flip', 'data-menu-next': true }, [h('span'), ' →'])
      ]) : null
    ])]);
    if (window.HereMenuBook) setTimeout(function () { window.HereMenuBook.init(el, { inline: true }); }, 0);
    return el;
  }
  function renderPage(c) {
    var d = c.display, kids = [];
    kids.push(h('p', { class: 'article-back' }, [h('a', { href: '#', text: '← Local businesses' })]));
    kids.push(h('div', { class: 'business-header' }, [
      c.logo ? h('img', { class: 'business-logo business-logo-lg', src: srcFor(c.logo), alt: c.title + ' logo' }) : null,
      h('div', {}, [metaLine('small article-meta', d), h('h1', { text: c.title })])
    ]));
    if (c.description) kids.push(h('p', { class: 'article-subtitle', text: c.description }));
    kids.push(chipsRow('business-chips business-chips-lg', c.opening_hours, d.price_level, (d.vibes || []).concat(d.activities || [], d.amenities || [])));
    var socials = SOCIALS.filter(function (x) { return c[x[0]]; });
    if (socials.length) {
      var sp = h('p', { class: 'business-socials' });
      socials.forEach(function (x) {
        var a = h('a', { class: 'social-icon', href: '#', title: x[1], 'aria-label': x[1] });
        a.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">' + x[2] + '</svg>';
        sp.appendChild(a);
      });
      kids.push(sp);
    }
    var hasMenu = c.menu.length || c.menu_files.length;
    kids.push(h('div', { class: 'btn-row business-actions' }, [
      c.phone ? h('a', { class: 'btn primary', href: '#', text: 'Call ' + c.phone }) : null,
      c.address ? h('a', { class: 'btn', href: '#', text: 'Directions' }) : null,
      c.website ? h('a', { class: 'btn', href: '#', text: 'Website' }) : null,
      hasMenu ? h('a', { class: 'btn', href: '#', 'data-jump': 'menu', text: L.button }) : null,
      c.booking_url ? h('a', { class: 'btn', href: '#', text: 'Book / Order' }) : null
    ]));
    var dl = dealsFor(c, d);
    if (dl.length) {
      kids.push(h('section', { class: 'business-deals' }, [
        h('h2', { class: 'small-heading', text: 'Deals & promo codes' }),
        h('div', { class: 'deal-list' }, dl.slice(0, 3).map(function (x) {
          return h('div', { class: 'deal-item' + (x.kind === 'reader' ? ' is-reader' : '') }, [
            h('p', { class: 'deal-top' }, [h('span', { class: 'deal-badge', text: x.label }),
              x.kind === 'reader' ? h('span', { class: 'deal-kind', text: (TIER_LABELS[biz.tier] ? 'Partner offer' : 'Reader offer') + ' · Here News readers' }) : null]),
            h('h3', { text: x.title }),
            x.code ? h('p', { class: 'offer-code-row' }, [h('span', { class: 'offer-code-label', text: 'Promo code' }), h('span', { class: 'offer-code', text: x.code })]) : null,
            x.terms && x.kind !== 'sale' ? h('p', { class: 'small', text: x.terms }) : null,
            x.valid_until ? h('p', { class: 'small deal-until', text: 'Valid until ' + fmtDay(x.valid_until) }) : null
          ]);
        })),
        dl.length > 3 ? h('p', { class: 'deal-all' }, [h('a', { class: 'btn', href: '#', 'data-jump': 'menu', text: 'See all ' + dl.length + ' deals' })]) : null
      ]));
    }
    if (c.image) kids.push(h('figure', { class: 'publication-cover-wrapper cover-large' }, [h('img', { class: 'publication-cover', src: srcFor(c.image), alt: c.title })]));
    if (c.highlights.length) kids.push(h('section', { class: 'business-highlights' }, [
      h('h2', { class: 'small-heading', text: 'What they offer' }),
      h('ul', {}, c.highlights.map(function (x) { return h('li', { text: x }); }))
    ]));
    if (hasMenu) kids.push(renderMenuBook(c, d));
    if (c.gallery.length) kids.push(h('section', { class: 'business-gallery' }, [
      h('h2', { class: 'small-heading', text: 'Photos' }),
      h('div', { class: 'gallery-grid' }, c.gallery.map(function (g) { return h('a', { href: '#' }, [thumb(g, c.title + ' photo')]); }))
    ]));
    var det = [];
    if (c.address) det.push(h('div', {}, [h('h2', { class: 'small-heading', text: 'Address' }), h('p', { text: c.address })]));
    if (d.service_area) det.push(h('div', {}, [h('h2', { class: 'small-heading', text: 'Area served' }), h('p', { text: d.service_area })]));
    if ((d.languages || []).length) det.push(h('div', {}, [h('h2', { class: 'small-heading', text: 'Languages spoken' }), h('p', { text: d.languages.join(', ') })]));
    kids.push(h('div', { class: 'business-details' }, det));
    var note = c.hours.split(/\n+/).map(function (x) { return x.trim(); }).filter(Boolean);
    if (c.opening_hours.length || note.length) {
      var sec = h('section', { class: 'business-hours' }, [h('h2', { class: 'small-heading', text: 'Hours' })]);
      if (c.opening_hours.length) {
        var S = window.HereDirSearch, today = S ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][S.localNow().day] : '';
        sec.appendChild(h('table', { class: 'hours-table' }, DAYS.map(function (day) {
          var spans = c.opening_hours.filter(function (r) { return r.days.indexOf(day) >= 0; }).map(function (r) { return time12(r.open) + '–' + time12(r.close); });
          return h('tr', { class: day === today ? 'today' : null }, [h('th', { scope: 'row', text: day }), h('td', { text: spans.length ? spans.join(', ') : 'Closed' })]);
        })));
      }
      note.forEach(function (x) { sec.appendChild(h('p', { class: 'small', text: x })); });
      kids.push(sec);
    }
    if (c.body.trim()) {
      kids.push(h('div', { class: 'publication-body' }, c.body.trim().split(/\n\s*\n/).map(function (para) {
        var pEl = h('p');
        para.split('\n').forEach(function (line, i) { if (i) pEl.appendChild(h('br')); pEl.appendChild(document.createTextNode(line)); });
        return pEl;
      })));
    }
    if (TIER_LABELS[biz.tier]) kids.push(h('p', { class: 'small directory-note', text: c.title + " is a Here News partner and supports our local journalism. Partners don't influence our reporting." }));
    return h('article', { class: 'publication-article business-page' }, kids);
  }
  // The preview sits next to the form and follows every change.
  var previewTimer = null;
  function renderPreview() {
    if (!biz) return;
    var c = previewData();
    var cardBox = $('[data-preview-card]'), pageBox = $('[data-preview-page]');
    cardBox.textContent = ''; cardBox.appendChild(renderCard(c));
    pageBox.textContent = ''; pageBox.appendChild(renderPage(c));
    $('[data-preview-note]').textContent = dirty ? '· your changes aren\'t on the site until you save' : '· as it looks on the site now';
    fitPage();
  }
  function schedulePreview() { clearTimeout(previewTimer); previewTimer = setTimeout(renderPreview, 120); }
  // On a wide screen the page is shown at computer size, scaled down to fit
  // the preview column. On a phone it's shown at phone size.
  var PAGE_WIDTH = 760;
  function fitPage() {
    var frame = $('[data-preview-frame]'), inner = $('[data-preview-page]');
    if (!frame || !frame.clientWidth) return;
    if (window.innerWidth >= 1100) {
      var scale = Math.min(1, frame.clientWidth / PAGE_WIDTH);
      inner.style.width = PAGE_WIDTH + 'px';
      inner.style.transform = 'scale(' + scale + ')';
      frame.style.height = Math.ceil(inner.offsetHeight * scale) + 'px';
    } else {
      inner.style.width = ''; inner.style.transform = ''; frame.style.height = '';
    }
  }
  window.addEventListener('resize', fitPage);
  // Images load after the page is built, which changes its height.
  $('[data-preview-page]').addEventListener('load', fitPage, true);
  form.addEventListener('input', schedulePreview);
  form.addEventListener('change', schedulePreview);
  // Links in the preview don't go anywhere, except "Menu"/"Offers", which scrolls to that section.
  $('.portal-live').addEventListener('click', function (e) {
    var a = e.target.closest('a');
    if (!a) return;
    e.preventDefault();
    if (a.getAttribute('data-jump') === 'menu') { var m = $('[data-preview-menu]'); if (m) m.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  });
  // Phones and small screens: switch between the form and the preview.
  $$('[data-mode]').forEach(function (b) {
    b.addEventListener('click', function () {
      var mode = b.getAttribute('data-mode');
      form.classList.toggle('show-preview', mode === 'preview');
      $$('[data-mode]').forEach(function (x) { x.setAttribute('aria-selected', String(x === b)); });
      if (mode === 'preview') renderPreview();
      window.scrollTo(0, 0);
    });
  });

  // ---------- save ----------
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if ((biz.menu_scans || []).some(function (s) { return s.reading; })) { error(L.wait); return; }
    var changes = collect();
    var btn = $('[data-save]');
    btn.disabled = true; status('Saving…'); error('');
    call('PUT', '/business/' + encodeURIComponent(biz.slug), { changes: changes, version: version }).then(function (res) {
      version = res.version || version;
      if (res.business) {
        var keepScans = biz.menu_scans || [];
        biz = res.business;
        biz.menu_scans = (biz.menu_scans || []).map(function (s) { var old = keepScans.filter(function (k) { return k.file === s.file; })[0]; return old && old.sections ? Object.assign({}, s, { sections: old.sections, items: old.items }) : s; });
      }
      dirty = false; renderPreview();
      status(res.unchanged ? 'Nothing to save.' : 'Saved ✓ Your page will show the changes in about two minutes.');
    }, function (err) {
      status(''); error(err.message);
    }).then(function () { btn.disabled = false; });
  });
})();
