// Agent keys on Settings, Connections, Agent access (core/server/agent-keys.ts):
//   A  Create agent key asks for a name and Full or Read only; an empty name is refused at the field.
//   B  The one-time sheet: says once that the key is not shown again, and copies the URL, the Claude Code command with
//      the key, the Codex command and config.toml lines, the JSON snippet and the key, each exactly. Closing it leaves no trace of the key in the page.
//   C  Revoke asks first: Escape cancels and sends nothing, Revoke key sends one DELETE and the key leaves the list.
//   D  ANALYTICS_MCP_KEY alone says agents use it and a key can be created here; before the migration it says so.
//   E  axe 0 violations (light and dark, page and sheets), and nothing scrolls sideways at 390px.
// The mock answers agent-keys only when the state carries keys: { state: 'none' | 'master' | 'list' | 'migrate' }. The
// status comes from checks/connections.mjs (state.conn). Screenshots: keys-*.png in the screenshot folder.
import path from 'node:path';
import { keysAnswer, keyRow, HOSTILE } from '../fixtures/agent-keys.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];
// A made-up value in the shape of a key, for the mock only. It opens nothing.
const FAKE = 'ak_' + ('MockKeyForTheBrowserCheckOnly' + '0123456789abcdef').slice(0, 40);

export function mock(ep, req, url, s, answer) {
  if (!s.keys || ep !== 'agent-keys') return undefined;
  const K = s.keys, m = req.method();
  if (K.state === 'migrate') return answer(503, { ok: false, message: 'Agent keys need the database migration. Run it (INSTALL.md step 3), then reload.' });
  if (!K.answer) K.answer = keysAnswer(K.state);
  if (m === 'GET') return answer(200, K.answer);
  if (m === 'POST') {
    const b = req.postDataJSON();
    (K.posts = K.posts || []).push(b);
    if (!String(b.label || '').trim()) return answer(400, { ok: false, message: 'Give the key a name, such as who or what will use it.', field: 'label' });
    const row = keyRow(10 + K.posts.length, String(b.label).trim(), b.scope, { prefix: FAKE.slice(0, 11) });
    K.answer.keys.unshift(row);
    return answer(201, { ok: true, key: row, secret: FAKE });
  }
  if (m === 'DELETE') {
    const id = Number(url.searchParams.get('id'));
    (K.deletes = K.deletes || []).push(id);
    const row = K.answer.keys.find(k => k.id === id && !k.revokedAt);
    if (!row) return answer(404, { ok: false, message: 'That key is gone or already revoked. Reload the page.' });
    row.revokedAt = new Date().toISOString();
    return answer(200, { ok: true, key: row });
  }
  return undefined;
}

const mcpOn = { key: 'mcp', name: 'Agent access', settings: 'ANALYTICS_MCP_KEY', uses: 'What Agent access turns on.', ok: true, configured: true, set: true, detail: 'Set. No agent has called yet.' };
const mcpOff = { ...mcpOn, ok: false, configured: false, set: false, detail: 'Off. What Agent access turns on.' };
const modulesWith = mcp => [{ key: 'monid', name: 'Monid', settings: 'MONID_API_KEY', uses: 'Checks target prompts.', ok: true, configured: true, set: true, detail: 'Set.' }, mcp];

export async function run({ open, ok, OUT, BASE, AXE }) {
  const CONN = BASE + '#/settings/connections';
  const init = () => { window.__copied = ''; try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { window.__copied = t; } }, configurable: true }); } catch (err) { /* left as is */ } };
  const axeOn = async (page, sel) => {
    await page.waitForTimeout(450);
    if (!(await page.evaluate(() => typeof axe !== 'undefined'))) await page.addScriptTag({ content: AXE });
    return page.evaluate(async ([s, tags]) => (await axe.run(document.querySelector(s) || document, { runOnly: { type: 'tag', values: tags } })).violations
      .map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).slice(0, 3).join(' | ')}`), [sel, AXE_TAGS]);
  };
  const fits = page => page.evaluate(() => {
    const m = document.querySelector('#main') || document.documentElement, b = document.querySelector('.fx-host:not(.fx-closing) .fx-body');
    return { doc: document.documentElement.scrollWidth - innerWidth, main: m.scrollWidth - m.clientWidth, sheet: b ? b.scrollWidth - b.clientWidth : 0 };
  });
  const gone = page => page.waitForFunction(() => !document.querySelector('.fx-host'));

  // ---------- A, B, C: create, reveal, revoke ----------
  {
    const s = { signedIn: true, conn: { modules: modulesWith(mcpOff) }, keys: { state: 'none' } };
    const { ctx, page } = await open(1440, 1000, s, { url: CONN, init });
    await page.waitForSelector('[data-conn="mcp"] [data-key-create]');
    const create = page.locator('[data-conn="mcp"] [data-key-create]');
    ok('agent keys A: with no key, Create agent key is the primary step on the Agent access row', await create.evaluate(b => b.classList.contains('primary')) && await page.locator('[data-conn="mcp"] .pgs-key').count() === 0);
    await page.locator('[data-conn="mcp"]').screenshot({ path: path.join(OUT, 'keys-A-row-off-1440.png') });
    await create.click();
    const sheet = page.getByRole('dialog', { name: 'Create agent key' });
    await sheet.waitFor(); await page.waitForTimeout(450);
    ok('agent keys A: the sheet asks for a name, with Full checked and Read only offered, focus in the name field',
      await page.evaluate(() => document.activeElement && document.activeElement.id === 'ak-label')
        && await sheet.getByRole('radio', { name: /^Full/ }).isChecked() && await sheet.getByRole('radio', { name: /^Read only/ }).count() === 1
        && await sheet.getByRole('textbox', { name: 'Name' }).count() === 1);
    let v = await axeOn(page, '.fx-host');
    ok('agent keys A: axe on the create sheet: 0 violations', v.length === 0, v.join('; '));
    await sheet.getByRole('button', { name: 'Create key' }).click();
    await page.waitForFunction(() => /Give the key a name/.test(document.querySelector('.fx-foot .err').textContent));
    ok('agent keys A: an empty name is refused at the field and nothing is sent', await page.evaluate(() => document.activeElement.id === 'ak-label' && document.activeElement.getAttribute('aria-invalid') === 'true') && !(s.keys.posts || []).length);
    await page.locator('#ak-label').fill('Laptop agent');
    await sheet.getByRole('radio', { name: /^Read only/ }).check();
    await page.screenshot({ path: path.join(OUT, 'keys-A-create-1440.png') });
    await sheet.getByRole('button', { name: 'Create key' }).click();
    const rv = page.getByRole('dialog', { name: 'Agent key created' });
    await rv.waitFor(); await page.waitForTimeout(450);
    ok('agent keys A: Create key sends the name and the scope only', JSON.stringify(s.keys.posts) === JSON.stringify([{ label: 'Laptop agent', scope: 'read' }]), JSON.stringify(s.keys.posts));

    const url = await page.evaluate(() => location.origin + '/admin/api/mcp');
    const want = {
      'Copy URL': url,
      'Copy command': `claude mcp add --scope user --transport http analytics ${url} --header "Authorization: Bearer ${FAKE}"`,
      'Copy Codex command': `codex mcp add analytics --url ${url}`,
      'Copy Codex config': `[mcp_servers.analytics]\nurl = "${url}"\nbearer_token_env_var = "ANALYTICS_AGENT_KEY"`,
      'Copy JSON': JSON.stringify({ mcpServers: { analytics: { type: 'http', url, headers: { Authorization: `Bearer ${FAKE}` } } } }),
      'Copy key': FAKE
    };
    const said = await rv.innerText();
    ok('agent keys B: the sheet says once that the key will not be shown again', (said.match(/will not be shown again/g) || []).length === 1, said);
    const shown = await rv.locator('.pgs-rv code').allInnerTexts();
    ok('agent keys B: it shows the URL, the Claude Code command, the Codex command and config, the JSON and the key, in that order', JSON.stringify(shown) === JSON.stringify(Object.values(want)), JSON.stringify(shown));
    const copied = [];
    for (const [name, text] of Object.entries(want)) {
      await rv.getByRole('button', { name }).click();
      const got = await page.evaluate(() => window.__copied);
      copied.push([name, got === text]);
      await page.evaluate(() => { window.__copied = ''; });
    }
    ok('agent keys B: each copy button copies exactly its text', copied.every(x => x[1]), JSON.stringify(copied));
    let json = null; try { json = JSON.parse(want['Copy JSON']); } catch (err) { /* checked below */ }
    ok('agent keys B: the JSON snippet is valid and carries the URL and the bearer key', json && json.mcpServers.analytics.type === 'http' && json.mcpServers.analytics.headers.Authorization === `Bearer ${FAKE}`);
    v = await axeOn(page, '.fx-host');
    ok('agent keys B: axe on the one-time sheet: 0 violations', v.length === 0, v.join('; '));
    await page.screenshot({ path: path.join(OUT, 'keys-B-reveal-1440.png') });
    await rv.getByRole('button', { name: 'Done' }).click();
    const right = await page.evaluate(k => ({ html: document.documentElement.outerHTML.includes(k), text: document.body.innerText.includes(k) }), FAKE);
    ok('agent keys B: the moment it closes, the key is out of the page (markup, attributes and text)', !right.html && !right.text, JSON.stringify(right));
    await gone(page);
    await page.waitForFunction(() => document.querySelectorAll('[data-conn="mcp"] .pgs-key').length === 1 && document.activeElement && document.activeElement.hasAttribute('data-key-create'));
    const after = await page.evaluate(k => ({ html: document.documentElement.outerHTML.includes(k), store: JSON.stringify({ ...localStorage, ...sessionStorage }).includes(k) }), FAKE);
    ok('agent keys B: after the redraw the key is still nowhere in the page or storage, and focus is back on Create agent key', !after.html && !after.store, JSON.stringify(after));
    const item = await page.locator('[data-conn="mcp"] .pgs-key').innerText();
    ok('agent keys B: the list shows the name, Read only, the first characters and Never used, with Revoke', /Laptop agent/.test(item) && /Read only/.test(item) && item.includes(FAKE.slice(0, 11) + '…')
      && /Never used/.test(item) && !item.includes(FAKE.slice(11)) && await page.getByRole('button', { name: 'Revoke Laptop agent' }).count() === 1, item);
    ok('agent keys B: the row says the key was created', /Created Laptop agent\./.test(await page.locator('[data-conn="mcp"] .pgs-msg').innerText()));

    // C: Revoke, with Escape first.
    await page.getByRole('button', { name: 'Revoke Laptop agent' }).click();
    const ask = page.getByRole('dialog', { name: 'Revoke Laptop agent?' });
    await ask.waitFor(); await page.waitForTimeout(450);
    v = await axeOn(page, '.fx-host');
    ok('agent keys C: axe on the revoke confirm: 0 violations', v.length === 0, v.join('; '));
    await page.screenshot({ path: path.join(OUT, 'keys-C-revoke-1440.png') });
    await page.keyboard.press('Escape');
    await gone(page);
    ok('agent keys C: Escape cancels: nothing is sent, the key stays, focus returns to its Revoke', !(s.keys.deletes || []).length && await page.locator('[data-conn="mcp"] .pgs-key').count() === 1
      && await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('aria-label') === 'Revoke Laptop agent'));
    await page.getByRole('button', { name: 'Revoke Laptop agent' }).click();
    await ask.waitFor(); await page.waitForTimeout(450);
    await ask.getByRole('button', { name: 'Revoke key' }).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-conn="mcp"] .pgs-key').length === 0 && /Revoked Laptop agent\./.test(document.querySelector('[data-conn="mcp"] .pgs-msg').textContent));
    ok('agent keys C: Revoke key sends one DELETE for that key and it leaves the list', JSON.stringify(s.keys.deletes) === JSON.stringify([11]), JSON.stringify(s.keys.deletes));
    await ctx.close();
  }

  // ---------- D: the master key alone, a list, before the migration ----------
  {
    const m = await open(1440, 1000, { signedIn: true, conn: { modules: modulesWith(mcpOn) }, keys: { state: 'master' } }, { url: CONN });
    await m.page.waitForSelector('[data-conn="mcp"] [data-key-create]');
    const t = await m.page.locator('[data-conn="mcp"]').innerText();
    ok('agent keys D: with ANALYTICS_MCP_KEY alone, the row says agents use it and a key can be created here, and never to visit hosting',
      /Agents connect with the ANALYTICS_MCP_KEY key from the hosting settings\. You can also create a key here\./.test(t) && !/Add ANALYTICS_MCP_KEY|hosting settings, then redeploy/.test(t)
        && !(await m.page.locator('[data-conn="mcp"] [data-key-create]').evaluate(b => b.classList.contains('primary'))), t);
    await m.ctx.close();
    const l = await open(1440, 1000, { signedIn: true, conn: { modules: modulesWith(mcpOn) }, keys: { state: 'list' } }, { url: CONN });
    await l.page.waitForSelector('[data-conn="mcp"] .pgs-key');
    const names = await l.page.locator('[data-conn="mcp"] .pgs-key-name').allInnerTexts();
    ok('agent keys D: the list shows live keys only, newest first, names as text', JSON.stringify(names) === JSON.stringify(['Laptop agent', HOSTILE]) && await l.page.locator('[data-conn="mcp"] img').count() === 0, JSON.stringify(names));
    ok('agent keys D: last used reads as a time ago', /Last used 3 hours ago/.test(await l.page.locator('[data-conn="mcp"] .pgs-key').first().innerText()));
    await l.page.locator('[data-conn="mcp"]').scrollIntoViewIfNeeded();
    await l.page.locator('[data-conn="mcp"]').screenshot({ path: path.join(OUT, 'keys-D-list-1440.png') });
    let v = await axeOn(l.page, '.pg-settings');
    ok('agent keys D: axe on Connections with a key list: 0 violations', v.length === 0, v.join('; '));
    await l.ctx.close();
    const d = await open(1440, 1000, { signedIn: true, conn: { modules: modulesWith(mcpOn) }, keys: { state: 'list' } }, { url: CONN, scheme: 'dark' });
    await d.page.waitForSelector('[data-conn="mcp"] .pgs-key');
    v = await axeOn(d.page, '.pg-settings');
    ok('agent keys D: axe on Connections with a key list, dark: 0 violations', v.length === 0, v.join('; '));
    await d.ctx.close();
    const g = await open(1440, 1000, { signedIn: true, conn: { modules: modulesWith(mcpOn) }, keys: { state: 'migrate' } }, { url: CONN });
    await g.page.waitForSelector('[data-conn="mcp"] [data-mcp-url]');
    const gt = await g.page.locator('[data-conn="mcp"]').innerText();
    ok('agent keys D: before the migration the row says it needs a database update and offers no Create', /Agent keys need a database update/.test(gt) && await g.page.locator('[data-key-create]').count() === 0, gt);
    await g.ctx.close();
  }

  // ---------- E: 390px ----------
  {
    const s = { signedIn: true, conn: { modules: modulesWith(mcpOn) }, keys: { state: 'list' } };
    const { ctx, page } = await open(390, 844, s, { url: CONN, init });
    await page.waitForSelector('[data-conn="mcp"] .pgs-key');
    let f = await fits(page);
    ok('agent keys E: at 390px the key list does not scroll sideways', f.doc <= 0 && f.main <= 0, JSON.stringify(f));
    await page.locator('[data-conn="mcp"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(OUT, 'keys-E-list-390.png') });
    await page.locator('[data-conn="mcp"] [data-key-create]').click();
    const sheet = page.getByRole('dialog', { name: 'Create agent key' });
    await sheet.waitFor(); await page.waitForTimeout(450);
    f = await fits(page);
    ok('agent keys E: at 390px the create sheet does not scroll sideways', f.doc <= 0 && f.main <= 0 && f.sheet <= 0, JSON.stringify(f));
    await page.locator('#ak-label').fill('Phone agent');
    await sheet.getByRole('button', { name: 'Create key' }).click();
    const rv = page.getByRole('dialog', { name: 'Agent key created' });
    await rv.waitFor(); await page.waitForTimeout(450);
    f = await fits(page);
    ok('agent keys E: at 390px the one-time sheet wraps the command and JSON, with no sideways scroll', f.doc <= 0 && f.main <= 0 && f.sheet <= 0, JSON.stringify(f));
    const v = await axeOn(page, '.fx-host');
    ok('agent keys E: axe on the one-time sheet at 390px: 0 violations', v.length === 0, v.join('; '));
    await page.screenshot({ path: path.join(OUT, 'keys-E-reveal-390.png') });
    await page.keyboard.press('Escape');
    await gone(page);
    ok('agent keys E: Escape closes the one-time sheet and the key leaves the page', !(await page.evaluate(k => document.documentElement.outerHTML.includes(k), FAKE)));
    await ctx.close();
  }
}
