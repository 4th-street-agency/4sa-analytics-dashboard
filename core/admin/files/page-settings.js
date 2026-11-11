/* Settings, MVP: People (who can sign in) and Connections, the one place to connect everything, in the order it depends on.
     Your site     first: the domain, brand names and country that Search Console, crawls, audits and AI answer checks
                   look for (status.site; saved with Proto.saveSite, the same write as Target prompts' settings). It
                   needs attention while it is still the address the dashboard was opened on, or a preview.
     Platforms     Search Console, Monid (with the month's spend against the cap and the wallet, in one place), the
                   modules Monid can run or their own keys run (DataForSEO, Firecrawl, embeddings, PageSpeed), Notion,
                   Agent access and the scheduled jobs (CRON_SECRET).
     Dashboard     tracking, database, email, time zone and internal traffic.
   Each row has one status (Connected or On, Needs attention, Off), what it unlocks while it is off, and one next step:
   a button when the dashboard can do it, else the setting to add in the hosting settings. An error shows its fix first.
   #/settings/connections?setup=<key> (the links on locked cards) scrolls to that row and focuses it; setup=site opens
   the Your site sheet. Settings reads ctx.status (from /admin/api/status, see Proto.status) and ctx.me, not the period data.
   The Search Console row connects, syncs, picks a property, connects again and disconnects, with the same server flow
   as Content, Search Console: Connect goes to /admin/api/google/connect?to=settings, so Google sends the person back
   here (with ?google=<reason> when it did not finish). */
(function () {
  const STYLE = `<style>
.pg-settings { display: flex; flex-direction: column; gap: 12px; }
.pg-settings code { font: 500 12px/1.3 ui-monospace, "SF Mono", Menlo, monospace; background: var(--raised); color: var(--ink); padding: 2px 6px; border-radius: 5px; overflow-wrap: anywhere; }
.pg-settings .pgs-list { margin-top: 6px; }
.pg-settings .pgs-group { font-size: 12px; font-weight: 650; color: var(--ink-3); margin: 18px 0 2px; }
.pg-settings .pgs-group:first-child { margin-top: 0; }
.pg-settings .pgs-item { display: grid; grid-template-columns: 1fr auto; gap: 3px 12px; padding: 11px 0; border-bottom: 1px solid var(--line); font-size: 13.5px; align-items: center; border-radius: 2px; }
.pg-settings .pgs-item:last-child, .pg-settings .pgs-item:has(+ .pgs-group) { border-bottom: 0; }
.pg-settings .pgs-item:focus { outline: none; }
.pg-settings .pgs-item.pgs-target { animation: pgs-flash 2.4s var(--ease); }
@keyframes pgs-flash { 0%, 40% { background: var(--acc-soft); box-shadow: 0 0 0 8px var(--acc-soft); } 100% { background: transparent; box-shadow: 0 0 0 8px transparent; } }
@media (prefers-reduced-motion: reduce) { .pg-settings .pgs-item.pgs-target { animation: none; background: var(--acc-soft); box-shadow: 0 0 0 8px var(--acc-soft); } }
.pg-settings .pgs-item .name { font-weight: 600; min-width: 0; overflow-wrap: anywhere; }
.pg-settings .pgs-item .pgs-side { display: flex; align-items: center; gap: 10px; justify-self: end; }
.pg-settings .pgs-item .sub { grid-column: 1 / -1; color: var(--ink-3); font-size: 12.5px; display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: center; }
.pg-settings .pgs-step { grid-column: 1 / -1; margin: 2px 0 0; font-size: 12.5px; line-height: 1.5; color: var(--ink-2); overflow-wrap: anywhere; }
.pg-settings .pgs-you { font-size: 11px; font-weight: 650; color: var(--acc-ink); background: var(--acc-soft); padding: 2px 6px; border-radius: 5px; margin-left: 6px; }
.pg-settings .pgs-foot { margin-top: 12px; }
.pg-settings .pgs-int { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; margin-top: 6px; font-size: 12.5px; color: var(--ink-2); }
.pg-settings .pgs-int .btn { min-height: 28px; padding: 4px 10px; font-size: 12.5px; }
.pg-settings .pgs-acts { gap: 8px; }
.pg-settings a.btn { text-decoration: none; }
.pg-settings .pgs-msg { grid-column: 1 / -1; font-size: 12.5px; color: var(--ink-2); margin: 4px 0 0; overflow-wrap: anywhere; }
.pg-settings .pgs-msg:empty { display: none; }
.pg-settings .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.pg-settings .pgs-int .btn[aria-checked="true"] { background: var(--acc-soft); color: var(--acc-ink); border-color: transparent; }
.pg-settings .pgs-spend { grid-column: 1 / -1; display: flex; margin: 6px 0 2px; }
.pg-settings .pgs-bar { flex: 0 1 320px; height: 6px; border-radius: 3px; background: var(--raised); overflow: hidden; }
.pg-settings .pgs-bar i { display: block; height: 100%; border-radius: 3px; background: var(--accent); }
.pg-settings .pgs-bar.full i { background: var(--warn-ink); }
.pg-settings .pgs-site { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 16px; font-size: 13.5px; margin: 2px 0 0; }
.pg-settings .pgs-site dt { color: var(--ink-3); }
.pg-settings .pgs-site dd { margin: 0; overflow-wrap: anywhere; }
.pg-settings .pgs-site .muted { font-size: 12.5px; }
.pg-settings .pgs-site-fix { margin: 12px 0 0; font-size: 13px; line-height: 1.5; color: var(--ink-2); max-width: 64ch; }
.pg-settings .pgs-site-acts { margin-top: 12px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
@container (max-width: 340px) {
  .pg-settings .pgs-item { grid-template-columns: 1fr; }
  .pg-settings .pgs-item .pgs-side { justify-self: start; }
}
.fx .pgs-help { font-size: 12.5px; color: var(--ink-3); margin-top: 6px; line-height: 1.4; }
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
  const personOf = x => typeof x === 'string' ? { who: x } : Array.isArray(x) ? { who: String(x[0]), last: x[2] || x[1] || '' } : x && typeof x === 'object' ? { who: String(x.email || x.who || ''), last: x.lastSignIn || x.last_sign_in || '' } : { who: '' };
  function peopleCard(ctx) {
    const { c, status, me } = ctx;
    const list = ((status && status.people) || (me && me.people) || []).map(personOf).filter(p => p.who);
    const you = me && me.email ? me.email.toLowerCase() : '';
    const days = (Proto.meNow && Proto.meNow() && Proto.meNow().sessionDays) || 30;
    const note = c.muted(`People sign in with a link sent to their email. A browser stays signed in for ${days} days after its last visit to the dashboard. The sign-in page gives the same answer whether or not an address is allowed, so it never shows who has access.`) +
      `<div class="pgs-int">${c.btn('Sign out of every browser', { attrs: 'type="button" data-signout-all' })}</div>`;
    if (!list.length) {
      return c.card({ title: 'People', icon: 'users', body:
        (you ? `<p>You are signed in as <strong>${c.esc(me.email)}</strong>.</p>` : '') +
        c.muted(`Who can sign in is set on the server by <code>ANALYTICS_ALLOWLIST</code>, a comma separated list of email addresses and <code>@domain</code> entries. Change it in your hosting settings, then redeploy.`) + `<div class="pgs-foot">${note}</div>` });
    }
    return c.card({ title: 'People', icon: 'users', body: `<div class="pgs-list">${list.map(({ who, last }) => {
      const isDomain = who.startsWith('@');
      return `<div class="pgs-item"><div class="name">${isDomain ? `Anyone with an <code>${c.esc(who)}</code> address` : c.esc(who)}${who.toLowerCase() === you ? '<span class="pgs-you">You</span>' : ''}</div>
        <div class="sub">${isDomain ? 'Domain rule. Each person signs in on their own.' : last ? `Last sign-in ${c.esc(last)}` : 'Can sign in'}</div></div>`;
    }).join('')}</div><div class="pgs-foot">${note}</div>` });
  }

  // ---------- Your site ----------
  // A message to show once in the Your site card after a save.
  let siteMsg = '';
  function siteCard(ctx) {
    const { c, status } = ctx, S = status && status.site;
    if (!S) return '';
    const said = siteMsg; siteMsg = '';
    const here = S.domainFrom === 'host';
    const pill = S.ok ? pillOf(c, 'on', 'Set') : pillOf(c, 'attention', 'Needs attention');
    const fix = S.ok ? '' : `<p class="pgs-site-fix">${here ? 'This is the address the dashboard was opened on.' : 'This is a preview address.'} No AI answer cites it and Search Console has no property for it, so set the domain you track.</p>`;
    const act = S.ok ? c.btn('Edit', { attrs: 'type="button" data-site-edit' }) : c.btn('Set your site', { kind: 'primary', attrs: 'type="button" data-site-edit' });
    return `<div class="pgs-site-card" id="conn-site" tabindex="-1">${c.card({ title: 'Your site', icon: 'globe', right: pill, body:
      `<dl class="pgs-site">
        <dt>Domain</dt><dd>${c.esc(S.domain || 'Not set')}${here ? ' <span class="muted">(this address)</span>' : ''}</dd>
        <dt>Brand names</dt><dd>${S.brands.length ? c.esc(S.brands.join(', ')) : '<span class="muted">None yet</span>'}</dd>
        <dt>Country</dt><dd>${c.esc(S.country || 'US')}</dd>
      </dl>${fix}<div class="pgs-site-acts">${act}<p class="pgs-msg" role="status" aria-live="polite">${c.esc(said)}</p></div>` })}</div>`;
  }
  function openSite(opener) {
    const c = Proto.c, st = Proto.statusNow(), S = (st && st.site) || { domain: '', domainFrom: 'host', brands: [], country: 'US' };
    let busy = false;
    const was = [S.domainFrom === 'settings' ? S.domain : '', S.brands.join(', '), S.country || 'US'];
    const dirty = () => ['#site-domain', '#site-brands', '#site-country'].some((id, i) => { const f = s.body.querySelector(id); return !!f && f.value.trim() !== was[i]; });
    const s = Proto.sheet({ opener, title: 'Your site', saveLabel: 'Save', rerender: false, dirty, onSave: ({ err }) => {
      if (busy) return false;
      const f = id => s.body.querySelector(id);
      busy = true;
      Proto.saveSite({ domain: f('#site-domain').value, brands: f('#site-brands').value, country: f('#site-country').value }).then(r => {
        busy = false;
        if (!r.ok) { err(r.message || 'Could not save. Try again.', f({ domain: '#site-domain', brands: '#site-brands', country: '#site-country' }[r.field] || '#site-domain')); return; }
        const d = r.body && r.body.settings && r.body.settings.domain;
        siteMsg = d ? `Saved. Every connection now looks for ${d}.` : 'Saved.';
        s.close(); redrawStatus('.pg-settings [data-site-edit]');
      });
      return false;
    } });
    const fallback = S.domainFrom === 'site' ? S.domain : '';
    s.body.innerHTML = `<div><label class="fl" for="site-domain">Domain</label><input id="site-domain" type="text" inputmode="url" autocapitalize="none" spellcheck="false" value="${c.esc(S.domainFrom === 'settings' ? S.domain : '')}" placeholder="${c.esc(fallback || 'example.com')}">
        <p class="pgs-help">The domain you track, such as example.com. Search Console, site health, the AI audit and AI answer checks all look for it.${fallback ? ` Leave it empty to use ${c.esc(fallback)}.` : ''}</p></div>
      <div><label class="fl" for="site-brands">Brand names</label><input id="site-brands" type="text" value="${c.esc(S.brands.join(', '))}" placeholder="Your name, and any short form people use">
        <p class="pgs-help">Separate names with commas. An AI answer names you when one of them appears in its text.</p></div>
      <div><label class="fl" for="site-country">Country</label><input id="site-country" type="text" maxlength="2" value="${c.esc(S.country || 'US')}" autocapitalize="characters">
        <p class="pgs-help">Where AI answer checks ask from, as a two letter code such as US or CA.</p></div>`;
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
    const site = e.target.closest && e.target.closest('.pg-settings [data-site-edit]');
    if (site) { openSite(site); return; }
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
  function moduleRow(c, r) {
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
    const step = kind === 'off' && !r.set && r.settings ? addStep(c, r.settings) : '';
    return row(c, r, { name: r.name, kind, word, module: true, sub: `<span>${c.esc(detail)}</span>${env}`, extra: step + (google ? googleControls(c, r) : '') });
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
    return row(c, r, { name: 'Monid', kind: r.ok ? 'on' : 'attention', word: r.ok ? 'Connected' : 'Needs attention', sub: sub + '<span>Uses <code>MONID_API_KEY</code></span>',
      extra: fix + meter + `<p class="pgs-step">One cap for every Monid feature: target prompts, the AI audit, keyword data, crawls and embeddings. Change it with ${codes(c, 'ANALYTICS_MONID_MONTHLY_CAP')}.</p>` });
  }

  // The scheduled jobs: Vercel Cron calls /admin/api/cron with CRON_SECRET. Without it nothing runs on its own.
  function cronRow(c, r) {
    if (!r.set) return row(c, r, { name: 'Scheduled jobs', kind: 'attention', word: 'Needs attention',
      sub: '<span>Nothing runs on its own until it is set: the daily Search Console sync, target prompt checks, site health crawls and the visibility score.</span>', extra: addStep(c, 'CRON_SECRET') });
    return row(c, r, { name: 'Scheduled jobs', kind: 'on', word: 'On', sub: `<span>${c.esc(r.lastRunAt ? `Last ran ${ago(r.lastRunAt)}.` : 'Set. No scheduled run yet.')}</span><span>Uses <code>CRON_SECRET</code></span>` });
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

  // Platforms in the order they depend on each other: Search Console, then Monid and what it runs, then the rest.
  const PLATFORMS = ['google', 'monid', 'dataforseo', 'firecrawl', 'embeddings', 'pagespeed', 'notion', 'mcp', 'cron'];
  function connectionsCard(ctx) {
    const { c, status } = ctx;
    const back = REASONS[(ctx.query || {}).google];
    if (!status) return c.card({ title: 'Connections', icon: 'pulse', cls: 'err', body: `<div class="errmsg"><span>Could not load this.</span><button type="button" class="btn" data-retry>Retry</button></div>` });
    const all = status.connections, by = k => all.find(r => r.key === k);
    const platforms = PLATFORMS.map(by).filter(Boolean).concat(all.filter(r => r.module && !PLATFORMS.includes(r.key)));
    const basics = all.filter(r => !platforms.includes(r));
    const draw = r => r.key === 'monid' ? monidRow(c, r) : r.key === 'cron' ? cronRow(c, r) : r.module ? moduleRow(c, r) : baseRow(c, r);
    const group = (title, list) => list.length ? `<h2 class="pgs-group">${title}</h2>${list.map(draw).join('')}` : '';
    return c.card({ title: 'Connections', icon: 'pulse', body: `${back ? `<div role="status">${c.note(c.esc(back))}</div>` : ''}<div class="pgs-list">${group('Platforms', platforms)}${group('Dashboard', basics)}</div>${c.muted('Keys are kept in your hosting settings. This page shows only the name of each setting, never its value.')}` });
  }

  // ?setup=<key> from a locked card: open the Your site sheet, or bring that row into view and focus it. Once: the key
  // is taken off the address, so a redraw does not do it again.
  function takeSetup(root, ctx) {
    const key = String((ctx.query || {}).setup || '');
    if (!key || !/^[a-z]{2,20}$/.test(key)) return;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const h = location.hash, qi = h.indexOf('?');
      if (qi >= 0) {
        const sp = new URLSearchParams(h.slice(qi + 1)); sp.delete('setup');
        history.replaceState(null, '', h.slice(0, qi) + (sp.toString() ? '?' + sp : ''));
        if (Proto.query) delete Proto.query.setup;
      }
      if (key === 'site') { const b = root.querySelector('[data-site-edit]'); if (b) { b.scrollIntoView({ block: 'center' }); openSite(b); } return; }
      const el = root.querySelector(`#conn-${key}`);
      if (!el) return;
      el.scrollIntoView({ block: 'center' });
      el.focus({ preventScroll: true });
      el.classList.add('pgs-target');
    }));
  }

  Proto.register('settings', {
    summary: ctx => wrap([peopleCard(ctx), siteCard(ctx), connectionsCard(ctx)]),
    pages: {
      people: ctx => wrap([peopleCard(ctx)]),
      connections: ctx => wrap([siteCard(ctx), connectionsCard(ctx)])
    },
    hydrate(root, ctx) { if (ctx && ctx.page !== 'people') takeSetup(root, ctx); }
  });
})();
