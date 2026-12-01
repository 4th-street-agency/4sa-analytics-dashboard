// The sign-in card's ?next=. On the review site the gate sends a person whose review pass ran out to /admin/?next=<page>.
// If they are still signed in (/me answers signedIn with reviewSite: true), the dashboard sends them back to the page with
// _4sa_review=1 and _rk=1 added, keeping the page's query and hash. On the live site the same address stays on the dashboard.
// _rk=1 is the loop guard: the gate carries the page's own query to /admin/, so a page that sent them straight back arrives
// as /admin/?next=<page>&_rk=1. Then the card stays and says "This review site needs a rebuild before this page can open."
// instead of sending them round again.
// The mock answers /me through sessions.mjs's meExtra, so this file adds no mock of its own.
const PAGE = '/guide?x=1#top';
const NEXT = '?next=' + encodeURIComponent(PAGE);

export async function run({ open, ok, BASE, AXE }) {
  // A stand-in for the page itself, so the redirect has somewhere to land.
  const landing = page => page.route(u => u.pathname === '/guide', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>guide</title><p>guide</p>' }));

  {
    const s = { signedIn: true, meExtra: { reviewSite: true } };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + NEXT, routes: landing });
    await page.waitForURL(u => u.pathname === '/guide', { timeout: 5000 }).catch(() => {});
    const u = new URL(page.url());
    ok('review next: signed in on the review site with next goes back to the page',
      u.pathname === '/guide' && u.searchParams.get('x') === '1' && u.searchParams.get('_4sa_review') === '1' && u.searchParams.get('_rk') === '1' && u.hash === '#top', page.url());
    await ctx.close();
  }
  {
    // A plain /x: the redirect gives /x?_rk=1, which is the one allowed trip.
    const s = { signedIn: true, meExtra: { reviewSite: true } };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '?next=%2Fx', routes: page => page.route(u => u.pathname === '/x', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>x</title><p>x</p>' })) });
    await page.waitForURL(u => u.pathname === '/x', { timeout: 5000 }).catch(() => {});
    const u = new URL(page.url());
    ok('review next: a signed in visitor at /admin/?next=/x goes to /x?_rk=1', u.pathname === '/x' && u.searchParams.get('_rk') === '1', page.url());
    await ctx.close();
  }
  {
    // Exactly what Vercel sends: the gate's /admin/?next=/:path is compiled to /admin/?next=%2F$1, so only the first slash
    // is encoded. The card decodes it and lands on the page.
    const s = { signedIn: true, meExtra: { reviewSite: true } };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '?next=%2Fblog/post', routes: page => page.route(u => u.pathname === '/blog/post', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>post</title><p>post</p>' })) });
    await page.waitForURL(u => u.pathname === '/blog/post', { timeout: 5000 }).catch(() => {});
    const u = new URL(page.url());
    ok('review next: Vercel\'s form /admin/?next=%2Fblog/post goes to /blog/post', u.pathname === '/blog/post' && u.searchParams.get('_4sa_review') === '1' && u.searchParams.get('_rk') === '1', page.url());
    await ctx.close();
  }
  const seed = (next, ago) => `try { sessionStorage.setItem('a_review_bounce', JSON.stringify({ next: ${JSON.stringify(next)}, at: Date.now() - ${ago} })); } catch (e) {}`;
  const xRoute = hits => page => page.route(u => u.pathname === '/x', r => { hits.push(r.request().url()); return r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><p>x</p>' }); });
  {
    // Sent straight back with _rk=1 and a matching record: no second redirect, the card says what is wrong.
    const hits = [];
    const s = { signedIn: true, meExtra: { reviewSite: true } };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '?next=%2Fx&_rk=1', init: seed('/x', 2000), routes: xRoute(hits) });
    await page.waitForSelector('#rk-loop');
    await page.waitForTimeout(400);
    const t = await page.locator('#rk-msg').innerText();
    const u = new URL(page.url());
    ok('review next: at /admin/?next=/x&_rk=1 with a recent record they stay on the card and see the rebuild sentence, and the page is not asked for again',
      u.pathname === '/admin' && t === 'This review site needs a rebuild before this page can open.' && hits.length === 0, JSON.stringify({ url: page.url(), t, hits }));
    ok('review next: the loop card has no dashboard menu showing', !(await page.locator('#side').isVisible()) && !(await page.locator('#period').isVisible()), '');
    await page.addScriptTag({ content: AXE });
    const v = await page.evaluate(async () => (await axe.run(document)).violations.map(x => x.id));
    ok('review next: axe on the loop card: 0 violations', v.length === 0, v.join(','));
    await ctx.close();
  }
  {
    // The query lost on the way: a second arrival within 20 seconds with no _rk still stops on the card.
    const hits = [];
    const s = { signedIn: true, meExtra: { reviewSite: true } };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '?next=%2Fx', routes: xRoute(hits) });
    await page.waitForURL(u => u.pathname === '/x', { timeout: 5000 }).catch(() => {});
    const rec = await page.evaluate(() => { try { return JSON.parse(sessionStorage.getItem('a_review_bounce')); } catch (e) { return null; } });
    await page.goto(BASE + '?next=%2Fx');
    await page.waitForSelector('#rk-loop', { timeout: 5000 }).catch(() => {});
    const t = await page.locator('#rk-msg').innerText().catch(() => '');
    ok('review next: the first trip records { next, at } and a second arrival within 20 seconds, with no _rk, shows the message',
      rec && rec.next === '/x' && typeof rec.at === 'number' && t === 'This review site needs a rebuild before this page can open.' && new URL(page.url()).pathname === '/admin', JSON.stringify({ rec, t, url: page.url() }));
    await ctx.close();
  }
  {
    // After 20 seconds the record is stale: the visitor is sent again.
    const s = { signedIn: true, meExtra: { reviewSite: true } };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '?next=%2Fx', init: seed('/x', 25000), routes: xRoute([]) });
    await page.waitForURL(u => u.pathname === '/x', { timeout: 5000 }).catch(() => {});
    ok('review next: an arrival 25 seconds after the last trip redirects again', new URL(page.url()).pathname === '/x' && new URL(page.url()).searchParams.get('_rk') === '1', page.url());
    await ctx.close();
  }
  {
    // _rk=1 still in the address after a key change, with no matching record: not a trap.
    const s = { signedIn: true, meExtra: { reviewSite: true } };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '?next=%2Fx&_rk=1', init: seed('/other', 1000), routes: xRoute([]) });
    await page.waitForURL(u => u.pathname === '/x', { timeout: 5000 }).catch(() => {});
    ok('review next: _rk=1 alone, with no matching record, does not trap the visitor on the message card', new URL(page.url()).pathname === '/x' && !(await page.locator('#rk-loop').count()), page.url());
    await ctx.close();
  }
  {
    // _rk=1 means nothing on the live site, or with no next.
    const s = { signedIn: true };
    const { ctx, page } = await open(1440, 900, s, { url: BASE + '?next=%2Fx&_rk=1' });
    await page.waitForSelector('.tiles .v');
    ok('review next: _rk=1 on the live site changes nothing', !(await page.locator('#rk-loop').count()), page.url());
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
