/* 4SA analytics tracker. Plain ES2019, no dependencies, no cookies, no third parties.
   Contract: docs/mvp-contract.md ("Tracker rules"). Sends JSON to the collect endpoint. */
(function (w, d) {
  'use strict';
  try {
    if (/^\/admin(\/|$)/.test(w.location.pathname) || w.__4saAnalytics) return;

    var el = d.currentScript || d.querySelector('script[data-endpoint]');
    var EP = (el && el.getAttribute('data-endpoint')) || '/api/a/collect';
    var IDLE = 18e5, CAP = 18e5, SK = '_4sa_s', VK = '_4sa_v';
    var now = Date.now, st = null, vid = null, lastKey = null;
    var cur = { p: '', t: '' }, acc = 0, t0 = null, hasFocus = true, internal = false;

    // Internal device tag: ?internal=1 marks this browser as the team's or the client's own, ?internal=0 clears it.
    // The dashboard sets it when someone signs in. localStorage holds only '1' or '0' under _4sa_i.
    try {
      var iq = new URLSearchParams(w.location.search).get('internal');
      if (iq === '1' || iq === '0') w.localStorage.setItem('_4sa_i', iq);
      internal = w.localStorage.getItem('_4sa_i') === '1';
    } catch (e) {}

    function safe(f) {
      return function () { try { return f.apply(this, arguments); } catch (e) {} };
    }
    function rid() {
      var s = '', i, a;
      try {
        a = new Uint8Array(12);
        w.crypto.getRandomValues(a);
        for (i = 0; i < 12; i++) s += (a[i] < 16 ? '0' : '') + a[i].toString(16);
      } catch (e) {
        for (i = 0; i < 24; i++) s += Math.floor(Math.random() * 16).toString(16);
      }
      return s;
    }
    function host(u) {
      try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) { return ''; }
    }
    function clip(s, n) { return String(s == null ? '' : s).slice(0, n); }

    // Visitor id: localStorage only. Under Global Privacy Control nothing is stored
    // and the session id stands in for the visitor.
    function visitor() {
      if (w.navigator.globalPrivacyControl === true) return st.id;
      if (vid) return vid;
      try { vid = w.localStorage.getItem(VK); } catch (e) {}
      if (!vid) {
        vid = rid();
        try { w.localStorage.setItem(VK, vid); } catch (e) {}
      }
      return vid;
    }

    // Session: sessionStorage, new after 30 minutes idle. Holds the first pageview's UTMs and referrer.
    function saveS() { try { w.sessionStorage.setItem(SK, JSON.stringify(st)); } catch (e) {} }
    function newSession() {
      var q = new URLSearchParams(w.location.search), u = {}, k, r;
      ['source', 'medium', 'campaign', 'term', 'content'].forEach(function (n) {
        k = q.get('utm_' + n);
        if (k) u['utm_' + n] = clip(k, 100);
      });
      r = host(d.referrer);
      if (r === host(w.location.href)) r = '';
      if (r) u.referrer_host = clip(r, 100);
      st = { id: rid(), last: now(), u: u };
      saveS();
    }
    // True when there is no usable session yet.
    function missing() {
      if (!st) { try { st = JSON.parse(w.sessionStorage.getItem(SK)); } catch (e) {} }
      return !st || !st.id;
    }

    function send(o, wait) {
      o.visitor = visitor();
      o.session = st.id;
      if (internal) o.internal = true;
      var k, u = st.u;
      for (k in u) o[k] = u[k];
      var body = JSON.stringify(o);
      var ok = false;
      if (!wait) {
        try { ok = w.navigator.sendBeacon(EP, body); } catch (e) {}
        if (ok) return;
      }
      try {
        return w.fetch(EP, {
          method: 'POST', body: body, keepalive: true,
          headers: { 'content-type': 'text/plain' }
        }).then(function (r) { return { ok: r.ok, status: r.status }; },
          function () { return { ok: false, status: 0 }; });
      } catch (e) { return Promise.resolve({ ok: false, status: 0 }); }
    }

    // Engage: focused, visible time, accumulated into one event per hide or navigation.
    function run() { if (t0 === null && d.visibilityState === 'visible' && hasFocus) t0 = now(); }
    function stop() { if (t0 !== null) { acc += now() - t0; t0 = null; } }
    function flush() {
      stop();
      var ms = Math.min(acc, CAP);
      acc = 0;
      if (ms > 0 && st && cur.p) send({ type: 'engage', path: cur.p, title: cur.t, engaged_ms: Math.round(ms) });
    }

    function pv(force) {
      var key = w.location.pathname + w.location.search;
      if (!force && key === lastKey) return;
      flush();
      lastKey = key;
      if (/^\/admin(\/|$)/.test(w.location.pathname)) { cur.p = ''; return; }
      if (missing() || now() - st.last > IDLE) newSession();
      st.last = now();
      saveS();
      cur.p = clip(w.location.pathname, 300);
      cur.t = clip(d.title, 200);
      send({ type: 'pageview', path: cur.p, title: cur.t });
      run();
    }

    // Any interaction after a long idle starts a new session and counts its first page.
    function act() {
      var n = now();
      if (st && cur.p && n - st.last > IDLE) { flush(); newSession(); pv(true); }
      else if (st) st.last = n;
    }

    function lead(kind, target) {
      act();
      if (!st || !cur.p) return;
      send({ type: 'lead', path: cur.p, title: cur.t, lead_kind: kind, lead_target: clip(target, 200) });
    }

    d.addEventListener('click', safe(function (e) {
      var a = e.target && e.target.closest && e.target.closest('a[href^="tel:"],a[href^="mailto:"]');
      if (!a) { act(); return; }
      var h = a.getAttribute('href'), t = h.replace(/^[a-z]+:/i, ''), call = h.charAt(0).toLowerCase() === 't';
      // mailto:?subject=... has no address: it shares the page, so it is not an email lead.
      if (!call && !t.split('?')[0].trim()) { act(); return; }
      lead(call ? 'call' : 'email', t);
    }), true);
    ['keydown', 'scroll', 'pointerdown'].forEach(function (n) {
      d.addEventListener(n, safe(act), { capture: true, passive: true });
    });
    w.addEventListener('analytics:lead', safe(function (e) {
      var x = e.detail || {};
      if (x.kind === 'form') lead('form', x.target);
    }));

    d.addEventListener('visibilitychange', safe(function () {
      if (d.visibilityState === 'hidden') flush(); else run();
    }));
    w.addEventListener('pagehide', safe(flush));
    w.addEventListener('blur', safe(stop));
    w.addEventListener('focus', safe(function () { hasFocus = true; run(); }));
    w.addEventListener('pageshow', safe(function (e) { if (e.persisted) pv(true); }));

    // Navigation: Astro view transitions, History API and back/forward. One pageview per URL change.
    function later() { setTimeout(safe(function () { pv(false); }), 100); }
    d.addEventListener('astro:page-load', safe(function () { pv(false); }));
    w.addEventListener('popstate', safe(later));
    ['pushState', 'replaceState'].forEach(function (m) {
      var o = w.history[m];
      w.history[m] = function () {
        var r = o.apply(this, arguments);
        try { later(); } catch (e) {}
        return r;
      };
    });

    w.__4saAnalytics = {
      // Sends one event flagged test:true so setup can prove the pipeline. Resolves { ok, status }.
      test: function () {
        try {
          if (missing()) newSession();
          return send({ type: 'pageview', path: clip(w.location.pathname, 300), title: clip(d.title, 200), test: true }, true);
        } catch (e) { return Promise.resolve({ ok: false, status: 0 }); }
      }
    };

    hasFocus = d.hasFocus ? d.hasFocus() : true;
    pv(false);
  } catch (e) {}
})(window, document);
