/* Here News "Support" buttons, using the Thigmo donation widget.
 *
 * Switched on and off in the editor: Site Settings > Donations
 * (content/settings/donations.json, published as /data/donations.json).
 * While it's off, nothing is shown and the widget isn't loaded at all.
 *
 * When on, this loads the widget (thigmos.com/embed/donations-widget.js,
 * layout "modal"), which adds one floating "Donate Now" button that opens its
 * donation pop-up, and shows the Support buttons ([data-donate]) and notes
 * ([data-donate-block]). The widget has no public API, so a Support button
 * simply presses the floating button. If the widget can't load (blocked,
 * offline), the button emails us instead.
 *
 * Google Analytics events (via track.js): donate_open (where: floating or
 * the button's label) and donate_checkout (when a donation amount is chosen
 * and Thigmo's checkout opens). */
(function () {
  var FLOATING = '.thigmo-donation-floating-btn';
  var FALLBACK = 'mailto:thehonanews@gmail.com?subject=' + encodeURIComponent('Supporting Here News');

  function track(event, data) {
    if (typeof window.hereTrack === 'function') window.hereTrack(event, data || {});
  }

  // The widget creates its button once the page has loaded; wait up to ~5 s.
  function whenWidgetReady(done) {
    var tries = 0;
    (function look() {
      var btn = document.querySelector(FLOATING);
      if (btn || tries++ > 25) return done(btn);
      setTimeout(look, 200);
    })();
  }

  // The widget's look, as set up for Here News (light theme, site colours).
  var WIDGET_ATTRS = {
    'data-max-plans': '3',
    'data-layout': 'modal',
    'data-theme': 'light',
    'data-primary-color': '#1e1d1c',
    'data-accent-color': '#f5f2e8',
    'data-show-descriptions': 'true',
    'data-show-custom-amounts': 'true',
    'data-show-recurring': 'true',
    'data-modal-position': 'bottom-right'
  };

  function enable(settings) {
    var script = document.createElement('script');
    script.src = 'https://thigmos.com/embed/donations-widget.js';
    script.setAttribute('data-business-id', settings.business_id);
    script.setAttribute('data-modal-button-text', settings.button_text || 'Donate Now');
    Object.keys(WIDGET_ATTRS).forEach(function (k) { script.setAttribute(k, WIDGET_ATTRS[k]); });
    document.body.appendChild(script);
    document.body.classList.add('has-donate');
    var hidden = document.querySelectorAll('[data-donate][hidden], [data-donate-block][hidden]');
    for (var i = 0; i < hidden.length; i++) hidden[i].hidden = false;
  }

  function start() {
    if (!window.fetch) return;
    fetch('/data/donations.json', { credentials: 'omit' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (settings) {
        if (settings && settings.enabled === true && settings.business_id) enable(settings);
      })
      .catch(function () { /* settings unavailable: leave donations off */ });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

  document.addEventListener('click', function (event) {
    var el = event.target.closest && event.target.closest('[data-donate], ' + FLOATING + ', .thigmo-cta');
    if (!el) return;
    if (el.matches('.thigmo-cta')) {
      track('donate_checkout', { amount_text: (el.textContent || '').trim().slice(0, 40) });
      return;
    }
    if (el.matches(FLOATING)) {
      // Real clicks on the floating button (ours pass through with a flag).
      if (!el.__hereFromSupport) track('donate_open', { where: 'floating' });
      el.__hereFromSupport = false;
      return;
    }
    event.preventDefault();
    var label = (el.getAttribute('data-donate') || el.textContent || '').trim().slice(0, 60);
    whenWidgetReady(function (btn) {
      if (btn) {
        track('donate_open', { where: label });
        btn.__hereFromSupport = true;
        btn.click();
      } else {
        track('donate_open', { where: label, fallback: 'email' });
        window.location.href = FALLBACK;
      }
    });
  });
})();
