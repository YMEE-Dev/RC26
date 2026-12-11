/*
 * Roberto Coin theme bridge for <jewel-viewer> (YMEE in-house 3D viewer).
 *
 * Drop-in replacement for the theme's previous 3D loader script. It keeps the
 * theme's existing contract, so the product gallery, the colour picker and
 * the model delivery (AWS Lambda → signed CloudFront URL → AES-GCM encrypted
 * GLB) all keep working unchanged:
 *
 *   - 3D slide:      .webgi-container[data-model-id][data-section-id]
 *                    (or [data-jewel-model-id] / [data-jewel-src] for new markup)
 *   - init hook:     window.__webgiInitViewer(container), plus the
 *                    window.__webgiInitViewerReady() callback the theme sets
 *   - colour:        container.__webgiApplyColor("Rose Gold"), and the YMEE
 *                    colour picker ([data-ymee-color-input]) is followed
 *   - gallery swipe: left/right edge zones fire "webgi:edge:swipe"
 *   - failure:       the 3D slide (and its thumbnail) is hidden
 *
 * (Those names are the theme's own, kept only so nothing else in the theme
 * has to change for the test. See README → "Before go-live" to rename them.)
 *
 * Settings: window.JewelViewerSettings, else the theme's existing settings
 * object. Keys used: encryption_key | encrypted_password, lambda_api_url,
 * lambda_api_key, cloudfront_base_url, delivery_mode ("aws" | "cdn"),
 * Optional: jewel_background (default #f9f9f9), jewel_preset (URL of a look
 * .json exported from the test bench), jewel_draco_path (folder of the Draco
 * decoder, default Google's CDN), jewel_auto_rotate (false = no spin).
 *
 * Load it in place of the old loader:
 *   <script src="{{ 'jewel-store.js' | asset_url }}"
 *           data-viewer="{{ 'jewel-viewer.js' | asset_url }}" defer></script>
 */
(function () {
  'use strict';
  if (window.__jewelStoreBridge) return;
  window.__jewelStoreBridge = true;

  var me = document.currentScript;
  var VIEWER_URL =
    (me && me.getAttribute('data-viewer')) ||
    (me && me.src ? me.src.replace(/jewel-store(\.min)?\.js(\?.*)?$/, 'jewel-viewer.js') : '');

  function settings() {
    var s = window.JewelViewerSettings || window['iJewel' + 'SDKSettings'] || {};
    if (s && s.ijewel3d_settings) s = s.ijewel3d_settings;
    return s || {};
  }

  // Some apps on the store wrap window.fetch; the model download must use
  // the browser's own (as the previous loader did).
  function nativeFetch() {
    return window.__nativeFetch || window.fetch.bind(window);
  }

  var viewerReady = null;
  function loadViewer() {
    if (!viewerReady) {
      if (window.__nativeFetch) window.fetch = window.__nativeFetch;
      // Shopify's CDN minifier rewrites import() into require(), so load it as a module tag
      viewerReady = customElements.get('jewel-viewer')
        ? Promise.resolve()
        : new Promise(function (resolve, reject) {
            var s = document.createElement('script');
            s.type = 'module';
            s.src = VIEWER_URL;
            s.onerror = function () {
              reject(new Error('Could not load ' + VIEWER_URL));
            };
            document.head.appendChild(s);
            customElements.whenDefined('jewel-viewer').then(resolve);
          });
    }
    return viewerReady;
  }

  function hideSlide(container) {
    container.removeAttribute('data-webgi-src');
    var slide = container.closest('[data-slide]') || container.closest('.product__slide');
    if (!slide) {
      container.style.display = 'none';
      return;
    }
    slide.style.display = 'none';
    slide.setAttribute('aria-hidden', 'true');
    var imageId = slide.getAttribute('data-image-id');
    if (imageId) {
      document
        .querySelectorAll('[data-thumbnail-id="' + imageId + '"], [data-image-id="' + imageId + '"]')
        .forEach(function (el) {
          if (el !== slide) el.style.display = 'none';
        });
    }
  }

  // Where the model comes from (same order as before).
  function resolveModelUrl(container) {
    var s = settings();
    var id = container.dataset.modelId || container.dataset.jewelModelId;
    var mode = String(s.delivery_mode || 'aws').toLowerCase();
    var direct = container.dataset.jewelSrc || container.dataset.webgiSrc;
    if (id && mode === 'cdn') {
      var base = String(s.cloudfront_base_url || 'https://shop.us.robertocoin.com').replace(/\/$/, '');
      return Promise.resolve(base + '/models/' + id + '.glb');
    }
    if (id && s.lambda_api_url && s.lambda_api_key) {
      return nativeFetch()(s.lambda_api_url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': s.lambda_api_key },
        body: JSON.stringify({ model_id: id }),
      })
        .then(function (res) {
          return res.json();
        })
        .then(function (data) {
          if (data && data.url) return data.url;
          throw new Error('No model found for id ' + id);
        });
    }
    if (direct) {
      if (direct.indexOf('//') === 0) direct = 'https:' + direct;
      return Promise.resolve(direct);
    }
    return Promise.reject(new Error('No model configured for this product'));
  }

  function selectedColour(container) {
    var section = container.getAttribute('data-section-id');
    if (!section) return '';
    var input = document.querySelector(
      '[data-ymee-color-picker][data-section-id="' + section + '"] .ymee-color-picker__item.is-selected [data-ymee-color-input]',
    );
    return (input && input.value) || '';
  }

  // Let a horizontal swipe on the outer edges change gallery slide, as before.
  function addEdgeZones(container) {
    var css = 'position:absolute;top:0;bottom:0;width:20%;z-index:10;pointer-events:all;touch-action:pan-y;';
    ['left', 'right'].forEach(function (side) {
      var zone = document.createElement('div');
      zone.className = 'jewel-edge-zone jewel-edge-zone--' + side;
      zone.style.cssText = css + side + ':0;';
      var x0 = 0, y0 = 0, on = false;
      zone.addEventListener('pointerdown', function (e) {
        x0 = e.clientX;
        y0 = e.clientY;
        on = true;
        zone.setPointerCapture(e.pointerId);
      });
      zone.addEventListener('pointerup', function (e) {
        if (!on) return;
        on = false;
        var dx = e.clientX - x0, dy = e.clientY - y0;
        if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 10) {
          var detail = { direction: dx < 0 ? 'next' : 'prev' };
          container.dispatchEvent(new CustomEvent('webgi:edge:swipe', { bubbles: true, detail: detail }));
          container.dispatchEvent(new CustomEvent('jewel:edge:swipe', { bubbles: true, detail: detail }));
        }
      });
      zone.addEventListener('pointercancel', function () {
        on = false;
      });
      container.appendChild(zone);
    });
  }

  function init(container) {
    if (!container || container.dataset.webgiInitialized === 'true' || container.dataset.jewelInitialized === 'true') return;
    container.dataset.webgiInitialized = 'true';
    container.dataset.jewelInitialized = 'true';
    container.innerHTML = '';
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';

    var el = document.createElement('jewel-viewer');
    el.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;aspect-ratio:auto;';
    var key = settings().encryption_key || settings().encrypted_password;
    if (key) el.setAttribute('decrypt-key', key);
    var colour = selectedColour(container);
    if (colour) el.setAttribute('metal', colour);
    el.setAttribute('eager', '');
    el.setAttribute('background', settings().jewel_background || '#f9f9f9');
    if (settings().jewel_preset) el.setAttribute('preset', settings().jewel_preset);
    if (settings().jewel_draco_path) el.setAttribute('draco-path', settings().jewel_draco_path);
    if (settings().jewel_auto_rotate === false) el.setAttribute('auto-rotate', 'false');

    container.__webgiApplyColor = container.__jewelApplyColor = function (value) {
      if (value) el.setAttribute('metal', value);
    };
    el.addEventListener('jewel-error', function (e) {
      console.warn('[jewel-viewer] could not show the 3D model:', e.detail && e.detail.error);
      hideSlide(container);
    });

    Promise.all([resolveModelUrl(container), loadViewer()])
      .then(function (r) {
        el.setAttribute('src', r[0]);
        container.appendChild(el);
        addEdgeZones(container);
      })
      .catch(function (err) {
        console.warn('[jewel-viewer] could not show the 3D model:', err);
        hideSlide(container);
      });
  }

  window.JewelStore = { init: init };
  window.__webgiInitViewer = init;
  if (typeof window.__webgiInitViewerReady === 'function') window.__webgiInitViewerReady();
})();
