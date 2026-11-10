/* Settings, MVP: People (who can sign in) and Connections (tracking, database, email, time zone, internal traffic,
   Monid, the optional key that checks target prompts, and one row per other optional module from status.modules).
   Internal traffic has the only controls here: this device's tag, and whether figures count internal traffic.
   Agent access, Email digest and Data are not part of this build.
   Settings reads ctx.status (from /admin/api/status, see Proto.status) and ctx.me (from /admin/api/me), not the period data. */
(function () {
  const STYLE = `<style>
.pg-settings { display: flex; flex-direction: column; gap: 12px; }
.pg-settings code { font: 500 12px/1.3 ui-monospace, "SF Mono", Menlo, monospace; background: var(--raised); color: var(--ink); padding: 2px 6px; border-radius: 5px; overflow-wrap: anywhere; }
.pg-settings .pgs-list { margin-top: 6px; }
.pg-settings .pgs-item { display: grid; grid-template-columns: 1fr auto; gap: 3px 12px; padding: 11px 0; border-bottom: 1px solid var(--line); font-size: 13.5px; align-items: center; }
.pg-settings .pgs-item:last-child { border-bottom: 0; }
.pg-settings .pgs-item .name { font-weight: 600; min-width: 0; overflow-wrap: anywhere; }
.pg-settings .pgs-item .pgs-side { display: flex; align-items: center; gap: 10px; justify-self: end; }
.pg-settings .pgs-item .sub { grid-column: 1 / -1; color: var(--ink-3); font-size: 12.5px; display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: center; }
.pg-settings .pgs-you { font-size: 11px; font-weight: 650; color: var(--acc-ink); background: var(--acc-soft); padding: 2px 6px; border-radius: 5px; margin-left: 6px; }
.pg-settings .pgs-foot { margin-top: 12px; }
.pg-settings .pgs-int { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; margin-top: 6px; font-size: 12.5px; color: var(--ink-2); }
.pg-settings .pgs-int .btn { min-height: 28px; padding: 4px 10px; font-size: 12.5px; }
.pg-settings .pgs-int .btn[aria-checked="true"] { background: var(--acc-soft); color: var(--acc-ink); border-color: transparent; }
@container (max-width: 720px) {
  .pg-settings .pgs-item { grid-template-columns: 1fr; }
  .pg-settings .pgs-item .pgs-side { justify-self: start; }
}
</style>`;
  const wrap = parts => `${STYLE}<div class="pg-settings">${parts.join('')}</div>`;
  const ago = iso => (Proto.ago ? Proto.ago(iso) : String(iso));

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

  const CONN = {
    tracking: { name: 'Tracking', env: '' },
    database: { name: 'Database', env: 'DATABASE_URL' },
    email: { name: 'Email', env: 'RESEND_API_KEY and ADMIN_EMAIL_FROM' },
    timezone: { name: 'Time zone', env: 'ANALYTICS_TIMEZONE' },
    internal: { name: 'Internal traffic', env: 'ANALYTICS_INTERNAL_IPS' },
    monid: { name: 'Monid', env: 'MONID_API_KEY' }
  };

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
  // An optional module from /admin/api/status modules (core/server/keys.ts): Off as a neutral pill until its settings
  // are set, as the Monid row does, then Connected, or Check this with the provider's own error as the detail.
  // PageSpeed works without a key, so with none set it is On. Google with its settings in but not connected yet is Not connected.
  const codes = (c, s) => c.esc(s).replace(/[A-Z][A-Z0-9_]{2,}/g, m => `<code>${m}</code>`);
  function moduleRow(c, r) {
    const state = !r.configured ? (r.set ? 'Not connected' : 'Off') : r.ok ? (r.set ? 'Connected' : 'On') : 'Check this';
    const kind = !r.configured ? 'neutral' : r.ok ? 'good' : 'warn';
    const envNote = r.settings ? `<span>${r.set ? 'Uses' : 'Optional'} ${codes(c, r.settings)}</span>` : '';
    return `<div class="pgs-item" data-module="${c.esc(r.key)}"><div class="name">${c.esc(r.name)}</div><div class="pgs-side">${c.pill(kind, state)}</div>
      <div class="sub"><span>${c.esc(r.detail || r.uses || '')}</span>${envNote}</div></div>`;
  }
  function connectionsCard(ctx) {
    const { c, status } = ctx;
    if (!status) return c.card({ title: 'Connections', icon: 'pulse', cls: 'err', body: `<div class="errmsg"><span>Could not load this.</span><button type="button" class="btn" data-retry>Retry</button></div>` });
    const rows = status.connections.map(r => {
      if (r.module) return moduleRow(c, r);
      const meta = CONN[r.key] || { name: r.name || r.key, env: '' };
      let detail = r.detail || '';
      if (r.key === 'tracking') detail = r.lastEventAt ? `Last event ${ago(r.lastEventAt)}` : (r.ok ? 'Ready. No events yet.' : 'No events yet. Check that the tracking script is on the site.');
      if (r.key === 'email' && !detail) detail = r.ok ? 'Sign-in links are sent by email.' : 'Not set up. Sign-in links are only written to the server log until it is.';
      if (r.key === 'database' && !detail) detail = r.ok ? 'Events and sign-ins are stored here.' : 'Not reachable.';
      const off = r.key === 'monid' && !r.configured;
      const state = r.key === 'timezone' ? (r.ok ? 'Set' : 'Check this') : r.key === 'internal' ? (!r.ok ? 'Check this' : Proto.showInternal && Proto.showInternal() ? 'Included' : 'Left out')
        : r.key === 'monid' ? (off ? 'Off' : r.ok ? 'Connected' : 'Check this') : r.ok ? 'Connected' : (r.key === 'tracking' ? 'Waiting for events' : 'Not set up');
      // ANALYTICS_INTERNAL_IPS and MONID_API_KEY are optional, so those rows say Uses only when set, and never Needs.
      const envNote = !meta.env ? '' : r.key === 'internal' ? (r.rules || !r.ok ? `<span>Uses <code>${c.esc(meta.env)}</code></span>` : `<span>Optional <code>${c.esc(meta.env)}</code></span>`)
        : r.key === 'monid' ? `<span>${off ? 'Optional' : 'Uses'} <code>${c.esc(meta.env)}</code></span>` : `<span>${r.ok ? 'Uses' : 'Needs'} <code>${c.esc(meta.env)}</code></span>`;
      return `<div class="pgs-item"><div class="name">${c.esc(meta.name)}</div><div class="pgs-side">${c.pill(off ? 'neutral' : r.ok ? 'good' : 'warn', state)}</div>
        <div class="sub"><span>${c.esc(detail)}</span>${envNote}</div>${r.key === 'internal' ? internalControls(c) : ''}</div>`;
    }).join('');
    return c.card({ title: 'Connections', icon: 'pulse', body: `<div class="pgs-list">${rows}</div>${c.muted('Keys are kept in your hosting settings. This page shows only the name of each setting, never its value.')}` });
  }

  Proto.register('settings', {
    summary: ctx => wrap([peopleCard(ctx), connectionsCard(ctx)]),
    pages: {
      people: ctx => wrap([peopleCard(ctx)]),
      connections: ctx => wrap([connectionsCard(ctx)])
    }
  });
})();
