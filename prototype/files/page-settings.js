/* Settings: one page of grouped panels, like macOS System Settings inside Health cards.
   One access level (Isaac, 2026-10-21): everyone signed in sees every section and can change every setting.
   Local helpers: contrast(hex) for the brand color check, sw() toggle switch, tbl() plain table
   (no sort, since settings tables are short and some columns hold buttons). All figures SAMPLE. */
(function () {
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const TZ = { 'America/New_York': 'Eastern time', 'America/Chicago': 'Central time', 'America/Denver': 'Mountain time', 'America/Los_Angeles': 'Pacific time' };
  const STATUS = { 'Connected': 'good', 'Waiting on DNS': 'warn', 'Off': 'neutral' };
  // Card luminance, approximated from the shared scale: light card is --t0 (oklch 99.4%), dark card is --t10 (oklch 17%).
  const Y_LIGHT = 0.982, Y_DARK = 0.0049;

  const lum = hex => {
    const h = hex.replace('#', ''); const v = h.length === 3 ? h.split('').map(x => x + x).join('') : h;
    const ch = [0, 2, 4].map(i => parseInt(v.slice(i, i + 2), 16) / 255).map(x => x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4));
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  function contrast(hex) {
    const y = lum(hex), light = ratio(y, Y_LIGHT), dark = ratio(y, Y_DARK);
    const okL = light >= 3, okD = dark >= 3;
    const kind = okL && okD ? 'good' : 'warn';
    const text = okL && okD ? 'Passes 3:1 on light and dark cards' : !okL && !okD ? 'Fails 3:1 on light and dark cards' : !okL ? 'Too pale for light cards' : 'Too dark for dark cards';
    return { kind, text, detail: `${light.toFixed(1)}:1 on light cards, ${dark.toFixed(1)}:1 on dark cards` };
  }

  const sw = (on, label, editable) =>
    `<button type="button" class="pgs-sw" role="switch" aria-checked="${on}" aria-label="${label}"${editable ? '' : ' disabled'}><span class="knob"></span></button>`;
  const daySel = (day, label, enabled) =>
    `<select class="pgs-sel" aria-label="${label}"${enabled ? '' : ' disabled'}>${DAYS.map(d => `<option${d === day ? ' selected' : ''}>${d}</option>`).join('')}</select>`;
  const tbl = (cols, rows) =>
    `<div class="tblwrap"><table class="tbl pgs-tbl"><thead><tr>${cols.map(col => `<th${col.num ? ' class="num"' : ''}>${col.label || '<span class="pgs-vh">Actions</span>'}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((v, i) => `<td${cols[i].num ? ' class="num"' : ''}>${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  const row = (label, value, sub) =>
    `<div class="pgs-row"><div class="k">${label}</div><div class="val">${value}${sub ? `<div class="muted">${sub}</div>` : ''}</div></div>`;

  const STYLE = `<style>
.pg-settings { display: flex; flex-direction: column; gap: 12px; }
.pg-settings .pgs-rows { margin-top: 6px; }
.pg-settings .pgs-row { display: grid; grid-template-columns: minmax(130px, 200px) 1fr; gap: 4px 16px; padding: 11px 0; border-bottom: 1px solid var(--line); font-size: 13.5px; align-items: center; }
.pg-settings .pgs-row:last-child { border-bottom: 0; padding-bottom: 2px; }
.pg-settings .pgs-row .k { color: var(--ink-2); }
.pg-settings .pgs-row .val { min-width: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
.pg-settings .pgs-row, .pg-settings .pgs-row > * { min-width: 0; }
.pg-settings .pgs-row .val .pill { white-space: normal; max-width: 100%; }
.pg-settings .pgs-row .val > .muted { flex-basis: 100%; }
.pg-settings code, .pg-settings .pgs-code { font: 500 12px/1.3 ui-monospace, "SF Mono", Menlo, monospace; background: var(--raised); color: var(--ink); padding: 2px 6px; border-radius: 5px; overflow-wrap: anywhere; }
.pg-settings .pgs-swatch { width: 22px; height: 22px; border-radius: 50%; background: var(--accent); box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ink) 14%, transparent); flex: none; }
.pg-settings .pgs-hex { font-variant-numeric: tabular-nums; font-weight: 600; }
.pg-settings .pgs-logo { width: 44px; height: 44px; border-radius: 12px; border: 1.5px dashed var(--ink-3); display: grid; place-items: center; color: var(--ink-3); font-size: 11px; font-weight: 600; flex: none; }
.pg-settings .pgs-scale { display: grid; grid-template-columns: repeat(12, 1fr); gap: 3px; padding: 3px; border-radius: 10px; background: var(--raised); width: 100%; max-width: 460px; }
.pg-settings .pgs-scale i { display: block; aspect-ratio: 1; border-radius: 7px; box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ink) 8%, transparent); }
.pg-settings .pgs-scale-lab { display: grid; grid-template-columns: repeat(12, 1fr); gap: 3px; padding: 0 3px; width: 100%; max-width: 460px; font-size: 11px; color: var(--ink-3); text-align: center; font-variant-numeric: tabular-nums; }
.pg-settings .pgs-list { margin-top: 6px; }
.pg-settings .pgs-item { display: grid; grid-template-columns: 1fr auto; gap: 3px 12px; padding: 11px 0; border-bottom: 1px solid var(--line); font-size: 13.5px; align-items: center; }
.pg-settings .pgs-item:last-child { border-bottom: 0; }
.pg-settings .pgs-item .name { font-weight: 600; min-width: 0; overflow-wrap: anywhere; }
.pg-settings .pgs-item .pgs-side { display: flex; align-items: center; gap: 10px; justify-self: end; }
.pg-settings .pgs-item .sub { grid-column: 1 / -1; color: var(--ink-3); font-size: 12.5px; display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: center; }
.pg-settings .pgs-foot { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; margin-top: 12px; }
.pg-settings .pgs-foot .muted { flex: 1 1 260px; }
.pg-settings .pgs-url { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
.pg-settings .pgs-url .pgs-code { padding: 7px 10px; border-radius: 9px; font-size: 12.5px; }
.pg-settings .pgs-tbl th { cursor: default; }
.pg-settings .pgs-tbl td .btn { padding: 4px 10px; font-size: 12.5px; }
.pg-settings .pgs-tbl td.num .btn { margin-left: auto; }
.pg-settings .pgs-sw { position: relative; flex: none; width: 46px; height: 28px; border: 0; padding: 0; border-radius: 14px; cursor: pointer; background: color-mix(in oklch, var(--ink-3) 40%, transparent); transition: background-color .3s var(--spring); }
.pg-settings .pgs-sw .knob { position: absolute; top: 2px; left: 2px; width: 24px; height: 24px; border-radius: 12px; background: var(--t0); box-shadow: 0 1px 3px color-mix(in oklch, var(--t11) 30%, transparent); transition: transform .38s var(--spring), width .2s var(--spring); }
.pg-settings .pgs-sw[aria-checked="true"] { background: var(--accent); }
.pg-settings .pgs-sw[aria-checked="true"] .knob { transform: translateX(18px); }
.pg-settings .pgs-sw:active:not(:disabled) .knob { width: 28px; }
.pg-settings .pgs-sw[aria-checked="true"]:active:not(:disabled) .knob { transform: translateX(14px); }
.pg-settings .pgs-sw:disabled { cursor: default; opacity: .5; }
.pg-settings .pgs-sel { font: inherit; font-size: 13px; font-weight: 600; color: var(--ink); background: var(--raised); border: 0; border-radius: 9px; padding: 6px 10px; cursor: pointer; }
.pg-settings .pgs-sel:disabled { cursor: default; color: var(--ink-3); }
.pg-settings .pgs-vh { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.pg-settings .pgs-saved { font-size: 12px; color: var(--ink-3); min-width: 38px; opacity: 0; transition: opacity .3s var(--spring); }
.pg-settings .pgs-saved.on { opacity: 1; }
.pg-settings .pgs-state { font-size: 12.5px; color: var(--ink-3); min-width: 24px; }
.pg-settings .pgs-you { font-size: 11px; font-weight: 650; color: var(--acc-ink); background: var(--acc-soft); padding: 2px 6px; border-radius: 5px; margin-left: 6px; }
.pg-settings .pgs-sw:focus-visible, .pg-settings .pgs-sel:focus-visible, .pg-settings .btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@container (max-width: 720px) {
  .pg-settings .pgs-row { grid-template-columns: 1fr; gap: 6px; }
  .pg-settings .pgs-row .k { font-size: 12.5px; color: var(--ink-3); }
  .pg-settings .pgs-item { grid-template-columns: 1fr; }
  .pg-settings .pgs-item .pgs-side { justify-self: start; }
  .pg-settings .pgs-scale i { border-radius: 4px; }
  .pg-settings .pgs-scale { border-radius: 7px; }
}
</style>`;

  // Digest settings live in a store so they survive navigation. Rows are [address, on, day], seeded once from the data.
  const DIGEST = Proto.digestStore = Proto.digestStore || { rows: null };
  const digestRows = S => DIGEST.rows || (DIGEST.rows = S.digest.map(r => r.slice()));

  function digestCard(S, c) {
    const items = digestRows(S).map(([addr, on, day], i) => [addr, on, day, i]).map(([addr, on, day, i]) => {
      const editable = true;
      const who = c.esc(addr);
      return `<div class="pgs-item" data-digest="${i}">
        <div class="name">${who}</div>
        <div class="pgs-side"><span class="pgs-saved" data-saved role="status"></span><span class="pgs-state" aria-hidden="true">${on ? 'On' : 'Off'}</span>${sw(on, `Weekly email for ${who}`, editable)}</div>
        <div class="sub">Sends every ${daySel(day, `Day of week for ${who}`, editable && on)}</div>
      </div>`;
    }).join('');
    return c.card({ title: 'Email digest', icon: 'mail', body:
      `${c.muted('A short weekly email with leads, visitors and anything that needs attention.')}<div class="pgs-list">${items || c.muted('Your weekly email is not set up yet.')}</div>` });
  }

  const build = (ctx, view) => Proto.pages.settings._build(ctx, view);
  const PEOPLE = Proto.peopleStore = Proto.peopleStore || { added: [] };
  const CONN = Proto.connStore = Proto.connStore || { over: {} };
  const TOKENS = Proto.tokenStore = Proto.tokenStore || { added: [], revoked: [], n: 0 };
  // Tokens are tracked by id, never by name: seeded ones get s0, s1, ... and new ones t1, t2, ...
  const activeTokens = S => S.tokens.map((t, i) => [t[0], t[1], t[2], t[3], 's' + i]).concat(TOKENS.added).filter(t => !TOKENS.revoked.includes(t[4]));
  const ACTIONS = {
    'Tracking': () => 'Send a test event',
    'Google Search Console': s => s === 'Connected' ? 'Change account' : 'Connect Google',
    'PageSpeed Insights': () => 'Test the key',
    'Resend (email)': s => s === 'Connected' ? 'Send a test email' : 'Check DNS again',
    'DataForSEO': s => s === 'Connected' ? 'Turn off' : 'Add a key'
  };

  // Google Search Console: a "Sign in with Google" flow. In the real build this opens Google's own consent screen
  // for the read-only Search Console scope, owned by the client's Google Cloud project, and stores the refresh token
  // encrypted in the client's database. Here the consent step is simulated.
  function connectGoogle(ctx, opener) {
    const { d, c } = ctx, site = d.settings.site;
    let stage = 'start', pick = `sc-domain:${site.domain}`;
    const props = [[`sc-domain:${site.domain}`, 'Domain property, every page on the site'], [`https://www.${site.domain}/`, 'URL prefix property'], ['sc-domain:samedaygaragedoorservices.com', 'Another site this account can see']];
    const s = Proto.sheet({ opener, title: 'Connect Google Search Console', saveLabel: 'Continue with Google', onSave: ({ err }) => {
      if (stage === 'start') { stage = 'pick'; draw(); s.host.querySelector('[data-save]').textContent = 'Use this property'; return false; }
      const chosen = s.body.querySelector('input[name=gscp]:checked');
      if (!chosen) { err('Pick the property for this site.'); return false; }
      if (!chosen.value.includes(site.domain)) { err(`That property is not ${site.domain}. Pick the one for this site.`); return false; }
      CONN.over['Google Search Console'] = ['Connected', `Reads ${chosen.value} as isaac@4thstreetagency.com. Synced just now.`];
      return true;
    } });
    function draw() {
      s.body.innerHTML = stage === 'start'
        ? `<div class="fx-sec"><p style="font-size:14px;line-height:1.5">You'll sign in with a Google account that can already see <strong>${c.esc(site.domain)}</strong> in Search Console. Owner or full user both work.</p></div>
           <div class="fx-sec fx-prev"><div class="lab"><span>What the dashboard asks Google for</span></div><ul class="gsc-list"><li>Read the search data for properties you pick</li><li>Nothing else: it cannot change Search Console, see your email or act as you</li></ul></div>
           <p class="muted">The sign-in is stored in ${c.esc(site.name)}'s own database. Remove it any time from your Google account or here.</p>`
        : `<div class="fx-sec"><div class="gsc-who">Signed in as <strong>isaac@4thstreetagency.com</strong></div><label class="fl" style="margin-top:12px">Which property belongs to this site?</label>
           <div class="gsc-props">${props.map(([v, sub]) => `<label class="gsc-prop"><input type="radio" name="gscp" value="${c.esc(v)}"${v === pick ? ' checked' : ''}><span><b>${c.esc(v)}</b><small>${c.esc(sub)}</small></span></label>`).join('')}</div></div>
           <p class="muted">The dashboard pulls 16 months of history now, then syncs once a day. Google's data runs 2 to 3 days behind.</p>`;
    }
    draw();
  }
  function dataForSeoKey(ctx, opener) {
    const s = Proto.sheet({ opener, title: 'Add a DataForSEO key', saveLabel: 'Save and turn on', onSave: ({ err }) => {
      const login = s.body.querySelector('#dfs-login').value.trim(), pass = s.body.querySelector('#dfs-pass').value, cap = +s.body.querySelector('#dfs-cap').value;
      if (!login || !pass) { err('Enter the API login and password from the DataForSEO account.'); return false; }
      if (!Number.isInteger(cap) || cap < 5) { err('Set a monthly cap in whole dollars, at least $5.'); return false; }
      CONN.over['DataForSEO'] = ['Connected', `On. Capped at $${cap} a month. Billed per lookup to your own DataForSEO account.`];
      Proto.flags = Object.assign(Proto.flags || {}, { dataforseo: true });
      return true;
    } });
    s.body.innerHTML = `<div class="fx-sec"><p style="font-size:14px;line-height:1.5">Keyword research uses the client's own DataForSEO account, which bills per lookup. It adds search volume, difficulty and the keywords competitors rank for.</p></div>
      <div class="fx-sec grid2"><div><label class="fl" for="dfs-login">API login</label><input id="dfs-login" type="text" autocomplete="off"></div><div><label class="fl" for="dfs-pass">API password</label><input id="dfs-pass" type="password" autocomplete="new-password"></div></div>
      <div class="fx-sec"><label class="fl" for="dfs-cap">Monthly cap, in dollars</label><input id="dfs-cap" type="number" min="5" step="1" value="25"><p class="muted" style="margin-top:6px">Lookups stop for the month once the cap is reached. The key is saved in the hosting settings as DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD and never shown again.</p></div>`;
  }
  function createToken(ctx, opener) {
    const { c } = ctx;
    let made = null, madeAt = 0, access = 'Read only';
    // The table behind the sheet is redrawn at once, so Escape, the scrim and Done all leave the new token visible.
    // When the sheet goes away, put focus on the fresh Create token button, since the old one was replaced.
    const watchClose = () => { const mo = new MutationObserver(() => { if (!document.contains(s.host)) { mo.disconnect(); const b = document.querySelector('[data-token]'); if (b) b.focus(); } }); mo.observe(document.body, { childList: true, subtree: true }); };
    const s = Proto.sheet({ opener, title: 'Create an agent token', saveLabel: 'Create token', onSave: ({ err }) => {
      if (made) return Date.now() - madeAt < 180 ? false : true; // a double click must not close the one-time view
      const name = s.body.querySelector('#tk-name').value.trim();
      if (!name) { err('Name the token after the agent that will use it.'); return false; }
      if (activeTokens(ctx.d.settings).some(t => t[0].toLowerCase() === name.toLowerCase())) { err('A token with that name already exists.'); return false; }
      madeAt = Date.now();
      made = 'mcp_sample_' + Array.from({ length: 24 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 31)]).join('');
      TOKENS.added.push([name, access, 'Today', 'Never', 't' + (++TOKENS.n)]);
      Proto.rerender();
      watchClose();
      s.body.innerHTML = `<div class="fx-sec"><p style="font-size:14px;line-height:1.5">Copy it now. It is stored hashed, so it can't be shown again. Paste it into the agent's MCP settings with the address on this page.</p></div>
        <div class="pgs-url"><span class="pgs-code">${c.esc(made)}</span>${c.btn('Copy', { icon: 'copy', attrs: `data-copy="${c.esc(made)}"` })}</div><p class="muted" style="margin-top:8px">Sample token for the prototype. It does not open anything.</p>`;
      Proto.hydrate(s.body);
      s.host.querySelector('[data-save]').textContent = 'Done';
      s.host.querySelectorAll('.btn.quiet[data-close]').forEach(b => { b.hidden = true; });
      return false;
    } });
    s.body.innerHTML = `<div class="fx-sec"><label class="fl" for="tk-name">Name</label><input id="tk-name" type="text" placeholder="For example, Claude Code (Isaac)" maxlength="60"></div>
      <div class="fx-sec"><label class="fl">Access</label>${c.seg('tkacc', [['Read only', 'Read only'], ['Read and write', 'Read and write']], access)}<p class="muted" style="margin-top:6px">Read only can pull every report. Read and write can also mark ideas done, add date notes, and start or stop tests.</p></div>`;
    Proto.hydrate(s.body);
    s.body.addEventListener('segchange', e => { e.stopPropagation(); access = e.detail.value; });
  }

  // Invite links: Margin's outside reviewer link, kept only as a sign-in invite with an expiry. It gives full access,
  // like everyone else. Seeded invites come from the Site data; their last use is their latest feedback.
  const seededInvites = d => {
    const X = d.site; if (!X) return [];
    return X.people.filter(x => x[1] === 'Invite link').map(([name]) => {
      const ats = X.threads.filter(t => t.by === name).map(t => t.at).concat(...X.threads.map(t => t.replies.filter(r => r.by === name).map(r => r.at))).sort();
      const last = ats.length ? new Date(ats[ats.length - 1]).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
      return [name, '', `Signed in with an invite link${last ? `, last used ${last}` : ''}`, true];
    });
  };
  function inviteLink(ctx, opener) {
    const { d, c } = ctx, site = d.settings.site;
    let made = null, madeAt = 0;
    const watchClose = () => { const mo = new MutationObserver(() => { if (!document.contains(s.host)) { mo.disconnect(); const b = document.querySelector('[data-invite-link]'); if (b) b.focus(); } }); mo.observe(document.body, { childList: true, subtree: true }); };
    const s = Proto.sheet({ opener, title: 'Create an invite link', saveLabel: 'Create link', onSave: ({ err }) => {
      if (made) return Date.now() - madeAt < 180 ? false : true; // a double click must not close the one-time view
      const f = s.body.querySelector('#rl-name'), name = f.value.trim();
      if (!name) { err('Name the person the link is for, like "Dana (designer)".', f); return false; }
      const taken = d.settings.people.concat(seededInvites(d), PEOPLE.added).some(p => p[0].toLowerCase() === name.toLowerCase());
      if (taken) { err('Someone with that name already has access.', f); return false; }
      madeAt = Date.now();
      made = `https://${site.domain}/admin/invite?code=inv_sample_` + Array.from({ length: 20 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 31)]).join('');
      PEOPLE.added.push([name, '', 'Invite link created today, works until Nov 20', true]);
      Proto.rerender(); watchClose();
      s.body.innerHTML = `<div class="fx-sec"><p style="font-size:14px;line-height:1.5">Send this link to <strong>${c.esc(name)}</strong>. It is shown once and stored hashed, so copy it now. It signs them in for 30 days, on any device, with the same access as everyone else.</p></div>
        <div class="pgs-url"><span class="pgs-code">${c.esc(made)}</span>${c.btn('Copy', { icon: 'copy', attrs: `data-copy="${c.esc(made)}"` })}</div><p class="muted" style="margin-top:8px">Sample link for the prototype. It does not open anything.</p>`;
      Proto.hydrate(s.body);
      s.host.querySelector('[data-save]').textContent = 'Done';
      s.host.querySelectorAll('.btn.quiet[data-close]').forEach(b => { b.hidden = true; });
      return false;
    } });
    s.host.querySelector('.fx').classList.add('fx-small');
    s.body.innerHTML = `<div class="fx-sec"><label class="fl" for="rl-name">Who it is for</label><input id="rl-name" type="text" maxlength="60" placeholder="For example, Dana (designer)" autocomplete="off"></div>
      <p class="muted">For someone outside the company, like a designer, who has no address at the company domain. The link works for 30 days and gives the same access as everyone else.</p>`;
  }

  const FREEMAIL = ['gmail.com', 'googlemail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'aol.com', 'proton.me', 'protonmail.com', 'live.com', 'msn.com', 'gmx.com', 'yandex.com', 'mail.com', 'zoho.com', 'fastmail.com', 'hey.com'];
  const greet = who => { const f = (who.split('@')[0] || '').split('.')[0]; return f ? f.charAt(0).toUpperCase() + f.slice(1).toLowerCase() : 'there'; };

  // Add person: one address or a whole company domain, and the invite email it will send. Everyone gets the same access.
  function addPerson(ctx, opener) {
    const { d, c } = ctx, S = d.settings, site = S.site;
    const p = { kind: 'one', who: '', send: true, digest: false, day: 'Monday' };
    const keep = () => { // remember which control has focus (and the caret) so a redraw can give it back
      const a = document.activeElement; if (!a || !body.contains(a)) return null;
      const seg = a.closest('[data-seg]');
      const sel = a.id ? '#' + a.id : a.dataset.tog ? `[data-tog="${a.dataset.tog}"]` : seg && a.dataset.val != null ? `[data-seg="${seg.dataset.seg}"] [data-val="${a.dataset.val}"]` : null;
      return sel && { sel, s: a.selectionStart, e: a.selectionEnd };
    };
    const restore = k => { if (!k) return; const el = body.querySelector(k.sel); if (!el) return; el.focus(); try { if (k.s != null) el.setSelectionRange(k.s, k.e); } catch (x) { /* not a text field */ } };
    let body;
    const sheet = Proto.sheet({ opener, title: 'Add person', saveLabel: 'Add person', onSave: ({ err }) => {
      read();
      const all = S.people.concat(PEOPLE.added).map(x => x[0].toLowerCase());
      if (p.kind === 'one') {
        // Apostrophes are allowed before the @ (sean.o'brien@company.com). A curly one typed on a phone is stored as a straight one.
        const who = p.who.replace(/\u2019/g, "'").toLowerCase();
        if (!/^[^\s@"<>\u201c\u201d]+@[^\s@"'<>]+\.[a-z]{2,}$/.test(who)) { err('Enter a full email address, like name@company.com. No spaces, double quotes or angle brackets.'); return false; }
        if (all.includes(who)) { err('That address can already sign in.'); return false; }
        PEOPLE.added.push([who, '', p.send ? 'Invited today, not signed in yet' : 'Not invited yet, not signed in', true]);
        if (p.digest && !digestRows(S).some(r => r[0] === who)) digestRows(S).push([who, true, p.day]);
      } else {
        const dom = '@' + p.who.replace(/^@/, '').toLowerCase();
        if (!/^@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(dom)) { err('Enter a domain, like ohiovideowalls.com.'); return false; }
        if (FREEMAIL.includes(dom.slice(1))) { err(`Pick a company domain. Allowing everyone at ${dom.slice(1)} would let anyone in.`); return false; }
        if (all.includes(dom)) { err('That domain already has a rule.'); return false; }
        PEOPLE.added.push([dom, '', 'Domain rule']);
      }
      return true;
    } });
    body = sheet.body;
    const read = () => { const w = body.querySelector('#ap-who'); if (w) p.who = w.value.trim(); const dy = body.querySelector('#ap-day'); if (dy) p.day = dy.value; };
    const tog = (key, label, sub) => `<div class="switch"><span>${label}<small>${sub}</small></span><button class="tog" role="switch" data-tog="${key}" aria-checked="${p[key]}" aria-label="${label}"></button></div>`;
    function draw() {
      const one = p.kind === 'one', name = greet(p.who);
      body.innerHTML = `
        <div class="fx-sec"><label class="fl">Who</label>${c.seg('apkind', [['one', 'One person'], ['domain', 'Everyone at a domain']], p.kind)}</div>
        <div class="fx-sec"><label class="fl" for="ap-who">${one ? 'Email address' : 'Company domain'}</label>
          <input id="ap-who" type="text" value="${c.esc(p.who)}" placeholder="${one ? 'name@' + site.domain : site.domain}" autocomplete="off" spellcheck="false">
          <p class="muted" style="margin-top:6px">${one ? 'They sign in with a link sent to this address. No password.' : 'Anyone with an address at this domain can request a sign-in link. Each person signs in on their own.'}</p></div>
        ${one ? `<div class="fx-sec" style="display:flex;flex-direction:column;gap:8px">${tog('send', 'Email a sign-in link now', 'The link works once and expires in 15 minutes.')}${tog('digest', 'Weekly email digest', 'The Highlights and the four lead numbers, once a week.')}
          ${p.digest ? `<div class="grid2"><div><label class="fl" for="ap-day">Send on</label><select id="ap-day">${DAYS.map(x => `<option${x === p.day ? ' selected' : ''}>${x}</option>`).join('')}</select></div></div>` : ''}</div>` : ''}
        ${one && p.send ? `<div class="fx-sec fx-prev"><div class="lab"><span>The email they get</span><span class="r">Sent through ${c.esc(site.name)}'s own Resend account</span></div>
          <div class="ap-mail"><div class="ap-from"><b>${c.esc(site.name)} Analytics</b> &lt;analytics@mail.${c.esc(site.domain)}&gt;</div>
          <div class="ap-subj">Your sign-in link for ${c.esc(site.name)} analytics</div>
          <p data-greet>Hi ${c.esc(name)},</p><p>You can now see how ${c.esc(site.domain)} is doing: leads, visitors and what to change next.</p>
          <span class="ap-btn">Sign in</span><p class="muted">This link works once and expires in 15 minutes. If it expires, ask for a new one at ${c.esc(site.domain)}/admin.</p></div></div>` : ''}`;
      Proto.hydrate(body);
    }
    const redraw = () => { const k = keep(); draw(); restore(k); };
    body.addEventListener('segchange', e => { e.stopPropagation(); read(); if (e.detail.name === 'apkind') p.kind = e.detail.value; redraw(); });
    body.addEventListener('click', e => { const b = e.target.closest('[data-tog]'); if (!b) return; read(); p[b.dataset.tog] = !p[b.dataset.tog]; redraw(); });
    body.addEventListener('change', e => { if (e.target.id === 'ap-day') p.day = e.target.value; });
    body.addEventListener('input', e => { if (e.target.id === 'ap-who') { p.who = e.target.value.trim(); const n = body.querySelector('[data-greet]'); if (n) n.textContent = `Hi ${greet(p.who)},`; } });
    draw();
  }

  Proto.register('settings', {
    summary: ctx => build(ctx, 'general'),
    pages: { people: x => build(x, 'people'), connections: x => build(x, 'connections'), agents: x => build(x, 'agents'), digest: x => build(x, 'digest'), data: x => build(x, 'data') },
    _build({ d, c }, view) {
      const S = d.settings, site = S.site, g = S.goals;

      const ct = contrast(site.color);
      const siteCard = c.card({ title: 'Site', icon: 'device', body: `<div class="pgs-rows">
        ${row('Name', `<strong>${c.esc(site.name)}</strong>`)}
        ${row('Domain', c.esc(site.domain))}
        ${row('Time zone', `${c.esc(TZ[site.timezone] || site.timezone)} <code>${c.esc(site.timezone)}</code>`, 'Days and weeks on every page start and end in this time zone.')}
        ${row('Logo', `<span class="pgs-logo">Logo</span>${c.btn('Refresh from site', { kind: 'quiet', attrs: 'data-logo' })}`, `Taken from ${c.esc(site.domain)} at setup, from the site's own logo file. Refresh after the site's logo changes.`)}
        ${row('Brand color', `<span class="pgs-swatch"></span><span class="pgs-hex" data-pgs-hex>${c.esc(site.color.toUpperCase())}</span>${c.pill(ct.kind, ct.text)}`,
          `<span data-pgs-ratio>${c.esc(ct.detail)}</span>. Charts and labels use this color, so it needs at least 3:1 against both card colors.`)}
        ${row('Tinted scale', `<div class="pgs-scale" role="img" aria-label="Twelve step scale tinted with the brand color">${Array.from({ length: 12 }, (_, i) => `<i style="background:var(--t${i})"></i>`).join('')}</div><div class="pgs-scale-lab" aria-hidden="true">${Array.from({ length: 12 }, (_, i) => `<span>${i}</span>`).join('')}</div>`,
          'Backgrounds, cards and text are all built from these 12 steps, so the whole dashboard leans toward your color.')}
      </div>` });

      const goalsCard = c.card({ title: 'Goals', icon: 'rank', body: `<div class="pgs-rows">
        ${row('Target conversion rate', `<strong>${g.target}%</strong> of visits become a lead`)}
      </div>
      ${tbl([{ label: 'Event' }, { label: 'Event name' }, { label: 'Counts as a lead', num: true }],
        g.leadEvents.map(([label, name, lead]) => [c.esc(label), `<code>${c.esc(name)}</code>`, lead ? c.pill('good', 'Yes') : c.pill('neutral', 'No')]))}
      ${c.muted('Only events marked Yes add to your lead count and conversion rate.')}` });

      const peopleCard = c.card({ title: 'People', icon: 'users', body: `<div class="pgs-list">${S.people.concat(seededInvites(d), PEOPLE.added).map(([who, , last, fresh]) => {
        const isDomain = who.startsWith('@');
        return `<div class="pgs-item"><div class="name">${isDomain ? `Anyone with an <code>${c.esc(who)}</code> address` : c.esc(who)}</div>
          <div class="sub">${isDomain ? 'Domain rule. Each person signs in on their own.' : fresh ? c.esc(last) : `Last sign-in ${c.esc(last)}`}</div></div>`;
      }).join('')}</div>
      <div class="pgs-foot">${c.muted('People sign in with a link sent to their email. The sign-in page gives the same response whether or not an address is allowed, so it never reveals who has access. Everyone listed here sees every page and can use every action.')}<span style="display:flex;gap:8px;flex-wrap:wrap">${c.btn('Create invite link', { kind: 'quiet', icon: 'plus', attrs: 'data-invite-link' })}${c.btn('Add person', { icon: 'plus', attrs: 'data-add-person' })}</span></div>` });

      const connCard = c.card({ title: 'Connections', icon: 'pulse', body: `${c.note(`Every account below is in the name of <strong>${c.esc(site.name)}</strong>. 4th Street Agency is only invited, so you keep every account and its history if you ever part ways.`)}
      <div class="pgs-list">${S.connections.map(x => CONN.over[x[0]] ? [x[0], ...CONN.over[x[0]], x[3]] : x).map(r => [r[0], r[1], String(r[2]), r[3]]).map(([name, status, detail, env]) =>
        `<div class="pgs-item"><div class="name">${c.esc(name)}</div><div class="pgs-side">${c.pill(STATUS[status] || 'neutral', status)}${ACTIONS[name] ? c.btn(ACTIONS[name](status), { kind: 'quiet', attrs: `data-conn="${c.esc(name)}"` }) : ''}</div>
          <div class="sub"><span>${c.esc(detail)}</span><span>Needs <code>${c.esc(env)}</code></span></div></div>`).join('')}</div>
      ${c.muted('Keys are kept in your hosting settings. This page shows only the name of each setting, never its value.')}` });

      const agentCard = c.card({ title: 'Agent access', icon: 'bot', body: `${c.muted('AI agents like Claude can read this dashboard through this address, using a token below.')}
      <div class="pgs-url"><span class="pgs-code">${c.esc(S.mcpUrl)}</span>${c.btn('Copy', { icon: 'copy', attrs: `data-copy="${c.esc(S.mcpUrl)}" aria-label="Copy the agent address"` })}</div>
      ${tbl([{ label: 'Name' }, { label: 'Access' }, { label: 'Created' }, { label: 'Last used' }, { label: '', num: true }],
        activeTokens(S).map(([name, access, created, used, id]) => [`<strong>${c.esc(name)}</strong>`, c.pill(access === 'Read only' ? 'neutral' : 'acc', access), c.esc(created), c.esc(used), c.btn('Revoke', { kind: 'quiet', attrs: `data-revoke="${c.esc(name)}" data-id="${c.esc(id)}" data-name="${c.esc(name)}" aria-label="Revoke ${c.esc(name)}"` })]))}
      <div class="pgs-foot">${c.muted('Tokens are stored hashed in your own database, so nobody can read them back. A new token is shown once, when you create it.')}${c.btn('Create token', { icon: 'plus', attrs: 'data-token' })}</div>` });

      const dataCard = c.card({ title: 'Data', icon: 'clock', body: `<div class="pgs-rows">
        ${row('How long data is kept', c.esc(S.retention.charAt(0).toUpperCase() + S.retention.slice(1)), 'Stored in your own database.')}
        ${row('Export', `${c.pill('neutral', 'Later')}`, 'Download everything as a file. Coming in a later version.')}
      </div>` });

      const V = { general: siteCard + goalsCard, people: peopleCard, connections: connCard, agents: agentCard, digest: digestCard(S, c), data: dataCard };
      return `${STYLE}<div class="pg-settings">${V[view]}</div>`;
    },
    hydrate(root, ctx) {
      const ap = root.querySelector('[data-add-person]'); if (ap) ap.addEventListener('click', () => addPerson(ctx, ap));
      const tk = root.querySelector('[data-token]'); if (tk) tk.addEventListener('click', () => createToken(ctx, tk));
      const rl = root.querySelector('[data-invite-link]'); if (rl) rl.addEventListener('click', () => inviteLink(ctx, rl));
      root.querySelectorAll('[data-revoke]').forEach(b => b.addEventListener('click', () => Proto.confirm({ opener: b, title: `Revoke ${b.dataset.name}?`, confirmLabel: 'Revoke token', text: 'The agent using it loses access at once. Anything it already pulled stays where it is.', onConfirm: () => TOKENS.revoked.push(b.dataset.id) })));
      const lg = root.querySelector('[data-logo]'); if (lg) lg.addEventListener('click', () => { lg.textContent = 'Checking the site'; lg.disabled = true; setTimeout(() => { lg.textContent = 'Up to date'; }, 700); });
      root.querySelectorAll('[data-conn]').forEach(b => b.addEventListener('click', () => {
        const n = b.dataset.conn, cur = (CONN.over[n] || ctx.d.settings.connections.find(x => x[0] === n).slice(1))[0];
        const flash = (status, detail) => { CONN.over[n] = [status, detail]; Proto.rerender(); };
        if (n === 'Google Search Console') return connectGoogle(ctx, b);
        if (n === 'DataForSEO') return cur === 'Connected' ? Proto.confirm({ opener: b, title: 'Turn off keyword research?', confirmLabel: 'Turn off', text: 'Lookups stop and nothing more is billed. Saved keyword ideas stay.', onConfirm: () => { CONN.over[n] = ['Off', 'Optional. Uses your own DataForSEO account, billed per lookup']; Proto.flags = Object.assign(Proto.flags || {}, { dataforseo: false }); } }) : dataForSeoKey(ctx, b);
        b.disabled = true; b.textContent = 'Checking';
        setTimeout(() => {
          if (n === 'Tracking') flash('Connected', 'Test event received 1 second ago.');
          if (n === 'PageSpeed Insights') flash('Connected', 'The key works. Last run Oct 20.');
          if (n === 'Resend (email)') flash(cur, cur === 'Connected' ? 'Test email sent to isaac@4thstreetagency.com.' : 'Checked just now. The DNS records are not live yet. Changes can take up to a day.');
        }, 800);
      }));
      // Digest switches and day pickers write to Proto.digestStore, so they persist, and flash a quiet Saved stamp.
      root.querySelectorAll('.pg-settings [data-digest]').forEach(item => {
        const sw = item.querySelector('.pgs-sw'), state = item.querySelector('.pgs-state'), sel = item.querySelector('.pgs-sel'), stamp = item.querySelector('[data-saved]');
        const row = digestRows(ctx.d.settings)[+item.dataset.digest];
        let t;
        const saved = () => { if (!stamp) return; stamp.textContent = 'Saved'; stamp.classList.add('on'); clearTimeout(t); t = setTimeout(() => stamp.classList.remove('on'), 2500); };
        if (sw && !sw.disabled) sw.addEventListener('click', () => {
          const on = sw.getAttribute('aria-checked') !== 'true';
          row[1] = on; sw.setAttribute('aria-checked', String(on));
          if (state) state.textContent = on ? 'On' : 'Off';
          if (sel) sel.disabled = !on;
          saved();
        });
        if (sel && !sel.hasAttribute('data-ro')) sel.addEventListener('change', () => { row[2] = sel.value; saved(); });
      });
      // Brand color: the prototype can switch the accent without a re-render, so keep the hex and contrast check in sync.
      const hexEl = root.querySelector('[data-pgs-hex]');
      if (!hexEl) return;
      const doc = document.documentElement;
      const sync = () => {
        if (!doc.contains(hexEl)) { mo.disconnect(); return; }
        const hex = getComputedStyle(doc).getPropertyValue('--accent').trim();
        if (!/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(hex)) return;
        const ct = contrast(hex), pill = hexEl.nextElementSibling, ratioEl = root.querySelector('[data-pgs-ratio]');
        hexEl.textContent = hex.toUpperCase();
        if (pill) { pill.className = `pill ${ct.kind}`; pill.textContent = ct.text; }
        if (ratioEl) ratioEl.textContent = ct.detail;
      };
      const mo = new MutationObserver(sync);
      mo.observe(doc, { attributes: true, attributeFilter: ['style'] });
      sync();
    }
  });
})();
