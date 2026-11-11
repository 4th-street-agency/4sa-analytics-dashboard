// Remembered browsers: Settings > People says how long a browser stays signed in, and Sign out of every browser asks
// first, then signs this person out everywhere and shows the sign-in card.
export async function run({ open, ok, BASE, AXE }) {
  const s = { signedIn: true };
  const { ctx, page } = await open(1440, 900, s, { url: BASE + '#/settings/people' });
  await page.waitForSelector('.pg-settings [data-signout-all]');
  const text = await page.locator('.pg-settings').innerText();
  ok('sessions: People says a browser stays signed in for 30 days after its last visit', /stays signed in for 30 days after its last visit/.test(text), text.slice(0, 300));
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => (await axe.run(document.querySelector('.pg-settings'), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } })).violations.map(x => x.id));
  ok('sessions: axe on People with the sign-out button: 0 violations', v.length === 0, v.join(', '));

  await page.locator('[data-signout-all]').focus(); await page.keyboard.press('Enter');
  const dlg = page.getByRole('dialog', { name: 'Sign out of every browser?' }); await dlg.waitFor(); await page.waitForTimeout(450);
  await page.keyboard.press('Escape'); await page.waitForTimeout(350);
  ok('sessions: Escape cancels, and nothing is sent', await dlg.count() === 0 && !s.hits.some(h => /^POST logout/.test(h)), s.hits.filter(h => /logout/.test(h)).join(', '));

  await page.locator('[data-signout-all]').click(); await dlg.waitFor(); await page.waitForTimeout(450);
  await dlg.getByRole('button', { name: 'Sign out everywhere' }).click();
  await page.waitForSelector('#signin', { state: 'visible' });
  ok('sessions: confirming sends POST logout?all=1 and shows the sign-in card', s.hits.includes('POST logout?all=1'), s.hits.filter(h => /logout/.test(h)).join(', '));
  await ctx.close();

  // A site that sets ANALYTICS_SESSION_DAYS: /me says so and People repeats it.
  const t = await open(390, 800, { signedIn: true, meExtra: { sessionDays: 7 } }, { url: BASE + '#/settings/people' });
  await t.page.waitForSelector('.pg-settings [data-signout-all]');
  const m = await t.page.evaluate(() => ({ text: document.querySelector('.pg-settings').innerText, doc: document.documentElement.scrollWidth, vw: innerWidth, h: document.querySelector('[data-signout-all]').getBoundingClientRect().height }));
  ok('sessions: at 390px, People names the site\'s own lifetime, fits the width, and the button is at least 24px', /for 7 days/.test(m.text) && m.doc <= m.vw && m.h >= 24, JSON.stringify({ doc: m.doc, vw: m.vw, h: m.h }));
  await t.ctx.close();
}

// /me with the site's session lifetime when a test sets it.
export function mock(ep, req, url, s, answer) {
  if (ep !== 'me' || !s.meExtra || !s.signedIn) return undefined;
  return answer(200, { signedIn: true, email: 'owner@sample.test', env: 'production', canEditFunnels: false, ...s.meExtra });
}
