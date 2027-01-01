/* 4SA analytics tracker. Plain ES2019, no dependencies, no cookies, no third parties.
   Contract: docs/mvp-contract.md ("Tracker rules"). Sends JSON to the collect endpoint. */
(function (w, d) {
  'use strict';
  try {
    // No-track (?_4sa_nt=1 or window.name _4sa_nt): nothing runs.
    if (/^\/admin(\/|$)/.test(w.location.pathname) || /[?&]_4sa_nt=1(&|$)/.test(w.location.search) || w.name === '_4sa_nt' || w.__4saAnalytics) return;

    var el = d.currentScript || d.querySelector('script[data-endpoint]');
    var EP = (el && el.getAttribute('data-endpoint')) || '/api/a/collect';
    var IDLE = 18e5, CAP = 18e5, SK = '_4sa_s', VK = '_4sa_v';
    // data-consent="required": nothing stored or sent until cookie _4sa_consent=1. pre: page served before.
    var CM = !!el && el.getAttribute('data-consent') === 'required';
    function consented() { return !CM || /(?:^|;\s*)_4sa_consent=1(?:;|$)/.test(d.cookie); }
    var pre = !consented();
    var now = Date.now, st = null, vid = null, lastKey = null;
    var cur = { p: '', t: '' }, acc = 0, t0 = null, hasFocus = true, internal = false;
    // Heat: data-heat-sample (0 to 1, default 1); data-heat="off" is 0.
    // Per pageview: pid id, hb buffer, hn count, sc deepest scroll, ss last sent.
    var HS = el && el.getAttribute('data-heat') === 'off' ? 0 : parseFloat(el && el.getAttribute('data-heat-sample'));
    if (!(HS >= 0)) HS = 1;
    var pid = '', hb = [], hn = 0, sc = 0, ss = 0, de = d.documentElement;

    // Internal device tag: ?internal=1 marks the team's or client's browser, ?internal=0 clears it.
    // Set on dashboard sign-in. _4sa_i holds only '1' or '0'.
    try {
      var iq = new URLSearchParams(w.location.search).get('internal');
      if ((iq === '1' || iq === '0') && consented()) w.localStorage.setItem('_4sa_i', iq);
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

    // Visitor id: localStorage only. Under GPC nothing is stored; the session id stands in.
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

    // Session: sessionStorage, new after 30 min idle. Keeps the first page's UTMs and referrer.
    function saveS() { if (consented()) try { w.sessionStorage.setItem(SK, JSON.stringify(st)); } catch (e) {} }
    // No consent: forget the ids.
    function allow() {
      if (consented()) return true;
      st = vid = lastKey = null; cur.p = ''; hb = [];
      try { w.localStorage.removeItem(VK); } catch (e) {}
      try { w.sessionStorage.removeItem(SK); } catch (e) {}
      return false;
    }
    function newSession() {
      var q = new URLSearchParams(w.location.search), u = {}, k, r;
      ['source', 'medium', 'campaign', 'term', 'content'].forEach(function (n) {
        k = q.get('utm_' + n);
        if (k) u['utm_' + n] = clip(k, 100);
      });
      // Ad click id, no UTMs: paid. Id never kept.
      k = q.get('gclid') || q.get('gbraid') || q.get('wbraid') ? 'google' : q.get('msclkid') && 'bing';
      if (k && !u.utm_source && !u.utm_medium) {
        u.utm_source = k;
        u.utm_medium = 'cpc';
        k = q.get('campaignid');
        if (k > 0 && !u.utm_campaign) u.utm_campaign = clip(k, 100);
      }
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
      if (!allow()) return Promise.resolve({ ok: false, status: 0 });
      o.visitor = visitor();
      o.session = st.id;
      if (internal) o.internal = true;
      var k, u = st.u, m, ab = null, re = /(?:^|;\s*)_4sa_ab_([a-z0-9]{6,16})=([a-z0-9-]{1,20})(?=;|$)/g;
      for (k in u) o[k] = u[k];
      // A/B assignment cookies, read only.
      if (o.type === 'pageview' || o.type === 'lead') {
        while ((m = re.exec(d.cookie))) (ab = ab || {})[m[1]] = m[2];
        // Served unsplit before consent: out of the split check. Test ids are 10 chars.
        if (pre && o.type === 'pageview') { (ab = ab || {}).consent = 'late'; pre = false; }
        if (ab) o.ab = ab;
      }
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

    // Engage: focused, visible time, one event per hide or navigation.
    function run() { if (t0 === null && d.visibilityState === 'visible' && hasFocus) t0 = now(); }
    function stop() { if (t0 !== null) { acc += now() - t0; t0 = null; } }
    function flush() {
      stop();
      var ms = Math.min(acc, CAP);
      acc = 0;
      if (ms > 0 && st && cur.p) send({ type: 'engage', path: cur.p, title: cur.t, engaged_ms: Math.round(ms) });
      hsend(1);
    }

    // Heat: clicks in tens, the rest and scroll at flush. Never text or values.
    function heat() { return st && st.h && cur.p; }
    function depth() {
      if (heat()) sc = Math.max(sc, Math.min(100, Math.round((w.scrollY + w.innerHeight) / (de.scrollHeight || 1) * 100)));
    }
    function hsend(all) {
      if (!heat()) return;
      var o = { type: 'heat', path: cur.p, pv: pid, device: w.innerWidth < 768 ? 'mobile' : w.innerWidth < 1024 ? 'tablet' : 'desktop' };
      if (hb.length) o.clicks = hb.splice(0, 10);
      if (all) { depth(); if (sc > ss) o.scroll = ss = sc; }
      if (o.clicks || o.scroll) send(o);
      if (all && hb.length) hsend(1);
    }
    // Selector: id ends it, else short data-*, else tag:nth-of-type. 6 levels, 200 chars.
    function path(e) {
      var out = [], i, j, s, a, t, n, x;
      for (i = 0; e && e !== d.body && e !== de && i < 6; i++, e = e.parentElement) {
        if (/^[A-Za-z][\w-]{0,59}$/.test(e.id)) { out.unshift('#' + e.id); break; }
        s = t = e.tagName.toLowerCase();
        for (a = e.attributes, j = 0; j < a.length; j++) {
          if (/^data-[a-z0-9-]{1,30}$/.test(a[j].name) && /^[\w-]{1,30}$/.test(a[j].value)) { s += '[' + a[j].name + '="' + a[j].value + '"]'; break; }
        }
        if (s === t) {
          for (n = 1, x = e; (x = x.previousElementSibling);) if (x.tagName === e.tagName) n++;
          s += ':nth-of-type(' + n + ')';
        }
        out.unshift(s);
      }
      while (out.join(' > ').length > 200) out.shift();
      return out.join(' > ');
    }
    function hclick(e) {
      var t = e.target, f, r, o, W = de.scrollWidth || 1, c = function (v) { return Math.round(Math.min(1, Math.max(0, v || 0)) * 1000) / 1000; };
      // detail 0: keyboard or synthetic, no place.
      if (!heat() || hn >= 50 || !e.detail || !t || t.nodeType !== 1) return;
      f = t.closest('input,textarea,select') || (t.isContentEditable && t.closest('[contenteditable]'));
      o = { s: path(f || t), x: c(e.pageX / W), y: Math.round(e.pageY), h: de.scrollHeight };
      if (!/^[\w\-#.:\[\]()=" >*]+$/.test(o.s)) return;
      if (f) o.f = 1;
      else {
        r = t.getBoundingClientRect();
        o.rx = c((e.clientX - r.left) / r.width);
        o.ry = c((e.clientY - r.top) / r.height);
      }
      hb.push(o);
      hn++;
      if (hb.length >= 10) hsend(0);
    }

    function pv(force) {
      var key = w.location.pathname + w.location.search;
      if (!force && key === lastKey) return;
      flush();
      if (!allow()) return;
      lastKey = key;
      if (/^\/admin(\/|$)/.test(w.location.pathname)) { cur.p = ''; return; }
      if (missing() || now() - st.last > IDLE) newSession();
      st.last = now();
      // Heat sampled once per session.
      if (st.h == null) st.h = Math.random() < HS ? 1 : 0;
      saveS();
      cur.p = clip(w.location.pathname, 300);
      cur.t = clip(d.title, 200);
      pid = rid(); hb = []; hn = sc = ss = 0;
      send({ type: 'pageview', path: cur.p, title: cur.t });
      depth();
      run();
    }

    // Interaction after a long idle starts a new session and counts its page.
    function act() {
      var n = now();
      if (st && cur.p && n - st.last > IDLE) { flush(); newSession(); pv(true); }
      else if (st) st.last = n;
    }

    // ref: the form's submission ID, which the site's server stores too. Only a form lead has one.
    function lead(kind, target, ref) {
      act();
      if (!st || !cur.p) return;
      send({ type: 'lead', path: cur.p, title: cur.t, lead_kind: kind, lead_target: clip(target, 200), lead_ref: ref ? clip(ref, 40) : undefined });
    }

    d.addEventListener('click', safe(function (e) {
      safe(hclick)(e);
      var a =e.target && e.target.closest && e.target.closest('a[href^="tel:"],a[href^="mailto:"]');
      if (!a) { act(); return; }
      var h = a.getAttribute('href'), t = h.replace(/^[a-z]+:/i, ''), call = h.charAt(0).toLowerCase() === 't';
      // mailto:?subject=... has no address: a page share, not an email lead.
      if (!call && !t.split('?')[0].trim()) { act(); return; }
      lead(call ? 'call' : 'email', t);
    }), true);
    ['keydown', 'scroll', 'pointerdown'].forEach(function (n) {
      d.addEventListener(n, safe(act), { capture: true, passive: true });
    });
    w.addEventListener('scroll', safe(depth), { passive: true });
    // Fired by the site after it sets or removes _4sa_consent.
    w.addEventListener('4sa:consent', safe(function () { if (allow() && !lastKey) pv(true); }));
    w.addEventListener('analytics:lead', safe(function (e) {
      var x = e.detail || {};
      if (x.kind === 'form') lead('form', x.target, x.ref);
    }));

    d.addEventListener('visibilitychange', safe(function () {
      if (d.visibilityState === 'hidden') flush(); else run();
    }));
    w.addEventListener('pagehide', safe(flush));
    w.addEventListener('blur', safe(stop));
    w.addEventListener('focus', safe(function () { hasFocus = true; run(); }));
    w.addEventListener('pageshow', safe(function (e) { if (e.persisted) pv(true); }));

    // Navigation: Astro transitions, History API, back/forward. One pageview per URL.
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
      // One event flagged test:true, to prove the pipeline. Resolves { ok, status }.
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
