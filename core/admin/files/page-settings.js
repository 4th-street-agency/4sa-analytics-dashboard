/* Settings (round 2): Company (the Your site fields as one inline form), Search Console (status, property, sync, disconnect),
   AI platforms (one switch per answer engine, with its health and price), Connections and People.
   Connections is the one place to connect everything, in the order it depends on, as four sections in two columns
   (the section's title and what it is for on the left, its rows on the right; one column when narrow):
     Your site and search   Your site (the domain, brand names and country that Search Console, crawls, audits and AI
                   answer checks look for; it needs attention while it is still the address the dashboard was opened
                   on, or a preview) and Search Console, one line each with a link to their own pages.
     Platforms     Monid (with the month's spend against the cap and the wallet, in one place), the modules Monid can
                   run or their own keys run (embeddings, PageSpeed) and the scheduled jobs (CRON_SECRET).
     Agent access  its own section: the MCP address, the agent keys and Create agent key.
     Dashboard     tracking, database, email, time zone and internal traffic.
   A row is its name and a small status pill, what it does on its own line, the setting names on a quieter line, then
   its buttons.
   Each row has one status (Connected or On, Needs attention, Off), what it unlocks while it is off, and one next step:
   a button when the dashboard can do it, else the setting to add in the hosting settings. An error shows its fix first.
   #/settings/connections?setup=<key> (the links on locked cards) scrolls to that row and focuses it; setup=site opens
   the Your site sheet. Settings reads ctx.status (from /admin/api/status, see Proto.status) and ctx.me, not the period data.
   The Search Console row connects, syncs, picks a property, connects again and disconnects, with the same server flow
   as Content, Search Console: Connect goes to /admin/api/google/connect?to=settings, so Google sends the person back
   here (with ?google=<reason> when it did not finish).
   The Agent access row shows the MCP address with Copy URL, the agent keys from /admin/api/agent-keys (the page's load,
   ctx.x: name, Full or Read only, the first characters, last used, Revoke behind a confirm) and Create agent key. A new
   key is shown once, in a sheet with the URL, the Claude Code command, the Codex command and its config.toml lines, a JSON snippet and the key, each with a copy
   button. Closing the sheet empties it and drops the key. */
(function () {
  const STYLE = `<style>
.pg-settings { display: flex; flex-direction: column; gap: 12px; }
.pg-settings code { font: 500 12px/1.3 ui-monospace, "SF Mono", Menlo, monospace; background: var(--raised); color: var(--ink); padding: 2px 6px; border-radius: 5px; overflow-wrap: anywhere; }
.pg-settings .pgs-list { margin-top: 6px; }
.pg-settings .pgs-sec { display: grid; grid-template-columns: minmax(160px, 220px) minmax(0, 1fr); gap: 12px 40px; padding: 24px 0; border-top: 1px solid var(--line); }
.pg-settings .pgs-sec:first-child { border-top: 0; padding-top: 8px; }
.pg-settings .pgs-sec:last-child { padding-bottom: 8px; }
.pg-settings .pgs-group { font-size: 14px; font-weight: 650; line-height: 1.4; color: var(--ink); margin: 0; }
.pg-settings .pgs-sec-h p { margin: 6px 0 0; font-size: 12.5px; line-height: 1.5; color: var(--ink-3); max-width: 34ch; }
.pg-settings .pgs-sec-rows { min-width: 0; }
.pg-settings .pgs-item { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 16px; padding: 16px 0; border-bottom: 1px solid var(--line); font-size: 14px; line-height: 1.4; align-items: start; border-radius: 2px; }
.pg-settings .pgs-item:last-child { border-bottom: 0; }
.pg-settings .pgs-sec-rows > .pgs-item:first-child { padding-top: 0; }
.pg-settings .pgs-sec-rows > .pgs-item:last-child { padding-bottom: 0; }
.pg-settings .pgs-item:focus { outline: none; }
.pg-settings .pgs-item.pgs-target { animation: pgs-flash 2.4s var(--ease); }
@keyframes pgs-flash { 0%, 40% { background: var(--acc-soft); box-shadow: 0 0 0 8px var(--acc-soft); } 100% { background: transparent; box-shadow: 0 0 0 8px transparent; } }
@media (prefers-reduced-motion: reduce) { .pg-settings .pgs-item.pgs-target { animation: none; background: var(--acc-soft); box-shadow: 0 0 0 8px var(--acc-soft); } }
.pg-settings .pgs-item .name { font-weight: 600; min-width: 0; overflow-wrap: anywhere; }
.pg-settings .pgs-item .pgs-side { display: flex; align-items: center; gap: 10px; justify-self: end; align-self: start; }
.pg-settings .pgs-item .pgs-side .pill { line-height: 1.35; }
.pg-settings .pgs-item .sub { grid-column: 1 / -1; color: var(--ink-2); font-size: 13px; line-height: 1.5; display: flex; flex-direction: column; align-items: flex-start; gap: 4px; min-width: 0; overflow-wrap: anywhere; }
.pg-settings .pgs-item .sub > span:empty { display: none; }
.pg-settings .pgs-item .sub > span:has(> code) { font-size: 12px; color: var(--ink-3); }
.pg-settings .pgs-step { grid-column: 1 / -1; margin: 4px 0 0; font-size: 12.5px; line-height: 1.5; color: var(--ink-2); overflow-wrap: anywhere; }
.pg-settings .pgs-you { font-size: 11px; font-weight: 650; color: var(--acc-ink); background: var(--acc-soft); padding: 2px 6px; border-radius: 5px; margin-left: 6px; }
.pg-settings .pgs-foot { margin-top: 16px; }
.pg-settings .pgs-int { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; margin-top: 10px; font-size: 12.5px; color: var(--ink-2); }
.pg-settings .pgs-int .btn { min-height: 28px; padding: 4px 10px; font-size: 12.5px; }
.pg-settings .pgs-acts { gap: 8px; }
.pg-settings a.btn { text-decoration: none; }
.pg-settings .pgs-msg { grid-column: 1 / -1; font-size: 12.5px; color: var(--ink-2); margin: 4px 0 0; overflow-wrap: anywhere; }
.pg-settings .pgs-msg:empty { display: none; }
.pg-settings .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.pg-settings .pgs-int .btn[aria-checked="true"] { background: var(--acc-soft); color: var(--acc-ink); border-color: transparent; }
.pg-settings .pgs-url { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 10px; }
.pg-settings .pgs-url input { flex: 1 1 240px; min-width: 0; font: 500 12px/1.3 ui-monospace, "SF Mono", Menlo, monospace; }
.pg-settings .pgs-url .btn { min-height: 28px; padding: 4px 10px; font-size: 12.5px; }
.pg-settings .pgs-spend { grid-column: 1 / -1; display: flex; margin: 8px 0 2px; }
.pg-settings .pgs-bar { flex: 0 1 320px; height: 6px; border-radius: 3px; background: var(--raised); overflow: hidden; }
.pg-settings .pgs-bar i { display: block; height: 100%; border-radius: 3px; background: var(--accent); }
.pg-settings .pgs-bar.full i { background: var(--warn-ink); }
.pg-settings .pgs-site { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 16px; font-size: 13.5px; margin: 2px 0 0; }
.pg-settings .pgs-site dt { color: var(--ink-3); }
.pg-settings .pgs-site dd { margin: 0; overflow-wrap: anywhere; }
.pg-settings .pgs-site .muted { font-size: 12.5px; }
.pg-settings .pgs-site-fix { margin: 12px 0 0; font-size: 13px; line-height: 1.5; color: var(--ink-2); max-width: 64ch; }
.pg-settings .pgs-site-acts { margin-top: 12px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.pg-settings .pgs-form { display: grid; max-width: 640px; }
.pg-settings .pgs-field { display: grid; grid-template-columns: 170px minmax(0, 1fr); gap: 6px 24px; align-items: start; padding: 18px 0; border-top: 1px solid var(--line); }
.pg-settings .pgs-field:first-child { border-top: 0; padding-top: 4px; }
.pg-settings .pgs-field > label, .pg-settings .pgs-field > .fl2 { font-size: 13px; font-weight: 600; color: var(--ink); padding-top: 8px; }
.pg-settings .pgs-field input[type="text"], .pg-settings .pgs-field select { width: 100%; max-width: 100%; }
.pg-settings .pgs-field.pgs-plain > .fl2 { padding-top: 0; }
.pg-settings .pgs-field.pgs-plain > div { font-size: 14px; color: var(--ink); }
.pg-settings .pgs-help { font-size: 12.5px; color: var(--ink-3); margin: 6px 0 0; line-height: 1.4; }
.pg-settings .pgs-chips { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; min-height: 38px; padding: 4px 6px; border: 1px solid var(--line-2, var(--line)); border-radius: 10px; background: var(--card); }
.pg-settings .pgs-chips .chip { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; padding: 4px 6px 4px 9px; border-radius: 7px; background: var(--raised); }
.pg-settings .pgs-chips .chip button { border: 0; background: transparent; color: var(--ink-3); cursor: pointer; min-width: 24px; min-height: 24px; border-radius: 5px; display: grid; place-items: center; font-size: 14px; line-height: 1; padding: 0; }
.pg-settings .pgs-chips .chip button:hover { background: var(--line); color: var(--ink); }
.pg-settings .pgs-chips input::placeholder { color: var(--ink-2); opacity: 1; }
.pg-settings .pgs-chips input { border: 0 !important; height: 28px !important; padding: 0 4px !important; flex: 1; min-width: 90px; width: auto !important; outline: none; background: transparent; color: var(--ink); font: inherit; }
.pg-settings .pgs-plats { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 12px; }
.pg-settings .pgs-plat { border: 1px solid var(--line); border-radius: 14px; padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; min-width: 0; background: var(--card); }
.pg-settings .pgs-plat.off { background: var(--raised); }
.pg-settings .pgs-ph { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-weight: 600; font-size: 14px; }
.pg-settings .tog { position: relative; width: 40px; height: 24px; min-width: 40px; border-radius: 12px; border: 0; background: var(--line-2, var(--line)); cursor: pointer; padding: 0; transition: background-color .2s; }
.pg-settings .tog::after { content: ""; position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.25); transition: transform .2s; }
.pg-settings .tog[aria-checked="true"] { background: var(--accent); }
.pg-settings .tog[aria-checked="true"]::after { transform: translateX(16px); }
.pg-settings .tog[aria-disabled="true"] { opacity: .6; }
.pg-settings .pgs-hs { display: flex; align-items: center; gap: 6px; font-size: 12.5px; color: var(--ink-2); }
.pg-settings .pgs-hs i { width: 8px; height: 8px; border-radius: 50%; background: var(--ink-3); }
.pg-settings .pgs-hs.ok i { background: var(--good-ink, #1a7f4b); }
.pg-settings .pgs-hs.failing i { background: var(--bad); }
.pg-settings .pgs-pm { font-size: 12.5px; color: var(--ink-3); overflow-wrap: anywhere; }
.pg-settings :is(input[type="text"], select) { font: inherit; font-size: 14px; color: var(--ink); background: var(--card); border: 1px solid var(--line-2); border-radius: 10px; height: 38px; padding: 0 12px; transition: border-color .15s, box-shadow .15s; }
.pg-settings :is(input[type="text"], select):hover { border-color: var(--ink-3); }
.pg-settings :is(input[type="text"], select):focus-visible { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--acc-soft); }
.pg-settings .pgs-url input { height: 32px; padding: 0 10px; border-radius: 8px; background: var(--raised); }
.pg-settings .pgs-chips:focus-within { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--acc-soft); }
.pg-settings .pgs-chips input { font-size: 14px !important; }
.pg-settings .pgs-chips input:hover { border: 0 !important; }
.pg-settings :is(.btn, .tog, a):focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
.pg-settings .pgs-key { background: var(--card); }
.pg-settings .pgs-key .btn { color: var(--ink-2); }
.pg-settings .pgs-key .btn:hover { color: var(--bad); }
.pg-settings .pgs-item .name, .pg-settings .pgs-key-name { font-variant-numeric: tabular-nums; }
@container (max-width: 640px) { .pg-settings .pgs-field { grid-template-columns: 1fr; } .pg-settings .pgs-field > label, .pg-settings .pgs-field > .fl2 { padding-top: 0; } }
@container (max-width: 720px) {
  .pg-settings .pgs-sec { grid-template-columns: minmax(0, 1fr); gap: 14px; padding: 20px 0; }
  .pg-settings .pgs-sec-h p { max-width: none; }
}
@container (max-width: 340px) {
  .pg-settings .pgs-item { grid-template-columns: 1fr; }
  .pg-settings .pgs-item .pgs-side { justify-self: start; }
}
.fx .pgs-help { font-size: 12.5px; color: var(--ink-3); margin-top: 6px; line-height: 1.4; }
.pg-settings .pgs-keys { grid-column: 1 / -1; list-style: none; margin: 10px 0 0; padding: 0; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.pg-settings .pgs-key { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 10px; font-size: 12.5px; min-width: 0; }
.pg-settings .pgs-key-name { font-weight: 600; font-size: 13px; overflow-wrap: anywhere; min-width: 0; }
.pg-settings .pgs-key-meta { display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: center; color: var(--ink-3); flex: 1 1 180px; min-width: 0; }
.pg-settings .pgs-key .btn { margin-left: auto; min-height: 28px; padding: 4px 10px; font-size: 12.5px; }
.fx .pgs-once { font-size: 14px; line-height: 1.5; margin: 0; }
.fx .pgs-rv { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 10px; align-items: start; }
.fx .pgs-rv-l { grid-column: 1 / -1; font-size: 13px; font-weight: 500; }
.fx .pgs-rv code { display: block; min-width: 0; font: 500 12px/1.45 ui-monospace, "SF Mono", Menlo, monospace; padding: 8px 10px; border-radius: 8px; white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-all; }
.fx .pgs-rv .btn { min-height: 34px; }
.fx .pgs-scope { border: 0; margin: 0; padding: 0; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.fx .pgs-scope legend { font-size: 13px; font-weight: 500; margin-bottom: 6px; padding: 0; }
.fx .pgs-scope label { display: grid; grid-template-columns: 18px minmax(0, 1fr); gap: 10px; align-items: start; min-height: 24px; padding: 7px 2px; font-size: 14px; line-height: 1.4; cursor: pointer; }
.fx .pgs-scope input { width: 18px; height: 18px; margin: 1px 0 0; accent-color: var(--accent); }
.pg-settings .pgs-people-add { margin-top: 4px; padding-top: 18px; border-top: 1px solid var(--line); }
.pg-settings .pgs-item .pgs-side .btn { min-height: 28px; padding: 4px 10px; font-size: 12.5px; }
.pg-settings .pgs-form + .pgs-list { margin-top: 4px; padding-top: 18px; border-top: 1px solid var(--line); }
.pg-settings .pgs-people-add label { display: block; font-size: 12.5px; font-weight: 650; color: var(--ink-2); margin-bottom: 6px; }
.pg-settings .pgs-people-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.pg-settings .pgs-people-row input { flex: 1 1 240px; min-width: 0; }
.pg-settings .pgs-people-row input { font: inherit; font-size: 14px; color: var(--ink); background: var(--card); border: 1px solid var(--line-2); border-radius: 10px; height: 38px; padding: 0 12px; transition: border-color .15s, box-shadow .15s; }
.pg-settings .pgs-people-row input:hover { border-color: var(--ink-3); }
.pg-settings .pgs-people-row input:focus-visible { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--acc-soft), 0 0 0 1px var(--accent); }
.fx .pgs-scope small { display: block; color: var(--ink-3); font-size: 12.5px; }
</style>`;
  const wrap = parts => `${STYLE}<div class="pg-settings">${parts.join('')}</div>`;
  const ago = iso => (Proto.ago ? Proto.ago(iso) : String(iso));
  const usd = n => '$' + (Number(n) || 0).toFixed(2);
  const API = (globalThis.AdminConfig && globalThis.AdminConfig.api) || '/admin/api';
  // A setting name in a sentence: every NAME_LIKE_THIS becomes code.
  const codes = (c, s) => c.esc(s).replace(/[A-Z][A-Z0-9_]{2,}/g, m => `<code>${m}</code>`);
  const addStep = (c, names) => `<p class="pgs-step">Add ${codes(c, names)} in your hosting settings, then redeploy.</p>`;
  const STATE = { on: 'good', attention: 'warn', off: 'neutral' };
  const pillOf = (c, kind, word) => c.pill(STATE[kind] || kind, word);

  // Who can sign in: a list from /admin/api/me or /admin/api/status when the server sends one, otherwise a note.
  const personOf = x => typeof x === 'string' ? { who: x } : Array.isArray(x) ? { who: String(x[0]), last: x[2] || x[1] || '' } : x && typeof x === 'object' ? { who: String(x.email || x.who || ''), last: x.lastSignIn || x.last_sign_in || '', source: x.source || '', addedBy: x.addedBy || '', addedAt: x.addedAt || '' } : { who: '' };
  // The list after an Add or Remove answer, for the person signed in; the page redraws from it and keeps it across pages.
  // It is kept with the list it replaced (from me or status), so a newer list from the server wins over it.
  let peopleNow = null, peopleMsg = '', peopleCtx = null;
  const peopleFrom = ctx => {
    const { status, me } = ctx, src = (status && status.people) || (me && me.people) || null;
    const you = me && me.email ? me.email.toLowerCase() : '';
    const fresh = !!peopleNow && peopleNow.you === you && peopleNow.src === src;
    return { you, src, raw: fresh ? peopleNow.list : (src || []) };
  };
  const sub = (c, p) => {
    const isDomain = p.who.startsWith('@'), tail = p.last ? `Last sign-in ${c.esc(p.last)}` : '';
    if (!p.source) return isDomain ? 'Domain rule. Each person signs in on their own.' : p.last ? `Last sign-in ${c.esc(p.last)}` : 'Can sign in';
    if (p.source === 'domain') return tail || 'Can sign in';
    const head = p.source === 'added' ? `Added by ${c.esc(p.addedBy)}${p.addedAt ? `, ${c.esc(p.addedAt)}` : ''}` : isDomain ? 'Domain rule. Each person signs in on their own.' : 'Set in hosting';
    return head + (tail ? `. ${tail}` : '');
  };
  const addForm = c => `<form class="pgs-people-add" data-people-add novalidate>
      <label for="people-email">Add person</label>
      <div class="pgs-people-row"><input id="people-email" type="email" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="name@example.com" data-people-email>${c.btn('Add', { kind: 'primary', attrs: 'type="submit"' })}</div>
      ${c.muted('They can sign in at their next visit with a link sent to this address. No email is sent now.')}
      <p class="pgs-msg" role="status" aria-live="polite">${c.esc(peopleMsg)}</p></form>`;
  function peopleBody(ctx) {
    const { c, me } = ctx;
    const { you, raw } = peopleFrom(ctx);
    const list = raw.map(personOf).filter(p => p.who);
    const mine = Proto.meNow && Proto.meNow(), review = !!(mine && mine.reviewSite === true);
    const days = (mine && mine.sessionDays) || 30;
    const note = c.muted(`People sign in with a link sent to their email. A browser stays signed in for ${days} days after its last visit to the dashboard. The sign-in page gives the same answer whether or not an address is allowed, so it never shows who has access.`) +
      `<div class="pgs-int">${c.btn('Sign out of every browser', { attrs: 'type="button" data-signout-all' })}</div>`;
    const form = review ? '' : addForm(c);
    if (!list.length) {
      return (you ? `<p>You are signed in as <strong>${c.esc(me.email)}</strong>.</p>` : '') +
        c.muted(`Who can sign in is set on the server by <code>ANALYTICS_ALLOWLIST</code>, a comma separated list of email addresses and <code>@domain</code> entries. Change it in your hosting settings, then redeploy.${review ? '' : ' You can also add one person at a time below.'}`) + form + `<div class="pgs-foot">${note}</div>`;
    }
    return `<div class="pgs-list">${list.map(p => {
      const who = p.who, isDomain = who.startsWith('@');
      // Remove only for someone added here, never for yourself, and never on the review site.
      const rm = !review && p.source === 'added' && who.toLowerCase() !== you ? `<span class="pgs-side"><button type="button" class="btn" data-people-remove="${c.esc(who)}" aria-label="Remove ${c.esc(who)}">Remove</button></span>` : '';
      return `<div class="pgs-item"><div class="name">${isDomain ? `Anyone with an <code>${c.esc(who)}</code> address` : c.esc(who)}${who.toLowerCase() === you ? '<span class="pgs-you">You</span>' : ''}</div>${rm}
        <div class="sub">${sub(c, p)}</div></div>`;
    }).join('')}</div>${form}<div class="pgs-foot">${note}</div>`;
  }
  function peopleCard(ctx) {
    peopleCtx = ctx;
    return `<div data-people-card>${ctx.c.card({ title: 'People', icon: 'users', body: peopleBody(ctx) })}</div>`;
  }
  // Add and Remove: one write, then the list is drawn again from the answer's people.
  let peopleBusy = false;
  async function sendPeople(method, url, body) {
    const r = await fetch(url, { method, credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    let a = null; try { a = await r.json(); } catch (err) { /* no body */ }
    return { ok: r.ok && !!a && a.ok !== false, status: r.status, message: (a && a.message) || '', people: a && Array.isArray(a.people) ? a.people : null };
  }
  function peopleDone(r, focusSel, gone) {
    peopleMsg = r.message || (r.ok ? '' : 'Could not save. Try again.');
    if (peopleCtx) {
      const { you, src, raw } = peopleFrom(peopleCtx);
      if (r.ok && r.people) peopleNow = { you, src, list: r.people };
      // 404: that person is no longer added here, so their row goes too.
      else if (r.status === 404 && gone) peopleNow = { you, src, list: raw.filter(x => personOf(x).who.toLowerCase() !== gone.toLowerCase()) };
    }
    const host = document.querySelector('.pg-settings [data-people-card]');
    if (host && peopleCtx) { host.innerHTML = peopleCtx.c.card({ title: 'People', icon: 'users', body: peopleBody(peopleCtx) }); peopleMsg = ''; }
    const el = document.querySelector(focusSel); if (el) el.focus();
  }
  if (globalThis.document) {
    document.addEventListener('submit', async e => {
      const f = e.target.closest && e.target.closest('.pg-settings [data-people-add]');
      if (!f) return;
      e.preventDefault();
      if (peopleBusy) return;
      const input = f.querySelector('[data-people-email]'), email = input.value.trim(), msg = f.querySelector('.pgs-msg');
      if (!email) { msg.textContent = 'Type an email address first.'; input.focus(); return; }
      peopleBusy = true;
      let r; try { r = await sendPeople('POST', `${API}/people`, { email }); } catch (err) { r = { ok: false, message: 'Could not reach the dashboard. Try again.' }; }
      peopleBusy = false;
      if (!r.ok) { msg.textContent = r.message || 'Could not save. Try again.'; input.focus(); return; }
      peopleDone(r, '.pg-settings [data-people-email]');
    });
    document.addEventListener('click', async e => {
      const b = e.target.closest && e.target.closest('.pg-settings [data-people-remove]');
      if (!b || peopleBusy) return;
      const email = b.getAttribute('data-people-remove');
      if (!confirm(`Remove ${email}? They are signed out on their next visit.`)) return;
      peopleBusy = true;
      let r; try { r = await sendPeople('DELETE', `${API}/people?email=${encodeURIComponent(email)}`); } catch (err) { r = { ok: false, message: 'Could not reach the dashboard. Try again.' }; }
      peopleBusy = false;
      peopleDone(r, '.pg-settings [data-people-email]', email);
    });
  }

  // ---------- Company (Your site) ----------
  // A message to show once under the form after a save.
  let siteMsg = '';
  const propLabel = (c, id) => (c.propLabel ? c.propLabel(id) : String(id || '').startsWith('sc-domain:') ? String(id).slice(10) : String(id || '').replace(/^https?:\/\//, '').replace(/\/$/, ''));
  const COUNTRIES = [['US', 'United States'], ['CA', 'Canada'], ['GB', 'United Kingdom'], ['AU', 'Australia']];
  const chip = (c, b) => `<span class="chip">${c.esc(b)}<button type="button" data-brand-x aria-label="Remove ${c.esc(b)}">&times;</button></span>`;
  function companyCard(ctx) {
    const { c, status } = ctx, S = status && status.site;
    if (!S) return c.card({ title: 'Company', icon: 'globe', cls: 'err', body: `<div class="errmsg"><span>Could not load this.</span><button type="button" class="btn" data-retry>Retry</button></div>` });
    const said = siteMsg; siteMsg = '';
    const here = S.domainFrom === 'host';
    const pill = S.ok ? pillOf(c, 'on', 'Set') : pillOf(c, 'attention', 'Needs attention');
    const fix = S.ok ? '' : `<p class="pgs-site-fix">${here ? 'This is the address the dashboard was opened on.' : 'This is a preview address.'} No AI answer cites it and Search Console has no property for it, so set the domain you track.</p>`;
    const fallback = S.domainFrom === 'site' ? S.domain : '';
    const code = String(S.country || 'US').toUpperCase();
    const countries = COUNTRIES.some(x => x[0] === code) ? COUNTRIES : COUNTRIES.concat([[code, code]]);
    return `<div class="pgs-site-card" id="conn-site" tabindex="-1">${c.card({ title: 'Your site', icon: 'globe', right: pill, body: `${fix}<div class="pgs-form">
      <div class="pgs-field"><label for="site-domain">Your site</label><div><input id="site-domain" type="text" inputmode="url" autocapitalize="none" spellcheck="false" value="${c.esc(S.domainFrom === 'settings' ? S.domain : '')}" placeholder="${c.esc(fallback || S.domain || 'example.com')}"><p class="pgs-help">The domain you track. Leave it empty to use ${c.esc(fallback || 'the address this dashboard is opened on')}.</p></div></div>
      <div class="pgs-field"><span class="fl2" id="site-brands-l">Brand names</span><div><div class="pgs-chips" aria-labelledby="site-brands-l">${(S.brands || []).map(b => chip(c, b)).join('')}<input id="site-brands" type="text" data-brand-add placeholder="Add a name" aria-label="Add a brand name"></div><p class="pgs-help">An AI answer names you when one of these appears in its text.</p></div></div>
      <div class="pgs-field"><label for="site-country">Asks from</label><div><select id="site-country">${countries.map(([v, l]) => `<option value="${c.esc(v)}"${v === code ? ' selected' : ''}>${c.esc(l)}</option>`).join('')}</select></div></div>
      <div class="pgs-site-acts">${c.btn('Save', { kind: 'primary', attrs: 'type="button" data-site-save' })}<p class="pgs-msg" role="status" aria-live="polite">${c.esc(said)}</p></div></div>` })}</div>`;
  }
  // Brand chips: Enter, a comma or leaving the field adds the name; the x removes it.
  function addBrand(input) {
    const v = input.value.replace(/,/g, ' ').trim();
    if (!v) { input.value = ''; return; }
    const box = input.parentElement;
    if (![...box.querySelectorAll('.chip')].some(ch => ch.firstChild.textContent.toLowerCase() === v.toLowerCase())) {
      const ch = document.createElement('span'); ch.className = 'chip'; ch.appendChild(document.createTextNode(v));
      const x = document.createElement('button'); x.type = 'button'; x.setAttribute('data-brand-x', ''); x.setAttribute('aria-label', 'Remove ' + v); x.innerHTML = '&times;'; ch.appendChild(x);
      box.insertBefore(ch, input);
    }
    input.value = '';
  }
  if (globalThis.document) {
    document.addEventListener('keydown', e => {
      const i = e.target && e.target.matches && e.target.matches('.pg-settings [data-brand-add]') ? e.target : null;
      if (i && (e.key === 'Enter' || e.key === ',')) { e.preventDefault(); addBrand(i); }
    });
    document.addEventListener('focusout', e => { const i = e.target && e.target.matches && e.target.matches('.pg-settings [data-brand-add]') ? e.target : null; if (i) addBrand(i); });
    document.addEventListener('click', e => {
      const x = e.target.closest && e.target.closest('.pg-settings [data-brand-x]');
      if (x) { const box = x.closest('.pgs-chips'), input = box && box.querySelector('[data-brand-add]'); x.closest('.chip').remove(); if (input) input.focus(); return; }
      const save = e.target.closest && e.target.closest('.pg-settings [data-site-save]');
      if (save) saveCompany(save);
    });
  }
  let savingSite = false;
  function saveCompany(btn) {
    if (savingSite) return;
    const root = btn.closest('.pgs-site-card'), f = id => root.querySelector(id);
    addBrand(f('#site-brands'));
    const brands = [...root.querySelectorAll('.chip')].map(ch => ch.firstChild.textContent).join(', ');
    const msg = root.querySelector('.pgs-msg');
    savingSite = true; btn.setAttribute('aria-disabled', 'true');
    Proto.saveSite({ domain: f('#site-domain').value, brands, country: f('#site-country').value }).then(r => {
      savingSite = false; btn.removeAttribute('aria-disabled');
      if (!r.ok) { msg.textContent = r.message || 'Could not save. Try again.'; const bad = f({ domain: '#site-domain', brands: '#site-brands', country: '#site-country' }[r.field] || '#site-domain'); if (bad) bad.focus(); return; }
      const d = r.body && r.body.settings && r.body.settings.domain;
      siteMsg = d ? `Saved. Every connection now looks for ${d}.` : 'Saved.';
      redrawStatus('.pg-settings [data-site-save]');
    });
  }

  // Internal traffic: the team's and the client's own visits. They are tagged, never dropped, and left out of
  // every figure unless this viewer turns them on. This device's tag lives in the site's localStorage.
  function internalControls(c) {
    const tagged = !!(Proto.deviceInternal && Proto.deviceInternal()), shown = !!(Proto.showInternal && Proto.showInternal());
    const link = `${(globalThis.location && globalThis.location.origin) || ''}/?internal=1`;
    return `<div class="pgs-int">
      <span>This device: <strong>${tagged ? 'tagged as internal' : 'not tagged'}</strong></span>
      <button type="button" class="btn" data-int="${tagged ? 'device-off' : 'device-on'}">${tagged ? 'Stop tagging this device' : 'Tag this device'}</button>
      <button type="button" class="btn" role="switch" aria-checked="${shown}" data-int="show">Show internal traffic in figures</button>
    </div>
    <div class="pgs-int"><span>For people who never sign in here, open <code>${c.esc(link)}</code> once on each of their devices. <code>?internal=0</code> undoes it.</span></div>`;
  }
  // Sign out of every browser: ends every session of the person signed in, then shows the sign-in card here too.
  if (globalThis.document) document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('.pg-settings [data-signout-all]');
    if (!b) return;
    Proto.confirm({ opener: b, title: 'Sign out of every browser?', confirmLabel: 'Sign out everywhere',
      text: 'You are signed out here and on every other browser and phone you have used. Each one needs a new sign-in link.',
      onConfirm: () => { Proto.logout(true).then(() => location.reload()); } });
  });
  if (globalThis.document) document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('.pg-settings [data-int]');
    if (!b) return;
    const what = b.dataset.int;
    if (what === 'show') Proto.setShowInternal(!Proto.showInternal());
    else Proto.setDeviceInternal(what === 'device-on');
    // Draw the page again with the new state, and keep focus on the same control. The page can show a loading
    // placeholder before it redraws, so wait (up to about a second) for the redrawn control, not the old one.
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    const sel = `.pg-settings [data-int="${what === 'show' ? 'show' : what === 'device-on' ? 'device-off' : 'device-on'}"]`;
    let tries = 0;
    const refocus = () => {
      const again = document.querySelector(sel);
      if (again && again !== b && again.isConnected) { again.focus(); return; }
      if (++tries < 60) requestAnimationFrame(refocus);
    };
    requestAnimationFrame(refocus);
  });

  // ---------- Search Console ----------
  // What Google sent back after a Connect that did not finish (the same words as Content, Search Console).
  const REASONS = {
    state: 'That Connect link expired or was started in another session, so nothing was connected. Select Connect Search Console again.',
    denied: 'The Google sign in was cancelled, so nothing was connected.',
    failed: 'Google did not finish the sign in, so nothing was connected. Select Connect Search Console again.',
    notoken: 'Google did not give lasting access. Remove this app under Third party access in the Google account, then connect again.'
  };
  // The Search Console row's controls once its settings are in. The fix that fits the error comes first: Turn on the
  // API, Use or Pick the property (with Set your site while Your site is only this address), Connect again for a token
  // or permission problem, else Sync now to try again. Connect again and Disconnect stay as the way out.
  let gscMsg = '';
  function googleControls(c, r) {
    if (!r.set) return '';
    const connect = `${API}/google/connect?to=settings`;
    const said = gscMsg; gscMsg = '';
    const msg = `<p class="pgs-msg" role="status" aria-live="polite">${c.esc(said)}</p>`;
    if (!r.connected) return `<div class="pgs-int pgs-acts"><a class="btn primary" href="${c.esc(connect)}" data-gsc-connect>Connect Search Console</a></div>${msg}`;
    const err = !r.ok && r.detail ? r.detail : '', fix = r.fix && r.fix.url ? r.fix : null;
    const list = Array.isArray(r.properties) ? r.properties : [];
    const sync = (primary) => `<button type="button" class="btn${primary ? ' primary' : ''}" data-gsc-sync>Sync now</button>`;
    const again = primary => `<a class="btn${primary ? ' primary' : ''}" href="${c.esc(connect)}" data-gsc-reconnect>Connect again</a>`;
    const off = `<button type="button" class="btn quiet" data-gsc-off>Disconnect</button>`;
    let acts;
    if (fix) acts = `<a class="btn primary" href="${c.esc(fix.url)}" target="_blank" rel="noopener noreferrer" data-gsc-fix>Turn on the Search Console API<span class="sr-only"> (opens Google Cloud in a new tab)</span></a>${sync(false)}${again(false)}${off}`;
    else if (list.length && Proto.propertyActions) acts = `${Proto.propertyActions(c, list, !!r.siteFromHost)}${again(false)}${off}`;
    else if (err && r.reconnect) acts = `${again(true)}${off}`;
    else if (err) acts = `${sync(true)}${again(false)}${off}`;
    else acts = `${sync(false)}${off}`;
    const note = list.length && Proto.propertyNote ? Proto.propertyNote(list, !!r.siteFromHost) : '';
    return `${note ? `<p class="pgs-step">${c.esc(note)}</p>` : ''}<div class="pgs-int pgs-acts">${acts}</div>${msg}`;
  }
  // Search Console from Settings: Sync now and Disconnect, then the row is drawn again from a fresh status.
  const redrawStatus = async focusSel => {
    try { await Proto.status({ force: true }); } catch (err) { /* the page shows its own error */ }
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    let tries = 0;
    const refocus = () => { const el = document.querySelector(focusSel); if (el && el.isConnected && el.getClientRects().length) { el.focus(); return; } if (++tries < 60) requestAnimationFrame(refocus); };
    if (focusSel) requestAnimationFrame(refocus);
  };
  if (globalThis.document) document.addEventListener('click', async e => {
    const b = e.target.closest && e.target.closest('.pg-settings [data-gsc-sync], .pg-settings [data-gsc-off], .pg-settings [data-gsc-use], .pg-settings [data-gsc-pick]');
    if (!b || b.getAttribute('aria-disabled') === 'true') return;
    if (b.matches('[data-gsc-use], [data-gsc-pick]')) { Proto.onPropertyClick(b, said => { gscMsg = said; redrawStatus('.pg-settings [data-gsc-sync]'); }); return; }
    const row = b.closest('.pgs-item'), msg = row && row.querySelector('.pgs-msg');
    if (b.matches('[data-gsc-sync]')) {
      b.setAttribute('aria-disabled', 'true'); b.textContent = 'Syncing';
      if (msg) msg.textContent = 'Syncing with Search Console. This can take a few minutes.';
      const r = await Proto.write('POST', 'content/search?action=sync', {});
      gscMsg = r.ok ? (r.body && r.body.more ? 'Synced a batch. More is left: the daily run carries on, or select Sync now again.' : 'Synced.')
        : r.status === 502 ? 'The sync did not finish. The reason is above.' : (r.message || 'Could not sync. Try again.');
      redrawStatus('.pg-settings [data-gsc-sync]');
      return;
    }
    Proto.confirm({ opener: b, title: 'Disconnect Search Console?', confirmLabel: 'Disconnect',
      text: 'The stored Google access is removed and Google is asked to revoke it. The data already synced stays, and the daily sync stops until someone connects again.',
      onConfirm: async () => {
        const r = await Proto.write('DELETE', 'content/search?grant=1');
        gscMsg = r.ok ? 'Disconnected. The data already synced stays.' : `Could not disconnect. ${r.message || 'Try again.'}`;
        redrawStatus('.pg-settings [data-gsc-connect], .pg-settings [data-gsc-off]');
      } });
  });

  // ---------- Rows ----------
  const row = (c, r, { name, kind, word, sub = '', extra = '', module = false }) =>
    `<div class="pgs-item" id="conn-${c.esc(r.key)}" data-conn="${c.esc(r.key)}"${module ? ` data-module="${c.esc(r.key)}"` : ''} tabindex="-1"><div class="name">${c.esc(name)}</div><div class="pgs-side">${pillOf(c, kind, word)}</div>
      <div class="sub">${sub}</div>${extra}</div>`;

  // An optional module from /admin/api/status modules (core/server/keys.ts). Off says what it unlocks and the setting
  // to add; On or Connected says what it reads; Needs attention says what went wrong, with the fix first for Google.
  // PageSpeed works without a key, so with none set it is On.
  // Agent access: the endpoint for this site, built in the browser so the package names no domain, Copy URL, and the
  // agent keys (agent-keys.ts). x is GET /admin/api/agent-keys: { master, keys }; err is its HTTP status when it failed
  // (503 before the migration). A key is only ever on screen in the sheet that opens once it is made.
  const endpoint = () => (globalThis.location ? location.origin : '') + '/admin/api/mcp';
  let keyMsg = '';
  const SCOPE = { full: 'Full', read: 'Read only' };
  function mcpControls(c, x, err) {
    const url = endpoint();
    const said = keyMsg; keyMsg = '';
    const msg = `<p class="pgs-msg" role="status" aria-live="polite">${c.esc(said)}</p>`;
    const urlRow = `<div class="pgs-url"><input type="text" readonly id="mcp-url" aria-label="Agent access URL" value="${c.esc(url)}" data-mcp-url><button type="button" class="btn" data-copy="${c.esc(url)}">${c.icon('copy', '')}<span>Copy URL</span></button></div>`;
    if (!x || !Array.isArray(x.keys)) {
      if (err === 503) return urlRow + `<p class="pgs-step">Agent keys need a database update. Run the database migration (INSTALL.md step 3), then reload this page.</p>`;
      return urlRow + `<div class="pgs-int"><span>Could not load the agent keys.</span><button type="button" class="btn" data-retry>Retry</button></div>`;
    }
    const live = x.keys.filter(k => k && !k.revokedAt);
    const list = live.length ? `<ul class="pgs-keys" aria-label="Agent keys">${live.map(k => {
      const label = String(k.label || 'Agent key');
      return `<li class="pgs-key"><span class="pgs-key-name">${c.esc(label)}</span>${c.pill('neutral', SCOPE[k.scope] || 'Full')}<span class="pgs-key-meta"><code>${c.esc(k.prefix || 'ak_')}&hellip;</code><span>${k.lastUsedAt ? `Last used ${c.esc(ago(k.lastUsedAt))}` : 'Never used'}</span></span><button type="button" class="btn quiet" data-key-revoke="${c.esc(k.id)}" data-key-label="${c.esc(label)}" aria-label="Revoke ${c.esc(label)}">Revoke</button></li>`;
    }).join('')}</ul>` : '';
    const note = x.master && !live.length ? `<p class="pgs-step">Agents connect with the ${codes(c, 'ANALYTICS_MCP_KEY')} key from the hosting settings. You can also create a key here.</p>`
      : x.master ? `<p class="pgs-step muted">${codes(c, 'ANALYTICS_MCP_KEY')} from the hosting settings also works, with full access.</p>` : '';
    const create = `<div class="pgs-int pgs-acts">${c.btn('Create agent key', { kind: live.length || x.master ? '' : 'primary', attrs: 'type="button" data-key-create' })}</div>`;
    return urlRow + note + list + create + msg;
  }
  // Create agent key: a name and Full or Read only. The answer's key goes straight to the reveal sheet.
  function openCreate(opener) {
    let busy = false;
    const dirty = () => { const f = s.body.querySelector('#ak-label'); return !!f && !!f.value.trim(); };
    const s = Proto.sheet({ opener, title: 'Create agent key', saveLabel: 'Create key', rerender: false, dirty, onSave: ({ err }) => {
      if (busy) return false;
      const label = s.body.querySelector('#ak-label'), scope = s.body.querySelector('input[name="ak-scope"]:checked');
      if (!label.value.trim()) { err('Give the key a name.', label); return false; }
      busy = true;
      Proto.write('POST', 'agent-keys', { label: label.value, scope: scope ? scope.value : 'full' }).then(r => {
        busy = false;
        if (!r.ok || typeof (r.body && r.body.secret) !== 'string') { err(r.message || 'Could not create the key. Try again.', r.field === 'scope' ? scope : label); return; }
        const made = r.body.key || {};
        s.close();
        reveal(opener, r.body.secret, String(made.label || label.value));
      });
      return false;
    } });
    s.body.innerHTML = `<div><label class="fl" for="ak-label">Name</label><input id="ak-label" type="text" maxlength="60" autocomplete="off" placeholder="Who or what will use it">
        <p class="pgs-help">Shown in the list, so you know which key to revoke later.</p></div>
      <fieldset class="pgs-scope"><legend>Access</legend>
        <label><input type="radio" name="ak-scope" value="full" checked><span>Full<small>Reads everything, changes suggestions and runs the tools that cost money, within the monthly caps.</small></span></label>
        <label><input type="radio" name="ak-scope" value="read"><span>Read only<small>Reads everything. Cannot change anything or spend money.</small></span></label>
      </fieldset>`;
  }
  // The new key, once: the URL, the Claude Code command, the Codex command and config lines, a JSON snippet and the key, each with a copy button. Closing
  // the sheet empties it, so the key leaves the page, and the row is drawn again with the new key in the list.
  function reveal(opener, secret, label) {
    const c = Proto.c, url = endpoint();
    let parts = [
      ['URL', 'Copy URL', url],
      ['Claude Code command', 'Copy command', `claude mcp add --scope user --transport http analytics ${url} --header "Authorization: Bearer ${secret}"`],
      ['Codex command, then set ANALYTICS_AGENT_KEY to the key where Codex runs', 'Copy Codex command', `codex mcp add analytics --url ${url} --bearer-token-env-var ANALYTICS_AGENT_KEY`],
      ['JSON for other MCP clients', 'Copy JSON', JSON.stringify({ mcpServers: { analytics: { type: 'http', url, headers: { Authorization: `Bearer ${secret}` } } } })],
      ['Key', 'Copy key', secret]
    ];
    secret = '';
    const s = Proto.sheet({ opener, title: 'Agent key created', saveLabel: 'Done', done: true, rerender: false, onClose: () => {
      s.body.innerHTML = '';
      parts = null;
      keyMsg = `Created ${label}.`;
      redrawStatus('.pg-settings [data-key-create]');
    } });
    s.body.innerHTML = `<p class="pgs-once"><strong>Copy the key now. It will not be shown again.</strong></p>${parts.map(([name, copy, value], i) =>
      `<div class="pgs-rv"><span class="pgs-rv-l" id="ak-rv-${i}">${c.esc(name)}</span><code>${c.esc(value)}</code><button type="button" class="btn" data-copy="${c.esc(value)}">${c.icon('copy', '')}<span>${c.esc(copy)}</span></button></div>`).join('')}`;
    Proto.hydrate(s.body);
  }
  if (globalThis.document) document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('.pg-settings [data-key-create], .pg-settings [data-key-revoke]');
    if (!b || b.getAttribute('aria-disabled') === 'true') return;
    if (b.matches('[data-key-create]')) { openCreate(b); return; }
    const id = b.dataset.keyRevoke, label = b.dataset.keyLabel || 'this key';
    Proto.confirm({ opener: b, title: `Revoke ${label}?`, confirmLabel: 'Revoke key',
      text: 'Agents that use this key lose access at once. This cannot be undone; create a new key to connect again.',
      onConfirm: async () => {
        const r = await Proto.write('DELETE', `agent-keys?id=${encodeURIComponent(id)}`);
        keyMsg = r.ok ? `Revoked ${label}.` : (r.message || 'Could not revoke the key. Try again.');
        redrawStatus('.pg-settings [data-key-create]');
      } });
  });
  function moduleRow(c, r, ctx) {
    const kind = !r.configured ? 'off' : r.ok ? 'on' : 'attention';
    const word = kind === 'off' ? 'Off' : kind === 'attention' ? 'Needs attention' : r.set ? 'Connected' : 'On';
    const google = r.key === 'google';
    // An error with a fix reads as the fix's words; its link is the first button below.
    let detail = google && r.fix && r.fix.text ? r.fix.text : kind === 'off' && !(google && r.set) ? (r.uses || '') : (r.detail || r.uses || '');
    // Who connected it and the last sync, after the fix words when there is an error.
    if (google && r.connected && kind !== 'off' && r.account && !/Connected by/.test(detail)) detail += ` Connected by ${r.account}.`;
    if (google && r.connected && kind !== 'off') detail += r.lastSyncAt ? ` Last synced ${ago(r.lastSyncAt)}.` : ' Not synced yet.';
    // Search Console with an error: the fix comes straight after the error, so the setting names are left out.
    const env = !r.settings || kind === 'off' || (google && kind === 'attention') ? '' : r.set ? `<span>Uses ${codes(c, r.settings)}</span>` : `<span>Optional ${codes(c, r.settings)}</span>`;
    // Agent access needs no hosting setting: a key can be created on its row, so it never sends people to hosting.
    const step = kind === 'off' && !r.set && r.settings && r.key !== 'mcp' ? addStep(c, r.settings) : '';
    const keys = r.key === 'mcp' ? mcpControls(c, ctx && ctx.x, Proto.loadError ? Proto.loadError('settings', 'connections') : 0) : '';
    return row(c, r, { name: r.name, kind, word, module: true, sub: `<span>${c.esc(detail)}</span>${env}`, extra: step + (google ? googleControls(c, r) : '') + keys });
  }

  // Monid: one key, one shared monthly cap. The spend across every feature that runs through it, the cap, the wallet
  // and the fix when either runs out, in one place. The fix comes first.
  function monidRow(c, r) {
    if (!r.configured) return row(c, r, { name: 'Monid', kind: 'off', word: 'Off', sub: `<span>${c.esc(r.uses || 'Checks target prompts in AI answers, and runs keyword data, crawls and embeddings when their own keys are not set.')}</span>`, extra: addStep(c, 'MONID_API_KEY') });
    const spent = r.spent || 0, cap = r.cap || 0, capped = cap > 0 && spent >= cap, low = r.balance != null && r.balance < 1;
    const fix = capped ? `<p class="pgs-step">The cap is reached, so everything that runs through Monid is paused until the 1st. To carry on now, raise ${codes(c, 'ANALYTICS_MONID_MONTHLY_CAP')}.</p>`
      : low ? `<div class="pgs-int pgs-acts"><a class="btn primary" href="https://app.monid.ai" target="_blank" rel="noopener noreferrer" data-monid-funds>Add funds to the Monid wallet<span class="sr-only"> (opens Monid in a new tab)</span></a></div>` : '';
    const pct = cap > 0 ? Math.min(100, Math.round(spent / cap * 100)) : 0;
    const wallet = r.balance == null ? 'The wallet balance could not be read.' : `Wallet balance ${usd(r.balance)}.`;
    // An older server sends no numbers: its detail sentence says the same.
    const sub = r.spent == null ? `<span>${c.esc(r.detail)}</span>` : `<span>${usd(spent)} of the ${usd(cap)} monthly cap spent this month. ${c.esc(wallet)}</span>`;
    const meter = r.spent == null ? '' : `<div class="pgs-spend" aria-hidden="true"><span class="pgs-bar${capped ? ' full' : ''}"><i style="width:${pct}%"></i></span></div>`;
    const fine = r.ok && !r.problem, said = r.problem ? `<span>${c.esc(r.problem)}</span>` : '';
    return row(c, r, { name: 'Monid', kind: fine ? 'on' : 'attention', word: fine ? 'Connected' : 'Needs attention', sub: sub + said + '<span>Uses <code>MONID_API_KEY</code></span>',
      extra: fix + meter + `<p class="pgs-step">One cap for every Monid feature: target prompts, the AI audit, keyword data, crawls and embeddings. Change it with ${codes(c, 'ANALYTICS_MONID_MONTHLY_CAP')}.</p>` });
  }

  // The scheduled jobs: Vercel Cron calls /admin/api/cron with CRON_SECRET. Without it nothing runs on its own.
  function cronRow(c, r) {
    // Form entries past their 90 days, when the job that deletes them has stopped: it comes first.
    const old = Proto.entryCleanupText(r.entries), warn = old ? `<span>${c.esc(old)}</span>` : '';
    if (!r.set) return row(c, r, { name: 'Scheduled jobs', kind: 'attention', word: 'Needs attention',
      sub: warn + '<span>Nothing runs on its own until it is set: the daily Search Console sync, target prompt checks, site health crawls and the visibility score.</span>', extra: addStep(c, 'CRON_SECRET') });
    return row(c, r, { name: 'Scheduled jobs', kind: old ? 'attention' : 'on', word: old ? 'Needs attention' : 'On', sub: `${warn}<span>${c.esc(r.lastRunAt ? `Last ran ${ago(r.lastRunAt)}.` : 'Set. No scheduled run yet.')}</span><span>Uses <code>CRON_SECRET</code></span>` });
  }

  // The dashboard's own rows: tracking, database, email, time zone, internal traffic.
  const CONN = {
    tracking: { name: 'Tracking', env: '' },
    database: { name: 'Database', env: 'DATABASE_URL' },
    email: { name: 'Email', env: 'RESEND_API_KEY and ADMIN_EMAIL_FROM' },
    timezone: { name: 'Time zone', env: 'ANALYTICS_TIMEZONE' },
    internal: { name: 'Internal traffic', env: 'ANALYTICS_INTERNAL_IPS' }
  };
  function baseRow(c, r) {
    const meta = CONN[r.key] || { name: r.name || r.key, env: '' };
    let detail = r.detail || '';
    if (r.key === 'tracking') detail = r.lastEventAt ? `Last event ${ago(r.lastEventAt)}` : (r.ok ? 'Ready. No events yet.' : 'No events yet. Check that the tracking script is on the site.');
    if (r.key === 'email' && !detail) detail = r.ok ? 'Sign-in links are sent by email.' : 'Not set up. Sign-in links are only written to the server log until it is.';
    if (r.key === 'database' && !detail) detail = r.ok ? 'Events and sign-ins are stored here.' : 'Not reachable.';
    const word = r.key === 'timezone' ? (r.ok ? 'Set' : 'Needs attention') : r.key === 'internal' ? (!r.ok ? 'Needs attention' : Proto.showInternal && Proto.showInternal() ? 'Included' : 'Left out')
      : r.ok ? 'Connected' : (r.key === 'tracking' ? 'Waiting for events' : 'Needs attention');
    // ANALYTICS_INTERNAL_IPS is optional, so that row says Uses only when set, and never Needs.
    const envNote = !meta.env ? '' : r.key === 'internal' ? (r.rules || !r.ok ? `<span>Uses <code>${c.esc(meta.env)}</code></span>` : `<span>Optional <code>${c.esc(meta.env)}</code></span>`)
      : `<span>${r.ok ? 'Uses' : 'Needs'} <code>${c.esc(meta.env)}</code></span>`;
    return row(c, r, { name: meta.name, kind: r.ok ? 'on' : 'attention', word, sub: `<span>${c.esc(detail)}</span>${envNote}`, extra: r.key === 'internal' ? internalControls(c) : '' });
  }

  // Platforms in the order they depend on each other: Monid and what it runs, then the rest. Search Console and Your site
  // are one line each here, with their own pages.
  // The keyword data and site crawl modules and Notion are not offered as connections (Isaac, 2026-11-11 and 2026-11-25): the first two run
  // through Monid, and their failures show on the pages that use them and on the Monid row. Notion stays available to a site
  // that sets NOTION_TOKEN without a row here.
  const NOT_LISTED = ['dataforseo', 'firecrawl', 'notion'];
  const PLATFORMS = ['monid', 'embeddings', 'pagespeed', 'mcp', 'cron'];
  const pageLink = (c, go, text) => `<div class="pgs-int"><a class="btn" href="#/${go}">${c.esc(text)}</a></div>`;
  function connectionsCard(ctx) {
    const { c, status } = ctx;
    if (!status) return c.card({ title: 'Connections', icon: 'pulse', cls: 'err', body: `<div class="errmsg"><span>Could not load this.</span><button type="button" class="btn" data-retry>Retry</button></div>` });
    const all = status.connections.filter(r => !NOT_LISTED.includes(r.key)), by = k => all.find(r => r.key === k);
    const platforms = PLATFORMS.map(by).filter(Boolean).concat(all.filter(r => r.module && r.key !== 'google' && !PLATFORMS.includes(r.key)));
    const basics = all.filter(r => !platforms.includes(r) && r.key !== 'google');
    const draw = r => r.key === 'monid' ? monidRow(c, r) : r.key === 'cron' ? cronRow(c, r) : r.module ? moduleRow(c, r, ctx) : baseRow(c, r);
    const S = status.site, g = by('google');
    const siteLine = S ? row(c, { key: 'site' }, { name: 'Your site', kind: S.ok ? 'on' : 'attention', word: S.ok ? 'Set' : 'Needs attention', sub: `<span>${c.esc(S.domain || 'Not set')}</span>`, extra: pageLink(c, 'settings/company', 'Open Company') }) : '';
    const gKind = !g ? 'off' : !g.configured ? 'off' : g.ok ? 'on' : 'attention';
    const gLine = g ? row(c, { key: 'google-line' }, { name: 'Search Console', kind: gKind, word: gKind === 'off' ? 'Off' : gKind === 'attention' ? 'Needs attention' : 'Connected', sub: `<span>${c.esc(g.property ? propLabel(c, g.property) : (g.uses || 'Reads your search clicks and positions.'))}</span>`, extra: pageLink(c, 'settings/search-console', 'Open Search Console') }) : '';
    // Two columns: each group's title and what it is for on the left, its rows on the right. One column when narrow.
    const section = (key, title, about, rows) => rows ? `<section class="pgs-sec" aria-labelledby="pgs-sec-${key}"><div class="pgs-sec-h"><h2 class="pgs-group" id="pgs-sec-${key}">${title}</h2><p>${about}</p></div><div class="pgs-sec-rows">${rows}</div></section>` : '';
    const mcp = platforms.filter(r => r.key === 'mcp'), outside = platforms.filter(r => r.key !== 'mcp');
    return c.card({ title: 'Connections', icon: 'pulse', body: `<div class="pgs-list pgs-secs">${
      section('site', 'Your site and search', 'The domain every check looks for, and the Google account that reads your search data.', siteLine + gLine)}${
      section('platforms', 'Platforms', 'Outside services the dashboard runs on, and the jobs that keep its data current.', outside.map(draw).join(''))}${
      section('agents', 'Agent access', 'Connect an AI agent to this dashboard with a key you can revoke at any time.', mcp.map(draw).join(''))}${
      section('dashboard', 'Dashboard', 'Where events are stored, how sign-in links are sent, and which visits count.', basics.map(draw).join(''))
    }</div>${c.muted('Keys are kept in your hosting settings. This page shows only the name of each setting, never its value.')}` });
  }

  // ---------- Search Console ----------
  function searchConsoleCard(ctx) {
    const { c, status, query } = ctx;
    const back = REASONS[(query || {}).google];
    if (!status) return c.card({ title: 'Search Console', icon: 'search', cls: 'err', body: `<div class="errmsg"><span>Could not load this.</span><button type="button" class="btn" data-retry>Retry</button></div>` });
    const g = (status.connections || []).find(r => r.key === 'google');
    if (!g) return c.card({ title: 'Search Console', icon: 'search', body: c.empty('Search Console is not part of this dashboard.') });
    const list = [g.property].concat(Array.isArray(g.properties) ? g.properties : []).filter((x, i, a) => x && a.indexOf(x) === i);
    const prop = !list.length ? '<span class="muted">None picked yet</span>'
      : list.length > 1 ? `<select id="gsc-prop" aria-label="Search Console property">${list.map(x => `<option value="${c.esc(x)}"${x === g.property ? ' selected' : ''}>${c.esc(propLabel(c, x))}${/^sc-domain:/.test(x) ? '' : ' (URL prefix)'}</option>`).join('')}</select>`
        : c.esc(propLabel(c, list[0]));
    // The status is the row's own pill below, so the head holds only the property. A label next to plain text sits on
    // its line; next to a menu it is nudged down to the menu's text.
    const head = `<div class="pgs-form"><div class="pgs-field${list.length > 1 ? '' : ' pgs-plain'}"><span class="fl2">Property</span><div>${prop}</div></div></div>`;
    return c.card({ title: 'Search Console', icon: 'search', body: `${back ? `<div role="status">${c.note(c.esc(back))}</div>` : ''}${head}<div class="pgs-list">${moduleRow(c, g)}</div>` });
  }
  if (globalThis.document) document.addEventListener('change', async e => {
    const sel = e.target.closest && e.target.closest('.pg-settings #gsc-prop');
    if (!sel) return;
    const r = await Proto.useSearchProperty(sel.value, false);
    gscMsg = r.ok ? `Using ${propLabel(Proto.c, sel.value)}. Select Sync now to pull its data.` : (r.message || 'Could not keep that property. Try again.');
    redrawStatus('.pg-settings [data-gsc-sync]');
  });

  // ---------- AI platforms ----------
  const HEALTH = { ok: 'Last run ok', failing: 'Failing', new: 'Not checked yet' };
  const money = n => '$' + (Number(n) || 0).toFixed(Number(n) < 0.01 ? 4 : 3).replace(/0+$/, '').replace(/\.$/, '.00');
  let platMsg = {};
  function platformsCard(ctx) {
    const { c, x } = ctx;
    if (!x || !Array.isArray(x.engines)) {
      const e = Proto.promptsError && Proto.promptsError();
      return c.card({ title: 'AI platforms', icon: 'pulse', body: e === 503 ? c.locked({ title: 'AI platforms need a database update', body: 'Run the database migration (INSTALL.md step 3), then reload this page.', level: 2 }) : `<div class="errmsg"><span>Could not load this.</span><button type="button" class="btn" data-retry>Retry</button></div>` });
    }
    const on = x.engines.filter(e => e.on).length, per = x.engines.filter(e => e.on).reduce((a, e) => a + (Number(e.price) || 0), 0);
    const said = platMsg; platMsg = {};
    const cards = x.engines.map(e => {
      const h = e.health || { state: 'new', answered: 0, of: 0 };
      const meta = h.state === 'new' ? `${money(e.price)} a prompt` : `${h.answered} of ${h.of} answered${h.state === 'failing' && h.lastError ? `, ${h.lastError}` : `, ${money(e.price)} a prompt`}`;
      return `<div class="pgs-plat${e.on ? '' : ' off'}"><div class="pgs-ph"><span class="name">${c.esc(e.label)}</span><button type="button" class="tog" role="switch" aria-checked="${!!e.on}" aria-label="Check ${c.esc(e.label)}" data-eng="${c.esc(e.id)}"></button></div>
        <div class="pgs-hs ${c.esc(h.state)}"><i aria-hidden="true"></i>${c.esc(HEALTH[h.state] || '')}</div><div class="pgs-pm">${c.esc(meta)}</div><p class="pgs-msg" role="status" aria-live="polite">${c.esc(said[e.id] || '')}</p></div>`;
    }).join('');
    return c.card({ title: `${on} of ${x.engines.length} on`, icon: 'pulse', right: `${money(per)} a prompt`, body: `<div class="pgs-plats">${cards}</div>` });
  }
  if (globalThis.document) document.addEventListener('click', async e => {
    const b = e.target.closest && e.target.closest('.pg-settings [data-eng]');
    if (!b || b.getAttribute('aria-disabled') === 'true') return;
    b.setAttribute('aria-disabled', 'true');
    const id = b.dataset.eng, turnOn = b.getAttribute('aria-checked') !== 'true';
    const r = await Proto.write('PUT', 'prompts?action=engines', { engine: id, on: turnOn });
    if (!r.ok) platMsg = { [id]: r.message || 'Could not change this. Try again.' };
    try { await Proto.prompts({ force: true }); } catch (err) { /* the page shows its own error */ }
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    let tries = 0;
    const refocus = () => { const el = document.querySelector(`.pg-settings [data-eng="${CSS.escape(id)}"]`); if (el && el.isConnected && !el.getAttribute('aria-disabled') && el.getClientRects().length) { el.focus(); return; } if (++tries < 60) requestAnimationFrame(refocus); };
    requestAnimationFrame(refocus);
  });

  // ?setup=<key> from a locked card. Your site and Search Console moved to their own pages, so Connections forwards those
  // two there; every other key brings that Connections row into view and focuses it. Once: the key is taken off the address.
  const dropSetup = () => {
    const h = location.hash, qi = h.indexOf('?');
    if (qi >= 0) {
      const sp = new URLSearchParams(h.slice(qi + 1)); sp.delete('setup');
      history.replaceState(null, '', h.slice(0, qi) + (sp.toString() ? '?' + sp : ''));
      if (Proto.query) delete Proto.query.setup;
    }
  };
  function takeSetup(root, ctx) {
    const key = String((ctx.query || {}).setup || '');
    if (!key || !/^[a-z]{2,20}$/.test(key)) return;
    if (ctx.page === 'connections' && (key === 'site' || key === 'google')) {
      setTimeout(() => Proto.navigate('settings/' + (key === 'site' ? 'company?setup=site' : 'search-console?setup=google')), 500);
      return;
    }
    requestAnimationFrame(() => requestAnimationFrame(() => {
      dropSetup();
      if (key === 'site') { const f = root.querySelector('#site-domain'); if (f) { f.scrollIntoView({ block: 'center' }); f.focus(); } return; }
      const el = root.querySelector(`#conn-${key}`);
      if (!el) return;
      el.scrollIntoView({ block: 'center' });
      el.focus({ preventScroll: true });
      el.classList.add('pgs-target');
    }));
  }

  Proto.addPages('settings', {
    summary: ctx => wrap([companyCard(ctx)]),
    pages: {
      company: ctx => wrap([companyCard(ctx)]),
      'search-console': ctx => wrap([searchConsoleCard(ctx)]),
      platforms: ctx => wrap([platformsCard(ctx)]),
      connections: ctx => wrap([connectionsCard(ctx)]),
      people: ctx => wrap([peopleCard(ctx)])
    },
    hydrate(root, ctx) { if (ctx && ctx.page !== 'people') takeSetup(root, ctx); },
    load: page => (page === 'platforms' ? Proto.prompts({ force: true }) : page === 'connections' ? Proto.get('agent-keys', { force: true }) : null)
  });
})();
