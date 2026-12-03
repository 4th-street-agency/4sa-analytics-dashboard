/* Review comments on the site's own pages: the on-site overlay. Plain script, no imports, loaded with defer.
 *
 * WHO SEES IT. Only a signed-in person who opened the page from the dashboard's page map (Isaac, 22 Nov 2026: "The
 * comment tool should only show up in the page map (in the /admin page) and for signed in users that open a page
 * through the page map."). Two conditions, both needed:
 *   1. The a_review=1 cookie, which sign-in sets on Path=/ (it holds no secret, only "this browser signed in").
 *   2. The tab came from the page map: the URL carries _4sa_review=1 (the page map's "Open the page to comment" link
 *      adds it), or this tab's sessionStorage already holds _4sa_review=1 (written by the loader on that first page,
 *      and only when the cookie is there), so the overlay stays while the person follows links in that tab.
 * Never inside a frame named _4sa_nt, and never on a URL with _4sa_nt=1 and no _4sa_review=1 (heatmap frames).
 *
 * THE LOADER. The site pastes this before </body> on every page (in Astro, add is:inline to the script tag). For an
 * anonymous visitor it reads one cookie, writes nothing and requests nothing:
 *
 * <script>(function(w,d){if(!/(?:^|;\s*)a_review=1(?:;|$)/.test(d.cookie)||w.name==='_4sa_nt')return;var q=w.location.search,k='_4sa_review',m=/[?&]_4sa_review=1(?:&|$)/.test(q),s;if(!m&&/[?&]_4sa_nt=1(?:&|$)/.test(q))return;try{s=w.sessionStorage;if(m)s.setItem(k,'1');else m=s.getItem(k)==='1'}catch(e){}if(m){s=d.createElement('script');s.src='/admin/files/review.js';s.defer=true;d.head.appendChild(s)}})(window,document)</script>
 *
 * This file checks both conditions again itself and does nothing if either is missing, or on /admin.
 *
 * THE ROUTE (core/server/review.ts), same origin, credentials same-origin:
 *   GET  ?page=<location.pathname>  { ok, comments: [{ id, page, anchor, body, author, mine, created_at, attachments? }] }
 *   POST ?action=comment { page, anchor, body, viewportWidth, attachments?: [fileId] }  201 { ok, comment }
 *   POST ?action=resolve { id }, POST ?action=delete { id }  200
 *   POST ?action=upload&filename=<encoded>&size=<bytes>, no body  201 { ok, id, parts, partBytes }; 413 too big
 *   POST ?action=part&id=<id>&n=<n>, the bytes of part n  200 { ok, id, received }; the last part adds complete, type
 *        and size, or is 415 when the bytes are not an allowed image or PDF. 409 { received } means resume there.
 *   GET  ?action=changes&page=<location.pathname>  { ok, page: { bullets, removed, ... } | null }: what changed on this
 *        page, stored on the review deploy. Asked once on load, and only when the URL carries _4sa_changes=1 (Preview).
 *   401 anywhere: the session ended. The overlay says so, keeps the draft, and clears the a_review cookie.
 *   429 anywhere: too many writes in a minute.
 *
 * ANCHORS. A pin stores { type: 'pin', path, xPct, yPct, text, ctx }: path is a CSS path from the nearest element with
 * a unique id or data-* hook, xPct and yPct the clicked point within that element's box (0 to 1), text the first 80
 * characters of its text. A quote stores { type: 'text', quote, path, ctx }. ctx is { heading, section, route, url }.
 * A comment is found by its path, then by its text; one found neither way is listed in the panel under "Not found on
 * this version" and never drawn at the wrong place.
 *
 * A comment anchored { type: 'page' } is a note on the whole page: listed first, never under "Not found", no bubble.
 *
 * WHAT CHANGED. From Preview the URL carries _4sa_changes=1. Each changed or added bullet marks a block of its kind whose
 * text is the bullet's, read as core/server/review-blocks.ts reads it: whitespace collapsed, the text of a nested text
 * block left out, a link or button inside a text block part of that block (never one of its own), an image by its alt or
 * else its file name (none for a data: or blob: address), a bullet cut at TEXT_MAX matched by prefix. Of several such
 * blocks it marks the bullet's nth (0 is the first); when there is no nth, or that one is past the end or already
 * marked, the first unmarked one. A bullet not found marks nothing. The mark is a class, styled by one
 * <style data-review-ui> in the head: an outline and an inset tint (a box-shadow over the block's own background, never
 * its background colour, so a filled button keeps its fill and its text contrast), so nothing moves.
 * A changed block shows "Was: <old>" on hover, tap or focus; a chip lists what was removed; "Show changes" turns the
 * mark style off and on.
 *
 * ISOLATION. Everything is drawn in a shadow root on an element marked data-review-ui, so the site's CSS cannot reach
 * it and it cannot reach the site. Comment text, quotes, names and file names are data written by people: they are
 * only ever set as text, never as HTML. Every call fails quietly: the page works as it would without this file.
 */
(function () {
  'use strict';
  var w = window, d = document;
  var KEY = '_4sa_review';
  var flag = function (name) { return new RegExp('[?&]' + name + '=1(?:&|$)').test(w.location.search); };

  function allowed() {
    try {
      if (!/(?:^|;\s*)a_review=1(?:;|$)/.test(d.cookie)) return false;
      if (w.name === '_4sa_nt' || /^\/admin(\/|$)/.test(w.location.pathname)) return false;
      var m = flag(KEY);
      if (!m && flag('_4sa_nt')) return false;
      if (m) return true;
      return w.sessionStorage.getItem(KEY) === '1';
    } catch (e) { return false; }
  }
  if (!allowed() || w.__4saReview) return;
  w.__4saReview = true;

  var API = '/admin/api/review';
  var FILE_BYTES = 10000000;
  var MAX_FILES = 4;
  var BODY_MAX = 5000;
  var NARROW = 640;
  var POLL = 30000;
  var TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', heif: 'image/heic', pdf: 'application/pdf' };
  var ALLOWED = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'];
  var BUSY = 'Too many changes in a minute. Try again shortly.';
  var OFFLINE = 'Could not reach the server. Check your connection and try again.';
  var SIGNED_OUT = { signedOut: true };
  var CHANGES = flag('_4sa_changes');
  /* core/server/review-blocks.ts TEXT_MAX: a bullet's text and was are cut to this many characters. */
  var TEXT_MAX = 1000;
  var QUOTE_MAX = 120;
  var MARK = '_4sa-rv-changed';
  var MARK_CSS = '.' + MARK + '{outline:2px solid oklch(55% 0.14 250)!important;outline-offset:3px!important;box-shadow:inset 0 0 0 100vmax oklch(60% 0.14 250 / .16)!important}';
  /* The blocks of review-blocks.ts: a text block's own text leaves out the text blocks inside it. */
  var TEXT_SEL = 'h1,h2,h3,h4,h5,h6,p,blockquote,figcaption,td,th,dt,dd,li';
  var TEXT_TAG = /^(h[1-6]|p|blockquote|figcaption|td|th|dt|dd|li)$/;
  var NO_TEXT = /^(script|style|noscript|template|svg|head)$/;
  var KIND_SEL = { heading: 'h1,h2,h3,h4,h5,h6', paragraph: 'p,blockquote,figcaption,td,th,dt,dd', 'list item': 'li', button: 'button,a', link: 'a', image: 'img' };

  /* Pins: a 28px teardrop centered in a 44px button. Its flat bottom-left corner sits on the anchor. */
  var PIN_OX = 8, PIN_OY = 36, PIN_VIS = 28;

  var CSS_TEXT = [
    ':host{all:initial}',
    '.rv{--bg:#ffffff;--fg:#1b1b1b;--mut:#555555;--line:#8f8f8f;--soft:#f0f0f0;--pri:#1b1b1b;--on-pri:#ffffff;--err:#b3261e;--on-err:#ffffff;--info:oklch(50% 0.14 250);--on-info:#ffffff;',
    '--shadow:0 8px 28px rgba(0,0,0,.18),0 1px 3px rgba(0,0,0,.14);font:400 15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:var(--fg);',
    'letter-spacing:normal;text-align:left;text-transform:none;-webkit-font-smoothing:antialiased}',
    '@media (prefers-color-scheme:dark){.rv{--bg:#1e1e20;--fg:#f2f2f2;--mut:#b8b8b8;--line:#77777c;--soft:#2c2c30;--pri:#f2f2f2;--on-pri:#161616;--err:#ff9b8f;--on-err:#161616;--info:oklch(76% 0.12 250);--on-info:#161616;',
    '--shadow:0 8px 28px rgba(0,0,0,.6),0 1px 3px rgba(0,0,0,.5)}}',
    '.rv *,.rv *::before,.rv *::after{box-sizing:border-box}',
    '.rv [hidden]{display:none!important}',
    '.rv :where(p,h2,h3,ol,ul,li){margin:0;padding:0}',
    '.rv :where(ol,ul){list-style:none}',
    '.rv a{color:inherit}',
    '.sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}',
    '.rv :focus{outline:none}',
    '.rv :focus-visible{outline:2px solid var(--fg);outline-offset:2px;box-shadow:0 0 0 6px var(--bg)}',
    '.rv [tabindex="-1"]:focus-visible{outline:none;box-shadow:var(--shadow)}',
    '.rv h2[tabindex="-1"]:focus-visible{box-shadow:none}',
    '.layer{position:fixed;inset:0;pointer-events:none;overflow:hidden;z-index:2147483000}',
    '.catch{position:fixed;inset:0;z-index:2147483001;cursor:crosshair;background:transparent;touch-action:auto}',
    '.hover,.flash{position:absolute;left:0;top:0;pointer-events:none;border-radius:4px}',
    '.hover{outline:2px dashed var(--pri);box-shadow:0 0 0 2px var(--bg)}',
    '.flash{outline:3px solid var(--pri);box-shadow:0 0 0 3px var(--bg);border-radius:8px}',
    '.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:44px;min-width:44px;padding:0 16px;margin:0;border-radius:8px;',
    'border:1px solid var(--line);background:var(--bg);color:var(--fg);font:inherit;font-size:14px;font-weight:600;line-height:1.2;cursor:pointer;text-decoration:none;white-space:nowrap}',
    '.btn:hover{background:var(--soft)}',
    '.btn.pri{background:var(--pri);color:var(--on-pri);border-color:var(--pri)}',
    '.btn.pri:hover{background:var(--pri)}',
    '.btn.danger{background:var(--err);color:var(--on-err);border-color:var(--err)}',
    '.btn.quiet{border-color:transparent;background:transparent;text-decoration:underline;text-underline-offset:3px;padding:0 8px}',
    '.btn.quiet:hover{background:var(--soft)}',
    '.btn.icon{padding:0;width:44px;border-color:transparent;background:transparent}',
    '.btn.icon:hover{background:var(--soft)}',
    '.btn:disabled{opacity:.6;cursor:default}',
    '.toggle{position:fixed;right:16px;bottom:calc(16px + env(safe-area-inset-bottom));z-index:2147483002;box-shadow:var(--shadow)}',
    '.panel{position:fixed;right:16px;bottom:calc(72px + env(safe-area-inset-bottom));width:360px;max-height:calc(100vh - 104px);max-height:calc(100dvh - 104px);',
    'display:flex;flex-direction:column;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow);z-index:2147483003}',
    '.head{display:flex;align-items:center;gap:8px;padding:4px 4px 4px 16px;border-bottom:1px solid var(--line)}',
    '.head h2{flex:1;font-size:16px;font-weight:650;line-height:1.3}',
    '.tools{display:grid;gap:8px;padding:12px 16px;border-bottom:1px solid var(--line)}',
    '.hint{font-size:13px;color:var(--mut)}',
    'kbd{display:inline-flex;align-items:center;justify-content:center;min-width:22px;padding:0 5px;border:1px solid var(--line);border-radius:4px;font:600 12px/18px ui-monospace,Menlo,Consolas,monospace;color:var(--fg);background:var(--bg)}',
    '.status{padding:12px 16px 0}',
    '.status:empty{display:none}',
    '.note{border-radius:8px;background:var(--soft);padding:10px 12px;font-size:13px}',
    '.scroll{overflow-y:auto;padding:12px 16px 16px;display:grid;gap:12px;align-content:start}',
    '.list{display:grid;gap:10px}',
    '.item{border:1px solid var(--line);border-radius:10px;padding:10px 12px;min-width:0}',
    '.missing h3{font-size:14px;font-weight:650}',
    '.missing .hint{margin:2px 0 8px}',
    '.empty{font-size:14px;color:var(--mut)}',
    '.who{display:flex;align-items:center;gap:8px;min-width:0}',
    '.who b{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;font-weight:650}',
    '.who time{flex-shrink:0;font-size:13px;color:var(--mut)}',
    '.av{display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;width:28px;height:28px;border-radius:50% 50% 50% 0;',
    'background:var(--pri);color:var(--on-pri);font-size:13px;font-weight:650;line-height:1}',
    '.in{margin-top:4px;font-size:13px;color:var(--mut);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.quote{margin-top:8px;border-left:2px solid var(--line);padding-left:8px;font-size:13px;color:var(--mut);overflow-wrap:anywhere;white-space:pre-wrap}',
    '.body{margin-top:8px;font-size:14px;white-space:pre-wrap;overflow-wrap:anywhere}',
    '.files{margin-top:8px;display:flex;flex-wrap:wrap;gap:8px;align-items:flex-start}',
    '.thumb{display:block;width:80px;height:80px;border:1px solid var(--line);border-radius:8px;overflow:hidden}',
    '.thumb img{display:block;width:100%;height:100%;object-fit:cover}',
    '.chip{display:inline-flex;align-items:center;min-height:44px;max-width:100%;padding:0 12px;border:1px solid var(--line);border-radius:999px;font-size:13px;font-weight:600;',
    'text-decoration:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.chip:hover{background:var(--soft)}',
    '.acts{margin-top:8px;display:flex;flex-wrap:wrap;align-items:center;gap:8px}',
    '.acts .q{width:100%;font-size:14px;font-weight:650}',
    '.err{font-size:13px;font-weight:600;color:var(--err);width:100%}',
    '.err a{color:inherit;text-underline-offset:3px}',
    '.pin{position:absolute;left:0;top:0;width:44px;height:44px;display:flex;align-items:center;justify-content:center;padding:0;margin:0;border:0;border-radius:50%;',
    'background:transparent;pointer-events:auto;cursor:pointer;visibility:hidden}',
    '.pin .av{border:2px solid var(--bg);box-shadow:var(--shadow);width:30px;height:30px}',
    '.pin.draft .av{background:var(--bg);color:var(--fg);border-color:var(--pri)}',
    '.pop,.comp{position:fixed;z-index:2147483004;width:320px;max-width:calc(100vw - 32px);max-height:calc(100vh - 32px);max-height:calc(100dvh - 32px);overflow-y:auto;',
    'background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow);padding:14px 16px}',
    '.pop{left:0;top:0}',
    '.pop .top{display:flex;align-items:flex-start;gap:10px}',
    '.pop .meta{flex:1;min-width:0;padding-top:2px}',
    '.pop .meta b{display:block;font-size:14px;font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.pop .meta time{display:block;font-size:13px;color:var(--mut)}',
    '.pop .x{margin:-8px -10px 0 0}',
    '.comp{z-index:2147483005}',
    '.comp.drop{outline:3px solid var(--pri);outline-offset:2px}',
    '.comp .t{font-size:14px;font-weight:650}',
    '.comp label{display:block;margin-top:10px;font-size:13px;font-weight:600}',
    '.comp textarea{display:block;width:100%;min-height:96px;margin-top:4px;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--fg);',
    'font:inherit;font-size:14px;resize:vertical}',
    '.comp textarea::placeholder{color:var(--mut);opacity:1}',
    '.attach{margin-top:8px;display:flex;align-items:center;gap:8px}',
    '.attach .btn,.btn svg{flex-shrink:0}',
    '.attach .hint{min-width:0}',
    '.tiles{margin-top:10px;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}',
    '.tile{position:relative;aspect-ratio:1;border:1px solid var(--line);border-radius:8px;background:var(--soft);min-width:0}',
    '.tile.bad{outline:2px solid var(--err);outline-offset:1px}',
    '.tile img{display:block;width:100%;height:100%;object-fit:cover;border-radius:8px}',
    '.face{display:flex;flex-direction:column;align-items:center;justify-content:flex-end;width:100%;height:100%;padding:4px;overflow:hidden;text-align:center}',
    '.face b{font:650 12px/1.2 ui-monospace,Menlo,Consolas,monospace}',
    '.face span{width:100%;font-size:11px;color:var(--mut);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.bar{position:absolute;left:0;right:0;bottom:0;height:6px;border-radius:0 0 8px 8px;overflow:hidden;background:var(--bg)}',
    '.bar i{display:block;height:100%;width:0;background:var(--pri)}',
    '.rm{position:absolute;right:-12px;top:-12px;width:44px;height:44px;padding:0;border:0;border-radius:50%;background:transparent;display:flex;align-items:center;justify-content:center;cursor:pointer}',
    '.rm span{display:flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;background:var(--pri);color:var(--on-pri);border:2px solid var(--bg)}',
    '.row{margin-top:12px;display:flex;align-items:center;gap:8px}',
    '.comp .err{margin-top:8px}',
    '.banner{position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:2147483006;display:flex;align-items:center;gap:12px;max-width:calc(100vw - 32px);',
    'padding:6px 6px 6px 16px;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow);font-size:14px}',
    '.was{position:absolute;left:0;top:0;max-width:min(420px,calc(100vw - 32px));padding:6px 9px;border-radius:7px;background:var(--pri);color:var(--on-pri);',
    'font-size:13px;line-height:1.4;overflow-wrap:anywhere;box-shadow:var(--shadow)}',
    '.chg{position:fixed;left:16px;bottom:calc(16px + env(safe-area-inset-bottom));z-index:2147483002;display:flex;flex-direction:column;align-items:flex-start;gap:8px}',
    '.chgrow{display:flex;flex-wrap:wrap;gap:8px;max-width:calc(100vw - 200px)}',
    '.chg .btn{box-shadow:var(--shadow)}',
    '.sw[aria-checked="true"],.sw[aria-checked="true"]:hover{background:var(--info);color:var(--on-info);border-color:var(--info)}',
    '.track{position:relative;display:inline-block;width:28px;height:16px;border:2px solid currentColor;border-radius:999px}',
    '.track i{position:absolute;left:2px;top:2px;width:8px;height:8px;border-radius:50%;background:currentColor}',
    '.sw[aria-checked="true"] .track i{left:14px}',
    '.rmbox{width:320px;max-width:calc(100vw - 32px);max-height:50vh;overflow-y:auto;padding:12px 16px;background:var(--bg);color:var(--fg);border:1px solid var(--line);',
    'border-radius:12px;box-shadow:var(--shadow)}',
    '.rmbox ul{display:grid;gap:8px;font-size:14px;overflow-wrap:anywhere}',
    '.rmbox .more{color:var(--mut)}',
    '.note-on{margin-top:4px;font-size:13px;font-weight:600;color:var(--mut)}',
    '@media (max-width:' + (NARROW - 1) + 'px){',
    '.panel{left:0;right:0;bottom:0;width:auto;max-height:85vh;max-height:85dvh;border-radius:12px 12px 0 0;padding-bottom:env(safe-area-inset-bottom)}',
    '.comp{left:16px;right:16px;bottom:calc(16px + env(safe-area-inset-bottom));width:auto;max-width:none}',
    '.banner{left:16px;right:16px;transform:none}',
    '.chg{bottom:calc(72px + env(safe-area-inset-bottom))}',
    '.chgrow{max-width:calc(100vw - 32px)}',
    '}'
  ].join('\n');

  var X_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
  var CLIP_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21 11-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.9-8.8a3.7 3.7 0 0 1 5.2 5.2l-8.9 8.8a1.8 1.8 0 0 1-2.6-2.6l8.1-8"/></svg>';

  function boot() {
    if (!d.body || d.querySelector('[data-review-ui]')) return;
    var host = d.createElement('div');
    host.setAttribute('data-review-ui', '');
    var shadow = host.attachShadow({ mode: 'open' });
    var style = d.createElement('style');
    style.textContent = CSS_TEXT;
    shadow.appendChild(style);

    var pageKey = w.location.pathname;
    var coarse = w.matchMedia('(pointer: coarse)');
    var reduceMotion = w.matchMedia('(prefers-reduced-motion: reduce)');

    /* ---------- helpers ---------- */
    function h(tag, cls, text) {
      var n = d.createElement(tag);
      if (cls) n.className = cls;
      if (text != null) n.textContent = text;
      return n;
    }
    function button(cls, text, label) {
      var b = h('button', 'btn' + (cls ? ' ' + cls : ''), text);
      b.type = 'button';
      if (label) b.setAttribute('aria-label', label);
      return b;
    }
    function inUI(n) {
      if (!n) return false;
      if (n === host) return true;
      var r = n.getRootNode ? n.getRootNode() : null;
      return r === shadow;
    }
    var norm = function (s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); };
    var narrow = function () { return w.innerWidth < NARROW; };
    var str = function (v) { return typeof v === 'string' ? v : v == null ? '' : String(v); };
    var rtf = typeof Intl !== 'undefined' && Intl.RelativeTimeFormat ? new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' }) : null;
    function ago(iso) {
      var t = Date.parse(iso);
      if (!isFinite(t)) return '';
      var s = Math.round((t - Date.now()) / 1000), a = Math.abs(s);
      if (a < 45 || !rtf) return a < 45 ? 'just now' : new Date(t).toLocaleDateString('en-US');
      if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
      if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
      if (a < 86400 * 30) return rtf.format(Math.round(s / 86400), 'day');
      return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    }
    var authorOf = function (r) { return norm(r && r.author) || 'Someone'; };
    var initial = function (name) { return (Array.from(norm(name))[0] || '?').toLocaleUpperCase('en-US'); };
    function avatar(name) {
      var s = h('span', 'av', initial(name));
      s.setAttribute('aria-hidden', 'true');
      return s;
    }
    var keepSelection = function (b) { b.addEventListener('mousedown', function (e) { e.preventDefault(); }); };
    var announce = function (msg) { live.textContent = ''; setTimeout(function () { live.textContent = msg; }, 50); };
    function isTyping(el) {
      while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
      return !!el && el.nodeType === 1 && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
    }
    function cleanUrl() {
      try {
        var u = new URL(w.location.href);
        u.hash = '';
        u.searchParams.delete(KEY);
        u.searchParams.delete('_4sa_nt');
        u.searchParams.delete('_4sa_changes');
        return u.toString();
      } catch (e) { return w.location.pathname; }
    }

    /* One call to the route. Resolves { status, data }; status 0 when the network failed. Never rejects. */
    function call(method, query, body, type, timeout) {
      var ctl = typeof AbortController === 'function' ? new AbortController() : null;
      var timer = ctl ? setTimeout(function () { ctl.abort(); }, timeout || 20000) : 0;
      var o = { method: method, credentials: 'same-origin', headers: {} };
      if (ctl) o.signal = ctl.signal;
      if (body != null) { o.body = body; o.headers['content-type'] = type || 'application/json'; }
      return fetch(API + query, o).then(function (res) {
        return res.text().then(function (t) {
          var j = null;
          try { j = t ? JSON.parse(t) : null; } catch (e) { j = null; }
          return { status: res.status, data: j };
        });
      }).catch(function () { return { status: 0, data: null }; }).then(function (r) {
        clearTimeout(timer);
        if (r.status === 401) signedOut();
        return r;
      });
    }
    var postJson = function (action, payload) { return call('POST', '?action=' + action, JSON.stringify(payload)); };

    /* ---------- anchors ---------- */
    var SKIP_DATA = /^data-(astro|state|armed|input|highlighted|disabled|orientation|side|align|review|rc-|motion|open|active|loaded)/;
    var stableId = function (id) { return !/[:«»]/.test(id) && !/^(radix-|astro-|react-)/.test(id); };
    function unique(sel) { try { return d.querySelectorAll(sel).length === 1; } catch (e) { return false; } }
    function hookFor(n) {
      if (n.id && stableId(n.id)) {
        var sel = '#' + CSS.escape(n.id);
        if (unique(sel)) return sel;
      }
      var attrs = Array.prototype.slice.call(n.attributes);
      for (var i = 0; i < attrs.length; i++) {
        var a = attrs[i];
        if (a.name.indexOf('data-') !== 0 || SKIP_DATA.test(a.name) || a.value.length > 120) continue;
        var s = a.value ? n.localName + '[' + a.name + '="' + CSS.escape(a.value) + '"]' : n.localName + '[' + a.name + ']';
        if (unique(s)) return s;
      }
      return null;
    }
    function cssPath(el) {
      var steps = [], n = el;
      while (n && n !== d.documentElement) {
        var hook = hookFor(n);
        if (hook) { steps.unshift(hook); return steps.join(' > '); }
        if (n === d.body) { steps.unshift('body'); return steps.join(' > '); }
        var tag = n.localName, i = 1;
        for (var s = n.previousElementSibling; s; s = s.previousElementSibling) if (s.localName === tag) i++;
        steps.unshift(tag + ':nth-of-type(' + i + ')');
        n = n.parentElement;
      }
      return steps.join(' > ') || 'body';
    }
    function contextFor(el) {
      var sec = el.closest('section, header, footer, aside, article, nav, main');
      var head = sec ? sec.querySelector('h1, h2, h3, h4') : null;
      if (!head) {
        var all = d.querySelectorAll('h1, h2, h3, h4');
        for (var i = 0; i < all.length; i++) if (all[i].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) head = all[i];
      }
      var label = sec ? (sec.getAttribute('aria-label') || (sec.id && stableId(sec.id) ? '#' + sec.id : '') || sec.localName) : '';
      var ctx = { route: w.location.pathname, url: cleanUrl() };
      var heading = head ? norm(head.textContent).slice(0, 160) : '';
      if (heading) ctx.heading = heading;
      if (label) ctx.section = label.slice(0, 160);
      return ctx;
    }
    function byPath(path) {
      try {
        var el = d.querySelector(path);
        return el && !inUI(el) ? el : null;
      } catch (e) { return null; }
    }
    function byText(snippet) {
      var want = norm(snippet);
      if (want.length < 3) return null;
      var best = null, bestLen = Infinity, els = d.body.querySelectorAll('*');
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (/^(script|style|noscript|template)$/.test(el.localName) || inUI(el)) continue;
        var t = norm(el.textContent);
        if (t.indexOf(want) !== 0) continue;
        /* Shortest text wins; on a tie, the deeper element, so the pin stays on what was commented on. */
        if (t.length < bestLen || (t.length === bestLen && best && best.contains(el))) { best = el; bestLen = t.length; }
      }
      return best;
    }
    function findRange(scope, quote) {
      if (!quote) return null;
      var nodes = [], all = '', walk = d.createTreeWalker(scope, NodeFilter.SHOW_TEXT), t;
      while ((t = walk.nextNode())) {
        if (inUI(t)) continue;
        var p = t.parentElement;
        if (p && /^(script|style|noscript)$/.test(p.localName)) continue;
        nodes.push(t);
        all += t.data;
      }
      var at = all.indexOf(quote);
      if (at === -1) return null;
      var end = at + quote.length, r = d.createRange(), off = 0, started = false;
      for (var i = 0; i < nodes.length; i++) {
        var len = nodes[i].data.length;
        if (!started && at < off + len) { r.setStart(nodes[i], at - off); started = true; }
        if (started && end <= off + len) { r.setEnd(nodes[i], end - off); return r; }
        off += len;
      }
      return null;
    }
    function resolve(a) {
      if (!a || typeof a !== 'object') return null;
      if (a.type === 'text') {
        var scopes = [a.path ? byPath(str(a.path)) : null, d.body];
        for (var i = 0; i < scopes.length; i++) {
          if (!scopes[i]) continue;
          var range = findRange(scopes[i], str(a.quote));
          if (range) {
            var c = range.commonAncestorContainer;
            return { el: c.nodeType === 1 ? c : c.parentElement, range: range };
          }
        }
        return null;
      }
      if (a.type === 'pin') {
        var el = (a.path && byPath(str(a.path))) || byText(str(a.text));
        return el ? { el: el } : null;
      }
      return null;
    }
    function elementAt(x, y) {
      var hits = d.elementsFromPoint(x, y), el = null;
      for (var i = 0; i < hits.length; i++) if (!inUI(hits[i])) { el = hits[i]; break; }
      while (el && el !== d.body) {
        var r = el.getBoundingClientRect();
        if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom && r.width > 0 && r.height > 0) break;
        el = el.parentElement;
      }
      if (!el || el === d.documentElement) el = d.body;
      return el;
    }
    function pinAnchorAt(x, y) {
      var el = elementAt(x, y);
      if (!el) return null;
      var r = el.getBoundingClientRect();
      var clamp = function (v) { return Math.min(1, Math.max(0, v)); };
      var round = function (v) { return Math.round(v * 10000) / 10000; };
      return {
        anchor: { type: 'pin', path: cssPath(el), xPct: round(clamp(r.width ? (x - r.left) / r.width : 0.5)), yPct: round(clamp(r.height ? (y - r.top) / r.height : 0.5)),
          text: norm(el.textContent).slice(0, 80), ctx: contextFor(el) },
        target: { el: el }
      };
    }
    function textAnchorFrom(range) {
      var quote = range.toString().trim().slice(0, 400);
      if (quote.length < 2) return null;
      var c = range.commonAncestorContainer, hostEl = c.nodeType === 1 ? c : c.parentElement;
      if (!hostEl || inUI(hostEl)) return null;
      var found = findRange(hostEl, quote);
      return { anchor: { type: 'text', quote: quote, path: cssPath(hostEl), ctx: contextFor(hostEl) }, target: { el: hostEl, range: found || range } };
    }
    /* A stored fraction: 0 to 1 (a number over 1 is read as a percentage). */
    var frac = function (v) { v = Number(v); if (!isFinite(v)) return 0.5; if (v > 1) v = v / 100; return Math.min(1, Math.max(0, v)); };
    function pointOf(a, t) {
      if (!t || !t.el.isConnected) return null;
      if (a.type === 'text' && t.range) {
        var f = t.range.getClientRects()[0];
        if (f && (f.width || f.height)) return { x: f.left, y: f.top };
      }
      if (typeof t.el.checkVisibility === 'function' && !t.el.checkVisibility({ visibilityProperty: true })) return null;
      var r = t.el.getBoundingClientRect();
      if (!r.width && !r.height) return null;
      if (a.type === 'pin') return { x: r.left + frac(a.xPct) * r.width, y: r.top + frac(a.yPct) * r.height };
      return { x: r.left, y: r.top };
    }
    function boxOf(t) {
      if (!t || !t.el.isConnected) return null;
      if (t.range) { var rr = t.range.getBoundingClientRect(); if (rr.width || rr.height) return rr; }
      var r = t.el.getBoundingClientRect();
      return r.width || r.height ? r : null;
    }

    /* ---------- DOM ---------- */
    var rv = h('aside', 'rv');
    rv.setAttribute('aria-label', 'Review comments');

    var layer = h('div', 'layer');
    var hover = h('div', 'hover'); hover.hidden = true;
    var flash = h('div', 'flash'); flash.hidden = true;
    var tip = h('div', 'was'); tip.hidden = true;
    layer.append(hover, flash, tip);

    var catcher = h('div', 'catch'); catcher.hidden = true;
    catcher.setAttribute('aria-hidden', 'true');

    var live = h('div', 'sr');
    live.setAttribute('role', 'status');

    var toggle = button('pri toggle', 'Comments');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', 'rv-panel');
    keepSelection(toggle);

    var pop = h('div', 'pop'); pop.hidden = true;
    pop.id = 'rv-pop';
    pop.tabIndex = -1;
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-modal', 'false');
    pop.setAttribute('aria-labelledby', 'rv-pop-title');

    var panel = h('section', 'panel'); panel.hidden = true;
    panel.id = 'rv-panel';
    panel.setAttribute('aria-labelledby', 'rv-title');
    var head = h('div', 'head');
    var title = h('h2', '', 'Comments on this page');
    title.id = 'rv-title';
    title.tabIndex = -1;
    var closeBtn = button('icon', null, 'Close comments');
    closeBtn.innerHTML = X_SVG;
    head.append(title, closeBtn);
    var tools = h('div', 'tools');
    var addBtn = button('pri', 'Add comment');
    keepSelection(addBtn);
    var addHint = h('p', 'hint');
    var keyHint = h('p', 'hint');
    keyHint.append('Shortcut: press ', h('kbd', '', 'C'), ' anywhere on the page.');
    tools.append(addBtn, addHint, keyHint);
    var status = h('div', 'status');
    status.setAttribute('role', 'status');
    var scroll = h('div', 'scroll');
    var list = h('ol', 'list');
    list.setAttribute('aria-label', 'Comments');
    var missingWrap = h('div', 'missing'); missingWrap.hidden = true;
    var missingTitle = h('h3', '', 'Not found on this version');
    missingTitle.id = 'rv-missing';
    var missingHint = h('p', 'hint', 'What these were left on has changed, so they are not shown on the page.');
    var missingList = h('ol', 'list');
    missingList.setAttribute('aria-labelledby', 'rv-missing');
    missingWrap.append(missingTitle, missingHint, missingList);
    scroll.append(list, missingWrap);
    panel.append(head, tools, status, scroll);

    var banner = h('div', 'banner'); banner.hidden = true;
    banner.setAttribute('role', 'status');
    var bannerText = h('span', '');
    var bannerCancel = button('', 'Cancel');
    banner.append(bannerText, bannerCancel);

    var composer = h('form', 'comp'); composer.hidden = true;
    composer.noValidate = true;
    composer.setAttribute('aria-labelledby', 'rv-compose-title');
    var cTitle = h('p', 't', 'New comment');
    cTitle.id = 'rv-compose-title';
    var cQuote = h('p', 'quote'); cQuote.hidden = true;
    var bodyLabel = h('label', '', 'Comment');
    bodyLabel.htmlFor = 'rv-body';
    var bodyInput = h('textarea', '');
    bodyInput.id = 'rv-body';
    bodyInput.rows = 3;
    bodyInput.maxLength = BODY_MAX;
    bodyInput.placeholder = 'What should change here? Enter posts, Shift+Enter adds a line.';
    var attachRow = h('div', 'attach');
    var attachBtn = button('', null);
    attachBtn.innerHTML = CLIP_SVG;
    attachBtn.append('Attach');
    var attachHint = h('p', 'hint', coarse.matches ? 'Photos or PDFs, up to 4, 10 MB each.' : 'Or paste or drop. Photos or PDFs, up to 4, 10 MB each.');
    attachRow.append(attachBtn, attachHint);
    var fileInput = h('input', '');
    fileInput.type = 'file';
    fileInput.multiple = true;
    fileInput.hidden = true;
    fileInput.tabIndex = -1;
    fileInput.setAttribute('aria-hidden', 'true');
    fileInput.accept = 'image/png,image/jpeg,image/gif,image/webp,application/pdf' + (coarse.matches ? '' : ',image/heic,image/heif,.heic,.heif');
    var tiles = h('ul', 'tiles'); tiles.hidden = true;
    tiles.setAttribute('aria-label', 'Files to attach');
    var cError = h('p', 'err'); cError.hidden = true;
    cError.id = 'rv-error';
    cError.setAttribute('role', 'alert');
    var cRow = h('div', 'row');
    var post = h('button', 'btn pri', 'Post');
    post.type = 'submit';
    var cancel = button('', 'Cancel');
    cRow.append(post, cancel);
    composer.append(cTitle, cQuote, bodyLabel, bodyInput, attachRow, tiles, fileInput, cError, cRow);

    /* What changed: the removed chip and its list, and the Show changes switch. Shown only when there is something. */
    var chg = h('div', 'chg'); chg.hidden = true;
    var rmBox = h('div', 'rmbox'); rmBox.hidden = true;
    rmBox.id = 'rv-removed';
    rmBox.setAttribute('data-rv-removed', '');
    var rmList = h('ul', '');
    rmList.setAttribute('aria-label', 'Removed from this page');
    rmBox.append(rmList);
    var chip = button('rmchip', ''); chip.hidden = true;
    chip.setAttribute('aria-expanded', 'false');
    chip.setAttribute('aria-controls', 'rv-removed');
    var sw = button('sw', null); sw.hidden = true;
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', 'true');
    var track = h('span', 'track');
    track.setAttribute('aria-hidden', 'true');
    track.append(h('i', ''));
    sw.append(track, 'Show changes');
    var chgRow = h('div', 'chgrow');
    chgRow.append(chip, sw);
    chg.append(rmBox, chgRow);

    rv.append(layer, catcher, toggle, pop, panel, banner, composer, chg, live);
    shadow.appendChild(rv);
    d.body.appendChild(host);

    /* ---------- state ---------- */
    var entries = [];
    var loaded = false;
    var lastSig = '';
    var picking = false;
    var draft = null;
    var pendingSel = null;
    var flashTarget = null;
    var raf = 0;
    var activeId = null;
    var pending = [];
    var ended = false;
    var loading = false;
    var poll = 0;
    var marks = [];
    var markStyle = null;
    var showing = true;
    var tipFor = null;

    var findEntry = function (id) { if (id == null) return null; for (var i = 0; i < entries.length; i++) if (String(entries[i].row.id) === id) return entries[i]; return null; };

    /* "Your sign-in ended. Sign in again at /admin." The link opens a new tab, so the draft here stays. */
    function signInNote() {
      var f = d.createDocumentFragment(), a = h('a', '', '/admin');
      a.href = '/admin/';
      a.target = '_blank';
      a.rel = 'noopener';
      f.append('Your sign-in ended. Sign in again at ', a, '.');
      return f;
    }
    function signedOut() {
      if (!ended) {
        ended = true;
        try { d.cookie = 'a_review=; Path=/; Max-Age=0; SameSite=Lax; Secure'; } catch (e) { /* nothing to clear */ }
        if (poll) { clearInterval(poll); poll = 0; }
      }
      setStatus(signInNote());
      if (draft) showError(signInNote());
    }

    /* ---------- rendering ---------- */
    function setStatus(msg, retry) {
      status.textContent = '';
      if (!msg) return;
      var p = h('p', 'note');
      p.append(msg);
      status.append(p);
      if (retry) {
        var b = button('quiet', 'Try again');
        b.onclick = function () { setStatus('Loading comments.'); load(true); };
        status.append(b);
      }
    }
    function renderToggle() {
      var n = entries.length;
      toggle.textContent = loaded ? 'Comments (' + n + ')' : 'Comments';
      toggle.setAttribute('aria-label', loaded ? 'Comments, ' + n + ' open on this page' : 'Comments');
    }
    function renderAddHint() {
      keyHint.hidden = coarse.matches;
      if (pendingSel) addHint.textContent = 'Your selected text will be quoted: "' + norm(pendingSel.toString()).slice(0, 120) + '"';
      else addHint.textContent = (coarse.matches ? 'Tap Add comment, then tap the spot on the page.' : 'Click Add comment, then click the spot on the page.') + ' Or select text first to quote it.';
    }
    /* The attachment's address is always the route's own file link, whatever the row says. */
    function fileUrl(f) {
      var u = str(f && f.url);
      return /^\/admin\/api\/review\?file=[\w-]+$/.test(u) ? u : API + '?file=' + encodeURIComponent(str(f && f.id));
    }
    function fileChip(f) {
      var name = str(f.filename) || 'file', label = f.type === 'application/pdf' ? 'PDF: ' + name : name;
      var a = h('a', 'chip', label);
      a.href = fileUrl(f);
      a.target = '_blank';
      a.rel = 'noopener';
      a.setAttribute('aria-label', label + ', opens in a new tab');
      return a;
    }
    function fileThumb(f) {
      var name = str(f.filename) || 'image';
      var a = h('a', 'thumb');
      a.href = fileUrl(f);
      a.target = '_blank';
      a.rel = 'noopener';
      a.setAttribute('aria-label', 'Open ' + name + ' in a new tab');
      var img = h('img', '');
      img.alt = name;
      img.width = 80;
      img.height = 80;
      img.addEventListener('error', function () { a.replaceWith(fileChip(f)); });
      img.src = fileUrl(f);
      a.append(img);
      return a;
    }
    function filesBlock(r) {
      var files = Array.isArray(r.attachments) ? r.attachments.filter(function (f) { return f && typeof f === 'object'; }) : [];
      if (!files.length) return null;
      var wrap = h('div', 'files'), img = function (f) { return /^image\//.test(str(f.type)); };
      files.forEach(function (f) { if (img(f)) wrap.append(fileThumb(f)); });
      files.forEach(function (f) { if (!img(f)) wrap.append(fileChip(f)); });
      return wrap;
    }
    function whoLine(r) {
      var top = h('div', 'who'), when = h('time', '', ago(r.created_at));
      when.dateTime = str(r.created_at);
      top.append(avatar(authorOf(r)), h('b', '', authorOf(r)), when);
      return top;
    }
    function contextLine(r) {
      var c = r.anchor && r.anchor.ctx, heading = c && norm(c.heading);
      return heading ? h('p', 'in', 'In: ' + heading) : null;
    }
    function quoteLine(r) {
      return r.anchor && r.anchor.type === 'text' && str(r.anchor.quote) ? h('p', 'quote', '"' + str(r.anchor.quote) + '"') : null;
    }
    function commentParts(el, r) {
      var c = contextLine(r), q = quoteLine(r), f;
      if (c) el.append(c);
      if (q) el.append(q);
      el.append(h('p', 'body', str(r.body)));
      f = filesBlock(r);
      if (f) el.append(f);
    }
    /* Resolve, and Delete when the server says this person posted it. Delete asks once inline. */
    function actions(r, extra) {
      var wrap = h('div', 'acts');
      var err = h('p', 'err'); err.hidden = true;
      err.setAttribute('role', 'alert');
      var fail = function (msg) { err.textContent = ''; err.append(msg); err.hidden = false; };
      var who = authorOf(r);
      var resolveBtn = button('', 'Resolve', 'Resolve comment from ' + who);
      resolveBtn.setAttribute('data-rv-resolve', str(r.id));
      var delBtn = r.mine === true ? button('quiet', 'Delete', 'Delete your comment') : null;
      if (delBtn) delBtn.setAttribute('data-rv-delete', str(r.id));
      var idle = function () { wrap.replaceChildren.apply(wrap, (extra || []).concat([resolveBtn], delBtn ? [delBtn] : [], [err])); };
      var busy = function (b, on, text) { b.disabled = on; b.textContent = text; };
      resolveBtn.onclick = function () {
        err.hidden = true;
        busy(resolveBtn, true, 'Resolving');
        postJson('resolve', { id: r.id }).then(function (res) {
          busy(resolveBtn, false, 'Resolve');
          if (res.status === 200 || res.status === 404) { removeComment(r.id, 'Comment resolved.'); return; }
          fail(res.status === 401 ? signInNote() : res.status === 429 ? BUSY : res.status === 0 ? OFFLINE : 'Could not resolve it. Try again.');
          resolveBtn.focus();
        });
      };
      if (delBtn) delBtn.onclick = function () {
        var q = h('p', 'q', 'Delete this comment?');
        var yes = button('danger', 'Delete');
        yes.setAttribute('data-rv-confirm', '');
        var no = button('', 'Cancel');
        no.onclick = function () { err.hidden = true; idle(); delBtn.focus(); };
        yes.onclick = function () {
          err.hidden = true;
          yes.disabled = no.disabled = true;
          yes.textContent = 'Deleting';
          postJson('delete', { id: r.id }).then(function (res) {
            yes.disabled = no.disabled = false;
            yes.textContent = 'Delete';
            if (res.status === 200 || res.status === 404) { removeComment(r.id, 'Comment deleted.'); return; }
            fail(res.status === 401 ? signInNote() : res.status === 403 ? 'Only the person who posted it can delete it.' : res.status === 429 ? BUSY : res.status === 0 ? OFFLINE : 'Could not delete it. Try again.');
            yes.focus();
          });
        };
        wrap.replaceChildren(q, yes, no, err);
        no.focus();
      };
      idle();
      return wrap;
    }
    function renderList() {
      list.textContent = '';
      missingList.textContent = '';
      if (!loaded) { missingWrap.hidden = true; return; }
      var notes = entries.filter(function (e) { return e.note; });
      var found = entries.filter(function (e) { return !e.note && e.target; }), lost = entries.filter(function (e) { return !e.note && !e.target; });
      if (!found.length && !notes.length) list.append(h('li', 'empty', entries.length ? 'None of the comments on this page could be placed.' : 'No comments on this page yet.'));
      notes.forEach(function (e) {
        var li = h('li', 'item');
        li.setAttribute('data-rv-item', str(e.row.id));
        li.setAttribute('data-rv-note', '');
        li.append(whoLine(e.row), h('p', 'note-on', 'Note on this page'));
        commentParts(li, e.row);
        li.append(actions(e.row));
        list.append(li);
      });
      found.forEach(function (e) {
        var li = h('li', 'item');
        li.setAttribute('data-rv-item', str(e.row.id));
        li.append(whoLine(e.row));
        commentParts(li, e.row);
        var show = button('quiet', 'Show', 'Show comment ' + e.num + ' on the page');
        show.onclick = function () { showEntry(e); };
        li.append(actions(e.row, [show]));
        list.append(li);
      });
      missingWrap.hidden = !lost.length;
      lost.forEach(function (e) {
        var li = h('li', 'item');
        li.setAttribute('data-rv-item', str(e.row.id));
        li.setAttribute('data-rv-missing', '');
        li.append(whoLine(e.row));
        commentParts(li, e.row);
        li.append(actions(e.row));
        missingList.append(li);
      });
    }
    function makePin(label, isDraft) {
      var b = h('button', 'pin' + (isDraft ? ' draft' : ''));
      b.type = 'button';
      var dot = avatar(label);
      if (isDraft) dot.textContent = '+';
      b.append(dot);
      layer.append(b);
      return b;
    }
    function renderPins() {
      entries.forEach(function (e) { if (e.pin) e.pin.remove(); e.pin = null; });
      var n = entries.length;
      entries.forEach(function (e) {
        if (!e.target) return;
        var id = str(e.row.id), b = makePin(authorOf(e.row));
        b.setAttribute('data-rv-pin', id);
        b.setAttribute('aria-label', 'Comment ' + e.num + ' of ' + n + ', from ' + authorOf(e.row));
        b.setAttribute('aria-haspopup', 'dialog');
        b.setAttribute('aria-controls', 'rv-pop');
        b.setAttribute('aria-expanded', String(activeId === id));
        b.onclick = function () {
          if (activeId === id) closePopover(true);
          else { var cur = findEntry(id); if (cur) openPopover(cur); }
        };
        e.pin = b;
      });
      var act = findEntry(activeId);
      if (activeId && !(act && act.pin)) closePopover(false);
      kick();
    }
    function renderAll() { renderToggle(); renderAddHint(); renderList(); renderPins(); }

    /* ---------- the card ---------- */
    function renderPop(e) {
      var r = e.row;
      pop.replaceChildren();
      var top = h('div', 'top'), meta = h('div', 'meta'), who = h('b', '', authorOf(r)), when = h('time', '', ago(r.created_at));
      who.id = 'rv-pop-title';
      when.dateTime = str(r.created_at);
      meta.append(who, when);
      var x = button('icon x', null, 'Close comment');
      x.innerHTML = X_SVG;
      x.onclick = function () { closePopover(true); };
      top.append(avatar(authorOf(r)), meta, x);
      pop.append(top);
      commentParts(pop, r);
      pop.append(actions(r));
    }
    function openPopover(e, focus) {
      if (!e.pin) return;
      var prev = findEntry(activeId);
      if (prev && prev.pin) prev.pin.setAttribute('aria-expanded', 'false');
      activeId = str(e.row.id);
      pop.setAttribute('data-rv-card', activeId);
      renderPop(e);
      pop.hidden = false;
      e.pin.setAttribute('aria-expanded', 'true');
      positionPop();
      kick();
      if (focus !== false) pop.focus({ preventScroll: true });
    }
    function closePopover(restoreFocus) {
      if (!activeId) return;
      var e = findEntry(activeId);
      activeId = null;
      pop.hidden = true;
      pop.replaceChildren();
      pop.removeAttribute('data-rv-card');
      if (e && e.pin) {
        e.pin.setAttribute('aria-expanded', 'false');
        if (restoreFocus) e.pin.focus({ preventScroll: true });
      }
    }
    /* Beside the bubble: right, else left, else below, else above; kept inside the viewport. */
    function positionPop() {
      var e = findEntry(activeId);
      if (!e || !e.pin || !e.target) return;
      var p = pointOf(e.row.anchor, e.target);
      if (!p) { pop.style.visibility = 'hidden'; return; }
      pop.style.visibility = 'visible';
      var W = w.innerWidth, H = w.innerHeight, M = 16, G = 10, edge = W;
      if (!narrow() && !panel.hidden) edge = Math.min(W, panel.getBoundingClientRect().left);
      var pw = pop.offsetWidth, ph = pop.offsetHeight;
      var bx0 = p.x, bx1 = p.x + PIN_VIS, by0 = p.y - PIN_VIS, by1 = p.y;
      var cx = function (l) { return Math.max(M, Math.min(l, edge - M - pw)); };
      var cy = function (t) { return Math.max(M, Math.min(t, H - M - ph)); };
      var left = cx(bx1 + G), top = cy(by0);
      if (bx1 + G + pw <= edge - M) { left = bx1 + G; top = cy(by0); }
      else if (bx0 - G - pw >= M) { left = bx0 - G - pw; top = cy(by0); }
      else if (by1 + G + ph <= H - M) { left = cx(bx0); top = by1 + G; }
      else if (by0 - G - ph >= M) { left = cx(bx0); top = by0 - G - ph; }
      pop.style.transform = 'translate(' + Math.round(left) + 'px,' + Math.round(top) + 'px)';
    }
    /* A click outside closes the card; a drag outside does not. */
    var downAt = null;
    var outside = function (ev) {
      var path = ev.composedPath ? ev.composedPath() : [];
      for (var i = 0; i < path.length; i++) if (path[i] === pop || (path[i].classList && path[i].classList.contains('pin'))) return false;
      return true;
    };
    d.addEventListener('pointerdown', function (ev) { downAt = activeId && outside(ev) ? { x: ev.clientX, y: ev.clientY } : null; }, true);
    d.addEventListener('pointerup', function (ev) {
      if (!downAt || !activeId) { downAt = null; return; }
      var moved = Math.hypot(ev.clientX - downAt.x, ev.clientY - downAt.y);
      downAt = null;
      if (moved < 6) closePopover(false);
    }, true);

    /* ---------- the frame loop: bubbles follow their anchors while there is something to draw ---------- */
    function place(el, p) {
      if (!p) { el.style.visibility = 'hidden'; return; }
      el.style.visibility = 'visible';
      el.style.transform = 'translate(' + Math.round(p.x - PIN_OX) + 'px,' + Math.round(p.y - PIN_OY) + 'px)';
    }
    function box(el, r, pad) {
      if (!r) { el.hidden = true; return; }
      el.hidden = false;
      el.style.transform = 'translate(' + (r.left - pad) + 'px,' + (r.top - pad) + 'px)';
      el.style.width = r.width + pad * 2 + 'px';
      el.style.height = r.height + pad * 2 + 'px';
    }
    function frame() {
      raf = 0;
      entries.forEach(function (e) {
        if (!e.pin || !e.target) return;
        if (!e.target.el.isConnected) { var t = resolve(e.row.anchor); if (t) e.target = t; }
        place(e.pin, pointOf(e.row.anchor, e.target));
      });
      if (activeId) positionPop();
      if (draft && draft.pin) {
        var p = pointOf(draft.anchor, draft.target);
        place(draft.pin, p);
        if (p && !narrow()) positionComposer(p);
      }
      if (flashTarget) {
        if (performance.now() > flashTarget.until) { flash.hidden = true; flashTarget = null; }
        else box(flash, boxOf(flashTarget.t), 6);
      }
      if (!picking) hover.hidden = true;
      if (tipFor) placeTip();
      kick();
    }
    function kick() {
      if (raf || d.hidden) return;
      var busy = !!draft || !!flashTarget || !!activeId || !!tipFor || entries.some(function (e) { return e.pin; });
      if (busy) raf = requestAnimationFrame(frame);
    }
    d.addEventListener('visibilitychange', function () {
      if (d.hidden && raf) { cancelAnimationFrame(raf); raf = 0; }
      else { kick(); if (!d.hidden) load(); }
    });
    w.addEventListener('resize', kick);

    /* ---------- the panel ---------- */
    function openPanel() {
      panel.hidden = false;
      toggle.setAttribute('aria-expanded', 'true');
      renderAddHint();
      title.focus();
    }
    function closePanel(restoreFocus) {
      panel.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
      pendingSel = null;
      if (restoreFocus !== false) toggle.focus();
    }
    function snapshotSelection() {
      var sel = w.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
      var r = sel.getRangeAt(0);
      if (inUI(r.commonAncestorContainer) || r.toString().trim().length < 2) return;
      pendingSel = r.cloneRange();
    }
    toggle.addEventListener('pointerdown', snapshotSelection);
    addBtn.addEventListener('pointerdown', snapshotSelection);
    toggle.addEventListener('click', function () {
      if (panel.hidden) { snapshotSelection(); openPanel(); }
      else closePanel();
    });
    closeBtn.addEventListener('click', function () { closePanel(); });

    function reveal(e) {
      if (!e.target) return;
      if (narrow()) closePanel(false);
      e.target.el.scrollIntoView({ block: 'center', behavior: reduceMotion.matches ? 'auto' : 'smooth' });
      flashTarget = { t: e.target, until: performance.now() + 1800 };
      kick();
    }
    function showEntry(e) {
      reveal(e);
      var cur = findEntry(str(e.row.id));
      if (cur) openPopover(cur);
    }

    /* ---------- placing a pin ----------
       A transparent layer in the shadow root takes the click, so no page handler sees it and a link under it does not
       navigate. The element under the point is read with elementsFromPoint, skipping this overlay. */
    function startPicking() {
      closePopover(false);
      picking = true;
      catcher.hidden = false;
      bannerText.textContent = coarse.matches ? 'Tap the spot you want to comment on.' : 'Click the spot you want to comment on. Press Escape to cancel.';
      banner.hidden = false;
      bannerCancel.focus();
    }
    function stopPicking() {
      if (!picking) return;
      picking = false;
      catcher.hidden = true;
      banner.hidden = true;
      hover.hidden = true;
    }
    catcher.addEventListener('pointermove', function (ev) {
      if (!picking || ev.pointerType === 'touch') return;
      var el = elementAt(ev.clientX, ev.clientY);
      box(hover, el ? el.getBoundingClientRect() : null, 2);
    });
    catcher.addEventListener('click', function (ev) {
      ev.preventDefault();
      var found = pinAnchorAt(ev.clientX, ev.clientY);
      stopPicking();
      if (found) openComposer(found.anchor, found.target);
    });
    catcher.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
    function beginAdd() {
      snapshotSelection();
      var sel = pendingSel;
      pendingSel = null;
      var fromText = sel ? textAnchorFrom(sel) : null;
      closePanel(false);
      if (fromText) { openComposer(fromText.anchor, fromText.target); return; }
      startPicking();
    }
    addBtn.addEventListener('click', beginAdd);
    bannerCancel.addEventListener('click', function () { stopPicking(); toggle.focus(); });

    /* ---------- the composer ---------- */
    function positionComposer(p) {
      var cw = composer.offsetWidth || 320, ch = composer.offsetHeight || 260;
      var left = p.x + 20 + PIN_VIS;
      if (left + cw > w.innerWidth - 16) left = p.x - 20 - cw;
      left = Math.max(16, Math.min(left, w.innerWidth - 16 - cw));
      var top = Math.max(16, Math.min(p.y - 20 - PIN_VIS, w.innerHeight - 16 - ch));
      composer.style.left = Math.round(left) + 'px';
      composer.style.top = Math.round(top) + 'px';
    }
    function showError(msg) {
      cError.textContent = '';
      if (msg) cError.append(msg);
      cError.hidden = !msg;
      if (msg) bodyInput.setAttribute('aria-describedby', 'rv-error');
      else bodyInput.removeAttribute('aria-describedby');
    }
    function mimeOf(f) {
      var t = str(f.type).toLowerCase();
      if (t) return ALLOWED.indexOf(t) >= 0 ? (t === 'image/heif' ? 'image/heic' : t) : null;
      return TYPES[(str(f.name).split('.').pop() || '').toLowerCase()] || null;
    }
    function fileFace(name, mime) {
      var face = h('div', 'face');
      face.append(h('b', '', mime === 'application/pdf' ? 'PDF' : (name.split('.').pop() || 'File').toUpperCase().slice(0, 5)), h('span', '', name));
      return face;
    }
    function refitComposer() {
      if (!draft || narrow()) return;
      var p = pointOf(draft.anchor, draft.target);
      if (p) positionComposer(p);
    }
    function setProgress(p, f) {
      if (!p.bar) return;
      p.bar.hidden = false;
      var pct = Math.round(Math.max(0, Math.min(1, f)) * 100);
      p.bar.firstChild.style.width = pct + '%';
      p.bar.setAttribute('aria-valuenow', String(pct));
    }
    function renderTiles() {
      tiles.textContent = '';
      tiles.hidden = !pending.length;
      pending.forEach(function (p) {
        var li = h('li', 'tile' + (p.failed ? ' bad' : ''));
        if (p.preview) {
          var img = h('img', '');
          img.alt = p.file.name;
          img.addEventListener('error', function () { img.replaceWith(fileFace(p.file.name, p.mime)); });
          img.src = p.preview;
          li.append(img);
        } else li.append(fileFace(p.file.name, p.mime));
        var bar = h('div', 'bar'); bar.hidden = true;
        bar.setAttribute('role', 'progressbar');
        bar.setAttribute('aria-label', 'Uploading ' + p.file.name);
        bar.setAttribute('aria-valuemin', '0');
        bar.setAttribute('aria-valuemax', '100');
        bar.append(h('i', ''));
        p.bar = bar;
        var x = h('button', 'rm');
        x.type = 'button';
        x.setAttribute('aria-label', 'Remove ' + p.file.name);
        x.innerHTML = '<span><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></span>';
        x.disabled = post.disabled;
        x.onclick = function () {
          if (p.preview) URL.revokeObjectURL(p.preview);
          pending = pending.filter(function (q) { return q !== p; });
          renderTiles();
          showError('');
          attachBtn.focus();
        };
        li.append(bar, x);
        tiles.append(li);
      });
      attachBtn.disabled = post.disabled || pending.length >= MAX_FILES;
      refitComposer();
    }
    function addFiles(files) {
      if (post.disabled || !draft) return;
      var problems = [];
      for (var i = 0; i < files.length; i++) {
        var file = files[i];
        if (pending.length >= MAX_FILES) { problems.push('You can attach ' + MAX_FILES + ' files at most.'); break; }
        var mime = mimeOf(file);
        if (!mime) { problems.push(file.name + ' is not a photo or PDF.'); continue; }
        if (file.size > FILE_BYTES) { problems.push(file.name + ' is over the 10 MB limit.'); continue; }
        pending.push({ file: file, mime: mime, id: null, up: null, failed: false, bar: null, preview: /^image\/(png|jpeg|gif|webp)$/.test(mime) ? URL.createObjectURL(file) : null });
      }
      renderTiles();
      showError(problems.join(' '));
    }
    function clearPending() {
      pending.forEach(function (p) { if (p.preview) URL.revokeObjectURL(p.preview); });
      pending = [];
      renderTiles();
    }

    /* One file: ask for an upload, then send its parts in order. Resolves '' when it is up, a message when it is not,
       or SIGNED_OUT. A part answered 409 resumes where the server says it is; a part that got no answer is sent once more. */
    function uploadOne(p) {
      var name = p.file.name;
      var fail = function (msg) { p.failed = true; if (p.bar) p.bar.hidden = true; return msg; };
      var start = p.up ? Promise.resolve(null) : call('POST', '?action=upload&filename=' + encodeURIComponent(name) + '&size=' + p.file.size);
      return start.then(function (r) {
        if (r) {
          if (r.status === 401) return SIGNED_OUT;
          if (r.status === 429) return fail(BUSY);
          if (r.status === 413) return fail(name + ' is over the 10 MB limit. Remove it and press Post again.');
          if (r.status === 0) return fail(name + ' did not upload. ' + OFFLINE + ' Your text is still here.');
          if (r.status !== 201 || !r.data || !r.data.id) return fail(name + ' could not be uploaded. Remove it and press Post again.');
          var parts = Math.max(1, Math.floor(Number(r.data.parts)) || 1), size = Math.floor(Number(r.data.partBytes)) || Math.ceil(p.file.size / parts);
          p.up = { id: String(r.data.id), parts: parts, partBytes: size, received: 0 };
        }
        p.failed = false;
        var up = p.up, retried = false, resumes = 0;
        var done = function () { p.id = up.id; setProgress(p, 1); return ''; };
        function next() {
          if (!draft) return Promise.resolve('');
          if (up.received >= up.parts) return Promise.resolve(done());
          var n = up.received, blob = p.file.slice(n * up.partBytes, (n + 1) * up.partBytes);
          setProgress(p, n / up.parts);
          return call('POST', '?action=part&id=' + encodeURIComponent(up.id) + '&n=' + n, blob, 'application/octet-stream', 120000).then(function (res) {
            var got = res.data && typeof res.data.received === 'number' ? res.data.received : null;
            if (res.status === 200) {
              retried = false;
              up.received = got == null ? n + 1 : got;
              if (res.data && res.data.complete) { up.received = up.parts; return done(); }
              return next();
            }
            if (res.status === 409 && got != null && resumes < 3) { resumes++; up.received = got; return next(); }
            if (res.status === 401) return SIGNED_OUT;
            if (res.status === 415) { p.up = null; return fail(name + ' is not a real photo or PDF. Remove it and press Post again.'); }
            if (res.status === 413) { p.up = null; return fail(name + ' is over the 10 MB limit. Remove it and press Post again.'); }
            if (res.status === 429) return fail(BUSY);
            // The server dropped this upload (a size mismatch, or it is gone): the next Post starts it again.
            if (res.status === 400 || res.status === 404) { p.up = null; return fail(name + ' did not upload. Press Post to try again. Your text is still here.'); }
            if ((res.status === 0 || res.status >= 500) && !retried) { retried = true; return next(); }
            return fail(name + ' did not upload. Press Post to try again. Your text is still here.');
          });
        }
        return next();
      });
    }
    function uploadPending() {
      var todo = pending.filter(function (p) { return !p.id; }), i = 0;
      function step() {
        if (i >= todo.length || !draft) return Promise.resolve('');
        post.textContent = todo.length > 1 ? 'Uploading ' + (i + 1) + ' of ' + todo.length : 'Uploading';
        return uploadOne(todo[i]).then(function (msg) { if (msg) return msg; i++; return step(); });
      }
      return step();
    }

    attachBtn.addEventListener('click', function () { fileInput.click(); });
    fileInput.addEventListener('change', function () { addFiles(Array.prototype.slice.call(fileInput.files || [])); fileInput.value = ''; });
    composer.addEventListener('paste', function (ev) {
      var files = Array.prototype.slice.call((ev.clipboardData && ev.clipboardData.files) || []);
      if (!files.length) return;
      ev.preventDefault();
      addFiles(files);
    });
    /* While the composer is open the whole window takes a dropped file, so a near miss does not open the file and lose
       the draft. Nothing is touched while it is closed. */
    var dropping = function (ev) { return !!draft && !!ev.dataTransfer && Array.prototype.indexOf.call(ev.dataTransfer.types || [], 'Files') >= 0; };
    d.addEventListener('dragover', function (ev) {
      if (!dropping(ev)) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'copy';
      composer.classList.add('drop');
    }, true);
    d.addEventListener('dragleave', function (ev) { if (!ev.relatedTarget) composer.classList.remove('drop'); }, true);
    d.addEventListener('drop', function (ev) {
      composer.classList.remove('drop');
      if (!dropping(ev)) return;
      ev.preventDefault();
      addFiles(Array.prototype.slice.call(ev.dataTransfer.files || []));
    }, true);

    bodyInput.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing || ev.keyCode === 229) return;
      ev.preventDefault();
      if (composer.requestSubmit) composer.requestSubmit(); else post.click();
    });

    function openComposer(anchor, target) {
      closeComposer(false);
      closePopover(false);
      draft = { anchor: anchor, target: target, pin: null };
      if (anchor.type === 'pin') {
        draft.pin = makePin('+', true);
        draft.pin.setAttribute('aria-label', 'New comment location');
        draft.pin.tabIndex = -1;
      }
      cQuote.textContent = anchor.type === 'text' ? '"' + anchor.quote.slice(0, 200) + '"' : '';
      cQuote.hidden = anchor.type !== 'text';
      bodyInput.value = '';
      clearPending();
      showError(ended ? signInNote() : '');
      composer.hidden = false;
      if (narrow()) { composer.style.left = ''; composer.style.top = ''; }
      else positionComposer(pointOf(anchor, target) || { x: w.innerWidth / 2 - 160, y: w.innerHeight / 3 });
      kick();
      bodyInput.focus();
    }
    function closeComposer(restoreFocus) {
      if (draft && draft.pin) draft.pin.remove();
      draft = null;
      clearPending();
      composer.hidden = true;
      composer.classList.remove('drop');
      post.disabled = false;
      post.textContent = 'Post';
      if (restoreFocus !== false) toggle.focus();
    }
    cancel.addEventListener('click', function () { closeComposer(); });

    composer.addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (!draft || post.disabled) return;
      var body = bodyInput.value.trim();
      if (!body) { showError('Write a comment first.'); bodyInput.focus(); return; }
      showError('');
      post.disabled = true;
      var mine = draft;
      var finish = function (msg) {
        post.disabled = false;
        post.textContent = 'Post';
        renderTiles();
        if (msg) showError(msg === SIGNED_OUT ? signInNote() : msg);
      };
      renderTiles();
      uploadPending().then(function (failed) {
        if (draft !== mine) return;
        if (failed) { finish(failed); return; }
        post.textContent = 'Posting';
        var ids = pending.map(function (p) { return p.id; });
        var payload = { page: pageKey, anchor: draft.anchor, body: body, viewportWidth: w.innerWidth };
        if (ids.length) payload.attachments = ids;
        postJson('comment', payload).then(function (res) {
          if (draft !== mine) return;
          if (res.status === 401) { finish(SIGNED_OUT); return; }
          if (res.status === 429) { finish(BUSY); return; }
          if (res.status === 0) { finish('The comment was not saved. ' + OFFLINE + ' Your text is still here.'); return; }
          if (res.status !== 201 && res.status !== 200) {
            var said = res.data && typeof res.data.message === 'string' ? ' ' + res.data.message.slice(0, 200) : '';
            finish('The comment was not saved.' + said + ' Your text is still here.');
            return;
          }
          var row = res.data && res.data.comment;
          closeComposer(false);
          announce('Comment posted.');
          if (row && row.id != null) {
            addRow(row);
            var added = findEntry(str(row.id));
            if (added && added.pin) { openPopover(added); return; }
          } else load(true);
          openPanel();
        });
      });
    });

    function removeComment(id, said) {
      var key = str(id);
      if (activeId === key) closePopover(false);
      build(entries.map(function (e) { return e.row; }).filter(function (r) { return str(r.id) !== key; }));
      renderAll();
      announce(said);
      if (!panel.hidden) title.focus(); else toggle.focus();
    }

    /* ---------- what changed: the marks from Preview ---------- */
    var isButton = function (el) { return el.localName === 'button' || str(el.getAttribute('role')).trim().toLowerCase() === 'button'; };
    /* A block's own text, as review-blocks.ts reads it: nested text blocks are blocks of their own, and so is a link or
       button inside a link or button. Inside a text block a link or button is part of the block. */
    function blockText(el, isText) {
      var out = '';
      (function walk(n) {
        for (var c = n.firstChild; c; c = c.nextSibling) {
          if (c.nodeType === 3) out += c.data;
          else if (c.nodeType === 1 && !NO_TEXT.test(c.localName) && !TEXT_TAG.test(c.localName) && (isText || !/^(a|button)$/.test(c.localName))) walk(c);
        }
      })(el);
      return norm(out);
    }
    function fileName(src) {
      if (/^\s*(?:data|blob):/i.test(src)) return '';
      var path = src.split(/[?#]/)[0] || '', last = path.slice(path.lastIndexOf('/') + 1).trim();
      try { return decodeURIComponent(last); } catch (e) { return last; }
    }
    /* The blocks of one kind in page order, outside this overlay. A link or button inside a text block, or one that wraps
       a text block, is no block of its own. */
    function candidates(kind) {
      var els = d.body.querySelectorAll(KIND_SEL[kind]), out = [], control = kind === 'button' || kind === 'link';
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (inUI(el) || el.closest('svg,noscript,template')) continue;
        if (control && (isButton(el) !== (kind === 'button') || (el.parentElement && el.parentElement.closest(TEXT_SEL)) || el.querySelector(TEXT_SEL))) continue;
        var text = kind === 'image' ? norm(el.getAttribute('alt')) || norm(fileName(str(el.getAttribute('src')))) : blockText(el, !control);
        out.push({ el: el, text: text, used: false });
      }
      return out;
    }
    /* The server cuts at TEXT_MAX (one short when that would split a surrogate pair): such a bullet matches by prefix. */
    function sameText(want, have) {
      if (want === have) return true;
      if (!want || have.length <= TEXT_MAX || have.slice(0, want.length) !== want) return false;
      return want.length === TEXT_MAX || (want.length === TEXT_MAX - 1 && /[\uD800-\uDBFF]/.test(have.charAt(TEXT_MAX - 1)));
    }
    var quote = function (t) { return '"' + (t.length > QUOTE_MAX ? t.slice(0, QUOTE_MAX) + '...' : t) + '"'; };
    function markChanges(res) {
      var bullets = Array.isArray(res.bullets) ? res.bullets.filter(function (b) { return b && typeof b === 'object' && typeof b.text === 'string' && KIND_SEL.hasOwnProperty(b.what); }) : [];
      var pool = {};
      bullets.forEach(function (b) {
        if (b.change !== 'changed' && b.change !== 'added') return;
        var list = pool[b.what] || (pool[b.what] = candidates(b.what));
        var same = list.filter(function (x) { return sameText(b.text, x.text); });
        var nth = typeof b.nth === 'number' && b.nth >= 0 && Math.floor(b.nth) === b.nth ? same[b.nth] : null;
        var hit = nth && !nth.used ? nth : same.filter(function (x) { return !x.used; })[0];
        if (!hit) return;
        hit.used = true;
        hit.el.classList.add(MARK);
        marks.push({ el: hit.el, was: b.change === 'changed' && typeof b.was === 'string' ? b.was : null });
      });
      if (marks.length) {
        markStyle = d.createElement('style');
        markStyle.setAttribute('data-review-ui', '');
        markStyle.textContent = MARK_CSS;
        (d.head || d.documentElement).appendChild(markStyle);
        sw.hidden = false;
      }
      var n = Math.max(0, Math.floor(Number(res.removed)) || 0);
      if (n > 0) {
        var gone = bullets.filter(function (b) { return b.change === 'removed'; });
        gone.forEach(function (b) { rmList.append(h('li', '', 'Removed ' + b.what + ': ' + (b.what === 'image' ? b.text : quote(b.text)))); });
        var more = n - gone.length;
        if (more > 0) rmList.append(h('li', 'more', 'and ' + more + ' more change' + (more === 1 ? '' : 's')));
        chip.textContent = n + ' removed';
        chip.hidden = false;
      }
      chg.hidden = sw.hidden && chip.hidden;
    }
    function loadChanges() {
      call('GET', '?action=changes&page=' + encodeURIComponent(pageKey)).then(function (r) {
        if (r.status === 200 && r.data && r.data.page && typeof r.data.page === 'object') markChanges(r.data.page);
      });
    }
    /* The innermost mark around a node of the page. */
    function markAt(n) {
      var el = n && n.nodeType === 1 ? n : n && n.parentElement;
      for (; el && el !== d.body; el = el.parentElement) if (el.classList.contains(MARK)) return el;
      return null;
    }
    function wasOf(el) { for (var i = 0; i < marks.length; i++) if (marks[i].el === el) return marks[i].was; return null; }
    function placeTip() {
      if (!tipFor.isConnected) { hideTip(); return; }
      var r = tipFor.getBoundingClientRect(), W = w.innerWidth, H = w.innerHeight, tw = tip.offsetWidth, th = tip.offsetHeight;
      var left = Math.max(16, Math.min(r.left, W - 16 - tw)), top = r.bottom + 10;
      if (top + th > H - 16 && r.top - 10 - th >= 16) top = r.top - 10 - th;
      tip.style.transform = 'translate(' + Math.round(left) + 'px,' + Math.round(top) + 'px)';
    }
    function showTip(el) {
      var was = el && showing ? wasOf(el) : null;
      if (was == null) { hideTip(); return; }
      if (tipFor !== el) { tip.textContent = 'Was: ' + was; tipFor = el; }
      tip.hidden = false;
      placeTip();
      kick();
    }
    function hideTip() { tipFor = null; tip.hidden = true; }
    /* Hover or tap shows the old wording. A finger lifting fires pointerout, so only a tap elsewhere hides it then. */
    d.addEventListener('pointerover', function (ev) { if (marks.length) showTip(markAt(ev.target)); }, true);
    d.addEventListener('pointerout', function (ev) { if (tipFor && ev.pointerType !== 'touch' && !ev.relatedTarget) hideTip(); }, true);
    d.addEventListener('focusin', function (ev) { if (marks.length && !inUI(ev.target)) showTip(markAt(ev.target)); }, true);
    d.addEventListener('focusout', function (ev) { if (tipFor && tipFor.contains(ev.target)) hideTip(); }, true);
    sw.addEventListener('click', function () {
      showing = !showing;
      if (markStyle) markStyle.disabled = !showing;
      sw.setAttribute('aria-checked', String(showing));
      if (!showing) hideTip();
    });
    function closeRemoved(restoreFocus) {
      if (rmBox.hidden) return;
      rmBox.hidden = true;
      chip.setAttribute('aria-expanded', 'false');
      if (restoreFocus) chip.focus();
    }
    chip.addEventListener('click', function () {
      if (!rmBox.hidden) { closeRemoved(false); return; }
      rmBox.hidden = false;
      chip.setAttribute('aria-expanded', 'true');
    });

    /* ---------- keys ---------- */
    /* C adds a comment from anywhere on the page, never while typing in a field. A field inside a closed shadow root
     * (chat widgets often use one) hides itself from the event, so the key is never cancelled here: the browser types
     * it if it can, and the shortcut runs only when that key typed nothing (no beforeinput or input in the same task). */
    function shortcut(ev) {
      if (ev.key !== 'c' && ev.key !== 'C') return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.repeat || ev.isComposing || ev.keyCode === 229) return;
      var path = ev.composedPath ? ev.composedPath() : [];
      if (picking || draft || isTyping(path[0] || ev.target) || isTyping(d.activeElement)) return;
      var typed = false;
      var mark = function () { typed = true; };
      d.addEventListener('beforeinput', mark, true);
      d.addEventListener('input', mark, true);
      setTimeout(function () {
        d.removeEventListener('beforeinput', mark, true);
        d.removeEventListener('input', mark, true);
        if (!typed && !picking && !draft) beginAdd();
      }, 0);
    }
    /* Keys typed in this UI stop at its root, so the page's own shortcuts never see them. */
    rv.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        if (picking) { stopPicking(); toggle.focus(); }
        else if (draft) closeComposer();
        else if (activeId) closePopover(true);
        else if (!rmBox.hidden) closeRemoved(true);
        else if (!panel.hidden) closePanel();
      } else shortcut(ev);
      ev.stopPropagation();
    });
    d.addEventListener('keydown', function (ev) {
      if (inUI(ev.target)) return;
      if (ev.key === 'Escape') {
        if (picking) { ev.preventDefault(); stopPicking(); toggle.focus(); }
        else if (draft) closeComposer();
        else if (activeId) closePopover(true);
        else if (!rmBox.hidden) closeRemoved(true);
        else if (tipFor) hideTip();
        return;
      }
      shortcut(ev);
    }, true);

    /* ---------- data ---------- */
    function build(rows) {
      var sorted = rows.filter(function (r) { return r && typeof r === 'object' && r.id != null; })
        .sort(function (a, b) { return (Date.parse(a.created_at) || 0) - (Date.parse(b.created_at) || 0); });
      entries.forEach(function (e) { if (e.pin) e.pin.remove(); });
      entries = sorted.map(function (row, i) {
        var note = !!row.anchor && row.anchor.type === 'page';
        return { row: row, num: i + 1, note: note, target: note ? null : resolve(row.anchor), pin: null };
      });
      var act = findEntry(activeId);
      if (activeId && act && act.target) renderPop(act);
    }
    function addRow(row) {
      var rows = entries.map(function (e) { return e.row; }).filter(function (r) { return str(r.id) !== str(row.id); });
      rows.push(row);
      build(rows);
      loaded = true;
      lastSig = '';
      renderAll();
    }
    function load(force) {
      if (ended || loading) return Promise.resolve();
      loading = true;
      return call('GET', '?page=' + encodeURIComponent(pageKey)).then(function (r) {
        loading = false;
        if (r.status === 401) return;
        if (r.status !== 200 || !r.data || !Array.isArray(r.data.comments)) {
          if (!loaded || force) setStatus('Comments could not be loaded right now. The page itself still works.', true);
          renderToggle();
          return;
        }
        var sig = JSON.stringify(r.data.comments);
        if (sig === lastSig && loaded && !force) return;
        lastSig = sig;
        build(r.data.comments);
        loaded = true;
        setStatus('');
        renderAll();
      });
    }
    /* Content that renders late can replace what a path pointed at, so anything not found gets one more look. */
    function retryMissing() {
      var changed = false;
      entries.forEach(function (e) { if (!e.target && !e.note) { var t = resolve(e.row.anchor); if (t) { e.target = t; changed = true; } } });
      if (changed) renderAll();
    }

    renderAll();
    load().then(function () { setTimeout(retryMissing, 1500); });
    if (CHANGES) loadChanges();
    poll = setInterval(function () { if (!d.hidden) load(); }, POLL);
    w.addEventListener('focus', function () { load(); });
  }

  var safeBoot = function () {
    try { boot(); } catch (err) { if (w.console) w.console.warn('[review comments] off:', err && err.message); }
  };
  if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', safeBoot);
  else safeBoot();
})();
