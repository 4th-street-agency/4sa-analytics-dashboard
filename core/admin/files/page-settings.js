/* Settings, MVP: People (who can sign in) and Connections (tracking, database, email), both read only.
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
    const note = c.muted('People sign in with a link sent to their email. The sign-in page gives the same answer whether or not an address is allowed, so it never shows who has access.');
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
    timezone: { name: 'Time zone', env: 'ANALYTICS_TIMEZONE' }
  };
  function connectionsCard(ctx) {
    const { c, status } = ctx;
    if (!status) return c.card({ title: 'Connections', icon: 'pulse', cls: 'err', body: `<div class="errmsg"><span>Could not load this.</span><button type="button" class="btn" data-retry>Retry</button></div>` });
    const rows = status.connections.map(r => {
      const meta = CONN[r.key] || { name: r.name || r.key, env: '' };
      let detail = r.detail || '';
      if (r.key === 'tracking') detail = r.lastEventAt ? `Last event ${ago(r.lastEventAt)}` : (r.ok ? 'Ready. No events yet.' : 'No events yet. Check that the tracking script is on the site.');
      if (r.key === 'email' && !detail) detail = r.ok ? 'Sign-in links are sent by email.' : 'Not set up. Sign-in links are only written to the server log until it is.';
      if (r.key === 'database' && !detail) detail = r.ok ? 'Events and sign-ins are stored here.' : 'Not reachable.';
      const state = r.key === 'timezone' ? (r.ok ? 'Set' : 'Check this') : r.ok ? 'Connected' : (r.key === 'tracking' ? 'Waiting for events' : 'Not set up');
      return `<div class="pgs-item"><div class="name">${c.esc(meta.name)}</div><div class="pgs-side">${c.pill(r.ok ? 'good' : 'warn', state)}</div>
        <div class="sub"><span>${c.esc(detail)}</span>${meta.env ? `<span>${r.ok ? 'Uses' : 'Needs'} <code>${c.esc(meta.env)}</code></span>` : ''}</div></div>`;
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
