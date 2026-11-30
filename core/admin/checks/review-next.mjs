// The sign-in card's ?next=. On the review site the gate sends a person whose review pass ran out to /admin/?next=<page>.
// If they are still signed in (/me answers signedIn with reviewSite: true), the dashboard sends them back to the page with
// _4sa_review=1 added, keeping the page's query and hash. On the live site the same address stays on the dashboard.
// The mock answers /me through sessions.mjs's meExtra, so this file adds no mock of its own.
const PAGE = '/guide?x=1#top';
const NEXT = '?next=' + encodeURIComponent(PAGE);

export async function run({ open, ok, BASE }) {
  // A stand-in for the page itself, so the redirect has somewhere to land.
  const landing = page => page.route(u => u.pathname === '/guide', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>guide</title><p>guide</p>' }));

  {
    const s = { signedIn: true, meExtra: { reviewSite: true } };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + NEXT, routes: landing });
    await page.waitForURL(u => u.pathname === '/guide', { timeout: 5000 }).catch(() => {});
    const u = new URL(page.url());
    ok('review next: signed in on the review site with next goes back to the page',
      u.pathname === '/guide' && u.searchParams.get('x') === '1' && u.searchParams.get('_4sa_review') === '1' && u.hash === '#top', page.url());
    await ctx.close();
  }
  {
    const s = { signedIn: true, meExtra: { reviewSite: true } };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '?next=' + encodeURIComponent('//evil.sample.test/x'), routes: landing });
    await page.waitForSelector('.tiles .v');
    ok('review next: a next that is not a site path stays on the dashboard even on the review site', new URL(page.url()).pathname === '/admin', page.url());
    await ctx.close();
  }
  // Dot segments: '/.//evil.sample.test' resolves to '//evil.sample.test', which a browser reads as another host. The page
  // must stay on the dashboard, or land on a path on this host; it must never leave it. A stand-in answers for the other
  // host, so a page that did leave would be caught there instead of on a network error.
  for (const trick of ['/.//evil.sample.test', '/a/..//evil.sample.test', '/%2e//evil.sample.test']) {
    const s = { signedIn: true, meExtra: { reviewSite: true } };
    const away = page => page.route(u => u.hostname === 'evil.sample.test', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>away</title><p>away</p>' }));
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '?next=' + encodeURIComponent(trick), routes: async p => { await landing(p); await away(p); } });
    await Promise.race([page.waitForSelector('.tiles .v'), page.waitForURL(u => u.hostname !== new URL(BASE).hostname)]).catch(() => {});
    await page.waitForTimeout(300);
    const u = new URL(page.url());
    ok(`review next: a dot-segment next (${trick}) never leaves the site`, u.host === new URL(BASE).host && u.pathname === '/admin', page.url());
    await ctx.close();
  }
  {
    // Signed out, the card sends the resolved path, never the raw value, and nothing for a next that resolves to //host.
    for (const [given, sent] of [['/a/../guide?x=1', '/guide?x=1'], ['/.//evil.sample.test', '']]) {
      const s = { signedIn: false };
      const { ctx, page } = await open(1440, 900, s, { url: BASE + '?next=' + encodeURIComponent(given) });
      await page.waitForSelector('#signin');
      await page.getByLabel('Email address').fill('owner@sample.test');
      await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
      await page.waitForFunction(() => /link is on its way/.test(document.querySelector('#si-msg').textContent));
      ok(`review next: the sign-in card sends ${JSON.stringify(sent)} for ${given}`, s.logins.length === 1 && (s.logins[0].next || '') === sent, JSON.stringify(s.logins));
      await ctx.close();
    }
  }
  {
    const s = { signedIn: true };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + NEXT, routes: landing });
    await page.waitForSelector('.tiles .v');
    await page.waitForTimeout(300);
    ok('review next: signed in on the live site with next stays on the dashboard', new URL(page.url()).pathname === '/admin' && new URL(page.url()).searchParams.get('next') === PAGE, page.url());
    await ctx.close();
  }
  {
    // Signed out, the card sends next along with the email, so the link comes back to the page.
    const s = { signedIn: false };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + NEXT });
    await page.waitForSelector('#signin');
    await page.getByLabel('Email address').fill('owner@sample.test');
    await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
    await page.waitForFunction(() => /link is on its way/.test(document.querySelector('#si-msg').textContent));
    ok('review next: the sign-in card sends { email, next }', s.logins.length === 1 && s.logins[0].email === 'owner@sample.test' && s.logins[0].next === PAGE, JSON.stringify(s.logins));
    await ctx.close();
  }
  {
    // A refused handoff lands on /admin/?signin=expired&next=<page>. The card shows the expired line and keeps next.
    const s = { signedIn: false };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '?signin=expired&next=' + encodeURIComponent(PAGE) });
    await page.waitForSelector('#signin');
    const u = new URL(page.url());
    ok('review next: the expired line and next together keep next in the address and drop only signin',
      (await page.locator('#si-msg').innerText()) === 'That link has expired or was already used. Send a new one.' && !u.searchParams.has('signin') && u.searchParams.get('next') === PAGE, page.url());
    await page.getByLabel('Email address').fill('owner@sample.test');
    await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
    await page.waitForFunction(() => /link is on its way/.test(document.querySelector('#si-msg').textContent));
    ok('review next: after the expired line, the login still carries next', s.logins.length === 1 && s.logins[0].next === PAGE, JSON.stringify(s.logins));
    await ctx.close();
  }
}
