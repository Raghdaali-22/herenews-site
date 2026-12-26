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
      biz = data.business; version = data.version; fill(); dirty = false; status(''); show('edit');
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
      pdf: 'PDF flyer', page: 'Flyer page', uploading: 'Uploading…',
      tooMany: 'You already have 10 files here. Remove one to add another.',
      wait: 'Please wait until we finish reading your flyer.'
    }
  };
  var L = LABELS.food;

  function fill() {
    L = biz.food === false ? LABELS.offers : LABELS.food;
    $$('[data-l]').forEach(function (el) { el.textContent = L[el.getAttribute('data-l')]; });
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

  function markDirty() { dirty = true; status('Unsaved changes'); }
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

  // ---------- save ----------
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if ((biz.menu_scans || []).some(function (s) { return s.reading; })) { error(L.wait); return; }
    var changes = {};
    TEXT.forEach(function (k) { changes[k] = form.elements[k].value; });
    changes.highlights = form.elements.highlights.value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
    changes.opening_hours = readHours();
    changes.logo = biz.logo || ''; changes.image = biz.image || '';
    changes.gallery = biz.gallery || [];
    changes.menu_files = biz.menu_files || [];
    changes.menu_scans = (biz.menu_scans || []).filter(function (s) { return s.text; }).map(function (s) { return { file: s.file, text: s.text, text_ar: s.text_ar || '' }; });
    changes.menu = readMenu();
    var btn = $('[data-save]');
    btn.disabled = true; status('Saving…'); error('');
    call('PUT', '/business/' + encodeURIComponent(biz.slug), { changes: changes, version: version }).then(function (res) {
      version = res.version || version;
      if (res.business) {
        var keepScans = biz.menu_scans || [];
        biz = res.business;
        biz.menu_scans = (biz.menu_scans || []).map(function (s) { var old = keepScans.filter(function (k) { return k.file === s.file; })[0]; return old && old.sections ? Object.assign({}, s, { sections: old.sections, items: old.items }) : s; });
      }
      dirty = false;
      status(res.unchanged ? 'Nothing to save.' : 'Saved ✓ Your page will show the changes in about two minutes.');
    }, function (err) {
      status(''); error(err.message);
    }).then(function () { btn.disabled = false; });
  });
})();
