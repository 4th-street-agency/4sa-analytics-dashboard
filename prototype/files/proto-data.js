/* SAMPLE data for the prototype. Not a live client number anywhere.
   Proto.data(p) returns every group's figures for a period of p days (7, 28, 90 or any custom length 2 to 365).

   How the numbers hold together (one story at every period):
   - Every count comes from a fixed daily history of 756 days (27 blocks of 28 days) that ends on Oct 20.
     A period is a window over that history, and its "previous period" is the window just before it.
     So a day keeps its figures whatever period you pick, and every change is current minus previous.
   - Google data (clicks, impressions) runs 2 to 3 days behind: its history ends on Oct 18 and Search's lagNote is derived from that date.
   - Leads are a fixed list of individual SAMPLE lead events (type, day, hour, page, source, device, keyword).
     Every lead figure on every page is counted from that list, so the lead log, the breakdowns and the
     daily chart always agree.
   - Visitors are the sum of their sources. Channels, mediums and referrers are sums of sources.
     Wherever a total is split (pages, campaigns, keywords, countries, devices, AI pages), the split uses
     one method, largest remainder (alloc below), so the parts always add up to the total.
   - Deltas are [dir, text] pairs computed from current and previous counts. Under 20 events in either
     period the pair gets a third element: [dir, text, 'small'] (spec section 2, small sample rule).
   - check(d) runs console.assert on every part-to-whole relation each time Proto.data(p) is built. */
(function (G) {
  const P = G.Proto = G.Proto || {};
  const SMALL = P.SMALL = 20;
  const BLOCK = 28, BLOCKS = 27, SPAN = BLOCK * BLOCKS; // 756 days: enough for 365 days plus the 365 before
  const END = new Date(2026, 9, 20);                   // the last full day, Oct 20, 2026 (a Tuesday)
  const GOOGLE_LAG = 2;                                // Google data runs 2 to 3 days behind: the Google series (clicks, impressions) ends 2 days before END, on Oct 18

  function rng(seed) { let s = seed % 233280; return () => { s = (s * 9301 + 49297) % 233280; return s / 233280; }; }
  const sum = a => a.reduce((x, y) => x + y, 0);
  const fmt = x => x.toLocaleString('en-US');

  // Largest remainder: split a whole number total over weights so the parts always add up to the total.
  function alloc(total, weights) {
    const w = weights.map(x => Math.max(0, +x || 0)), ws = sum(w);
    if (!ws || total <= 0) return w.map(() => 0);
    const raw = w.map(x => x / ws * total), out = raw.map(Math.floor);
    let rest = total - sum(out);
    raw.map((x, i) => [x - out[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).forEach(([, i]) => { if (rest > 0 && w[i] > 0) { out[i]++; rest--; } });
    return out;
  }
  // Same split, but each part first gets its floor (for example, a keyword never has fewer visitors than leads).
  function allocFloor(total, weights, floors) {
    const base = floors.map(x => Math.max(0, x)), extra = alloc(Math.max(0, total - sum(base)), weights);
    return base.map((b, i) => b + extra[i]);
  }
  // Expand [[value, weight], ...] split over a count into a shuffled list of values.
  function bag(count, rows, r) {
    const parts = alloc(count, rows.map(x => x[1])), out = [];
    rows.forEach((row, i) => { for (let k = 0; k < parts[i]; k++) out.push(row[0]); });
    for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
    return out;
  }

  const dateOf = day => new Date(END.getFullYear(), END.getMonth(), END.getDate() - day);
  const WEEKDAY = [0.55, 1, 1, 1, 1, 0.95, 0.7]; // Sunday to Saturday
  const dayWeights = (k, r) => Array.from({ length: BLOCK }, (_, j) => WEEKDAY[dateOf(k * BLOCK + j).getDay()] * (0.7 + 0.6 * r()));
  // Block size far back in time: a gentle decline with a yearly swing, relative to the block before the current one.
  const curve = (k, seed) => k < 2 ? 1 : Math.max(0.35, (1 - 0.016 * (k - 1)) * (1 + 0.07 * (Math.sin((k - 1) / 13 * 2 * Math.PI + seed % 5) - Math.sin(seed % 5))));

  // Daily history, index 0 = Oct 20. b0 is the last 28 days, b1 the 28 days before.
  function history(b0, b1, seed) {
    const r = rng(seed * 7 + 11), out = new Array(SPAN).fill(0);
    for (let k = 0; k < BLOCKS; k++) {
      const tot = k === 0 ? b0 : k === 1 ? b1 : Math.round(b1 * curve(k, seed));
      alloc(tot, dayWeights(k, r)).forEach((v, j) => { out[k * BLOCK + j] = v; });
    }
    return out;
  }
  const win = (h, p, from = 0) => { let s = 0; for (let i = from; i < from + p; i++) s += h[i] || 0; return s; };
  // Chart buckets, oldest first. Up to 60 days by day; longer by week, counted back from the end
  // (so the oldest week can be short). Every bucket sums back to the window total.
  const bucketOf = (day, p) => p > 60 ? Math.ceil(p / 7) - 1 - Math.floor(day / 7) : p - 1 - day;
  function bucket(h, p) {
    const out = new Array(p > 60 ? Math.ceil(p / 7) : p).fill(0);
    for (let i = 0; i < p; i++) out[bucketOf(i, p)] += h[i] || 0;
    return out;
  }
  const addH = hs => hs[0].map((_, i) => sum(hs.map(h => h[i])));

  // Change against the previous period of equal length, from the two counts. mode: 'n' count, 'pct' percent, 'both'.
  function cmp(cur, prev, mode = 'n') {
    const diff = cur - prev; let pair;
    if (!diff) pair = ['flat', 'Flat'];
    else {
      const word = diff > 0 ? 'Up ' : 'Down ', pc = prev ? Math.abs(diff) / prev * 100 : null;
      const pcs = pc === null ? '' : Math.max(0.1, pc < 10 ? Math.round(pc * 10) / 10 : Math.round(pc)) + '%';
      const text = mode === 'pct' && pcs ? word + pcs : mode === 'both' && pcs ? `${word}${fmt(Math.abs(diff))}, ${pcs}` : word + fmt(Math.abs(diff));
      pair = [diff > 0 ? 'up' : 'down', text];
    }
    if (cur < SMALL || prev < SMALL) pair.push('small');
    return pair;
  }
  const pts = (cur, prev, unit = ' pts', lowerIsBetter) => {
    const diff = Math.round((cur - prev) * 10) / 10; if (!diff) return ['flat', 'Flat'];
    const good = lowerIsBetter ? diff < 0 : diff > 0;
    return [good ? 'up' : 'down', (diff > 0 ? 'Up ' : 'Down ') + Math.abs(diff) + unit];
  };

  // ---------- Fixed SAMPLE inputs (28-day shapes; everything else is derived) ----------
  // Visitor sources: name, channel, medium, referring site, visitors in the last 28 days, the 28 days before.
  const SOURCES = [
    ['Google organic', 'Organic Search', 'organic', null, 612, 590],
    ['Google Ads', 'Paid Search', 'cpc', null, 341, 330],
    ['Direct', 'Direct', '(none)', null, 200, 196],
    ['ChatGPT', 'AI answers', 'referral', 'chatgpt.com', 29, 14],
    ['Facebook', 'Organic Social', 'social', 'facebook.com', 58, 61],
    ['Perplexity', 'AI answers', 'referral', 'perplexity.ai', 8, 3],
    ['Bing', 'Organic Search', 'organic', null, 36, 35],
    ['Gemini', 'AI answers', 'referral', 'gemini.google.com', 4, 2],
    ['ohioeventplanners.org', 'Referral', 'referral', 'ohioeventplanners.org', 14, 9]
  ];
  const CHANNELS = [['Organic Search', 61], ['Paid Search', 54], ['Direct', 49], ['AI answers', 72], ['Organic Social', 38], ['Referral', 66]]; // name, engaged rate %
  const MEDIUMS = ['organic', 'cpc', '(none)', 'referral', 'social'];
  const REFERRERS = ['chatgpt.com', 'facebook.com', 'perplexity.ai', 'ohioeventplanners.org', 'gemini.google.com'];
  const AI_SOURCES = [['ChatGPT', 74], ['Perplexity', 69], ['Gemini', 61], ['Claude', 0], ['Copilot', 0]]; // platform, engaged rate %
  // Google Ads campaigns and the keywords (utm_term) inside each, as visitor weights.
  const CAMPAIGNS = [['fall-rentals', 212, [['led wall rental', 128], ['video wall rental near me', 84]]], ['brand', 96, [['ohio video walls', 96]]], ['events-columbus', 33, [['led screen hire', 33]]]];
  // Pages: page, views, visitors, average time, entries, exits (28-day weights).
  const PAGES = [['/', 2210, 980, '0m 52s', 760, 540], ['/displays', 1240, 540, '2m 10s', 310, 390], ['/contact', 388, 201, '1m 31s', 48, 150], ['/rentals', 301, 160, '1m 44s', 80, 96], ['/about', 190, 120, '0m 58s', 22, 70], ['/faqs', 160, 98, '1m 12s', 41, 66]];
  // AI crawlers: bot, company, purpose, visits in the last 28 days, the 28 days before, last seen, allowed.
  const BOTS = [['GPTBot', 'OpenAI', 'Training', 402, 380, 'Oct 20', true], ['OAI-SearchBot', 'OpenAI', 'Search index', 288, 250, 'Oct 20', true], ['ChatGPT-User', 'OpenAI', 'Live answer', 211, 150, 'Oct 20', true], ['ClaudeBot', 'Anthropic', 'Training', 164, 150, 'Oct 19', true], ['PerplexityBot', 'Perplexity', 'Search index', 89, 85, 'Oct 20', true], ['Claude-User', 'Anthropic', 'Live answer', 50, 40, 'Oct 18', true], ['Perplexity-User', 'Perplexity', 'Live answer', 57, 42, 'Oct 20', true], ['CCBot', 'Common Crawl', 'Training', 0, 0, 'Sep 30', false]];
  const PURPOSES = ['Training', 'Search index', 'Live answer'];
  // AI pages: page, live read weight, index crawl weight, visits sent weight.
  const AI_PAGES = [['/displays', 142, 260, 12], ['/faqs', 88, 140, 2], ['/rentals', 51, 118, 9], ['/about', 37, 90, 3], ['/', 0, 150, 15]];
  // Google search: query, click weight, impression weight, position, change in clicks %. The last row is every other query.
  const QUERIES = [['led video wall rental', 96, 1840, 6.1, 14], ['video wall ohio', 71, 960, 3.2, -8], ['ohio video walls', 64, 120, 1.0, 2], ['led screen rental columbus', 38, 1420, 9.8, 31], ['outdoor led screen', 22, 3100, 18.4, -22], ['video wall rental near me', 19, 870, 11.2, 5], ['jumbotron rental ohio', 12, 410, 7.7, 40]];
  const QUERY_OTHER = [164, 12680];
  const SEARCH_PAGES = [['/displays', 211, 9400, 12.1, -22], ['/', 142, 3100, 4.4, 9], ['/rentals', 88, 5200, 15.6, 18], ['/faqs', 31, 2600, 21.0, 3], ['/about', 14, 1100, 8.3, 0]];

  // Leads. Block 0 (last 28 days) and block 1 (the 28 days before) are fixed; older blocks follow the curve.
  const LEAD_TYPES = ['Form', 'Call', 'Email'];
  const LEAD_BLOCKS = [[27, 11, 4], [24, 5, 5]];
  const LEAD_PAGE = { Form: [['/contact', 19], ['/displays', 8]], Call: [['/contact', 5], ['/displays', 3], ['/', 2], ['/rentals', 1]], Email: [['/contact', 2], ['/about', 1], ['/faqs', 1]] };
  const LEAD_DEVICE = { Form: [['Phone', 13], ['Desktop', 12], ['Tablet', 2]], Call: [['Phone', 9], ['Desktop', 2]], Email: [['Phone', 2], ['Desktop', 2]] };
  const H = (from, ws) => Array.from({ length: 24 }, (_, h) => [h, h >= from && h < from + ws.length ? ws[h - from] : 0]);
  const LEAD_HOUR = { Form: H(6, [1, 2, 3, 4, 4, 3, 3, 3, 3, 3, 3, 3, 3, 3, 4, 3, 2, 1]), Call: H(7, [1, 2, 3, 2, 2, 1, 2, 3, 2, 1, 1]), Email: H(8, [1, 2, 2, 2, 1, 2, 2, 2, 1, 1, 1, 1, 1]) };
  const LEAD_SOURCE = [['Google organic', 18], ['Google Ads', 12], ['Direct', 8], ['ohioeventplanners.org', 1], ['ChatGPT', 2], ['Perplexity', 1]];
  const LEAD_KEYWORD = [['led wall rental', 4], ['video wall rental near me', 3], ['ohio video walls', 4], ['led screen hire', 1]];
  const LEAD_LANDING = [['/displays', 16], ['/', 5], ['/rentals', 7], ['/faqs', 2], ['/about', 1], ['/contact', 11]];
  const LEAD_ADDRESS = [['info@ohiovideowalls.com', 3], ['grant@ohiovideowalls.com', 1]];
  const FORMS = [['Contact form', '/contact', 64 / 19, 60], ['Quote request', '/displays', 29 / 8, 0]]; // name, page, starts per submit, starts per failed submit (0 = none)

  const srcOf = name => SOURCES.find(s => s[0] === name);
  const campOf = kw => CAMPAIGNS.find(c => c[2].some(k => k[0] === kw))[0];
  function whenText(dt) {
    const h = dt.getHours(), m = dt.getMinutes();
    const day = dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + (dt.getFullYear() !== END.getFullYear() ? ', ' + dt.getFullYear() : '');
    return `${day}, ${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  }

  let BASE = null; // histories are built once; Proto.data(p) only windows them
  function base() {
    if (BASE) return BASE;
    const src = SOURCES.map((s, i) => history(s[4], s[5], 101 + i * 13));
    const extraSessions = history(386, 367, 7);
    const clicks = history(486, 438, 19), impressions = history(21400, 18136, 23);
    const bots = BOTS.map((b, i) => history(b[3], b[4], 211 + i * 17));

    const leads = [];
    for (let k = 0; k < BLOCKS; k++) {
      const r = rng(5000 + k * 97);
      const counts = LEAD_BLOCKS[k] || alloc(Math.round(34 * curve(k, 3)), LEAD_BLOCKS[0]);
      const total = sum(counts);
      const days = bag(total, dayWeights(k, r).map((w, j) => [k * BLOCK + j, w]), r).sort((a, b) => a - b);
      const types = bag(total, LEAD_TYPES.map((t, i) => [t, counts[i]]), r);
      const per = {};
      LEAD_TYPES.forEach((t, i) => { per[t] = { page: bag(counts[i], LEAD_PAGE[t], r), device: bag(counts[i], LEAD_DEVICE[t], r), hour: bag(counts[i], LEAD_HOUR[t], r) }; });
      const sources = bag(total, LEAD_SOURCE, r), landings = bag(total, LEAD_LANDING, r);
      const keywords = bag(sources.filter(s => s === 'Google Ads').length, LEAD_KEYWORD, r);
      const addresses = bag(counts[2], LEAD_ADDRESS, r);
      const seen = { Form: 0, Call: 0, Email: 0 }; let ads = 0, mails = 0;
      types.forEach((type, i) => {
        const j = seen[type]++, s = srcOf(sources[i]);
        const hour = per[type].hour[j], min = Math.floor(r() * 60), dt = dateOf(days[i]); dt.setHours(hour, min);
        const keyword = s[0] === 'Google Ads' ? keywords[ads++] : '';
        leads.push({ day: days[i], hour, min, t: dt.getTime(), when: whenText(dt), type, page: per[type].page[j], source: s[0], channel: s[1], medium: s[2],
          campaign: keyword ? campOf(keyword) : '', keyword, device: per[type].device[j], landing: landings[i], address: type === 'Email' ? addresses[mails++] : '' });
      });
    }
    leads.sort((a, b) => b.t - a.t);
    // A lead from a source needs a visitor from that source on its day. Move visitors inside the
    // same 28-day block when needed, so block totals (and the 28-day figures) stay as set.
    SOURCES.forEach((s, si) => {
      const h = src[si], need = {};
      leads.forEach(l => { if (l.source === s[0]) need[l.day] = (need[l.day] || 0) + 1; });
      Object.entries(need).forEach(([day, n]) => {
        day = +day;
        while (h[day] < n) {
          const k = Math.floor(day / BLOCK); let from = -1;
          for (let i = k * BLOCK; i < (k + 1) * BLOCK; i++) if (i !== day && h[i] > (need[i] || 0) && (from < 0 || h[i] > h[from])) from = i;
          if (from < 0) break; h[from]--; h[day]++;
        }
      });
    });
    BASE = { src, extraSessions, clicks, impressions, bots, leads };
    return BASE;
  }
  P.leadHistory = () => base().leads;

  // Sample recordings. Lead recordings come from the lead log rows (when, source, device are the log's own);
  // length and pages are derived from the row so they stay the same whenever the row is shown.
  const NON_LEAD_RECORDINGS = [[0, 11, 2, 'Phone', 'Google organic', 1, 38], [1, 9, 20, 'Desktop', 'Direct', 2, 66], [1, 19, 33, 'Phone', 'Google organic', 7, 400]]; // day, hour, minute, device, source, pages, seconds
  const clock = s => `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  function recordings(log, p) {
    const out = log.slice(0, 3).map(l => { const pages = 2 + l.min % 5; return { t: l.t, when: l.when, length: clock(pages * 41 + l.min * 3), pages, device: l.device, source: l.source, lead: true }; });
    NON_LEAD_RECORDINGS.forEach(([day, hour, min, device, source, pages, secs]) => {
      const dt = dateOf(day); dt.setHours(hour, min);
      if (day >= p) return;
      out.push({ t: dt.getTime(), when: whenText(dt), length: clock(secs), pages, device, source, lead: false });
    });
    return out.sort((a, b) => b.t - a.t);
  }

  const countBy = (list, key, names) => names.map(n => list.filter(x => x[key] === n).length);

  P.data = function (p) {
    p = Math.max(1, Math.round(+p || 28));
    const B = base();
    const m = p / BLOCK;
    const n = x => Math.max(0, Math.round(x * m)); // only for figures with no part-to-whole relation
    const buckets = p > 60 ? Math.ceil(p / 7) : p, unit = p > 60 ? 'week' : 'day', label = p + ' days';

    // ---- Leads, counted from the fixed history ----
    const cur = B.leads.filter(l => l.day < p), prv = B.leads.filter(l => l.day >= p && l.day < 2 * p);
    const typeCount = list => LEAD_TYPES.map(t => list.filter(l => l.type === t).length);
    const [forms, calls, emails] = typeCount(cur), [pForms, pCalls, pEmails] = typeCount(prv);
    const leadsTotal = forms + calls + emails, prevTotal = pForms + pCalls + pEmails;
    const leadSeries = list => { const out = new Array(buckets).fill(0); list.forEach(l => { out[bucketOf(l.day, p)]++; }); return out; };
    const formsByDay = leadSeries(cur.filter(l => l.type === 'Form')), callsByDay = leadSeries(cur.filter(l => l.type === 'Call')), emailsByDay = leadSeries(cur.filter(l => l.type === 'Email'));
    const leadsBySource = name => cur.filter(l => l.source === name).length;
    const prevLeadsBySource = name => prv.filter(l => l.source === name).length;
    const callList = cur.filter(l => l.type === 'Call'), mailList = cur.filter(l => l.type === 'Email'), formLeads = cur.filter(l => l.type === 'Form');
    const callsPhone = callList.filter(l => l.device === 'Phone').length;

    // ---- Visitors, the sum of their sources ----
    const srcCur = SOURCES.map((s, i) => win(B.src[i], p)), srcPrev = SOURCES.map((s, i) => win(B.src[i], p, p));
    const visitors = sum(srcCur), prevVisitors = sum(srcPrev);
    const visDaily = addH(B.src), sesDaily = addH([visDaily, B.extraSessions]);
    const sessions = win(sesDaily, p), prevSessions = win(sesDaily, p, p);
    const group = (key, names) => names.map(name => { const idx = SOURCES.map((s, i) => s[key] === name ? i : -1).filter(i => i >= 0); return [name, sum(idx.map(i => srcCur[i])), sum(idx.map(i => leadsBySource(SOURCES[i][0])))]; });
    const channelRows = group(1, CHANNELS.map(c => c[0]));
    const paidVisitors = srcCur[1], paidLeads = leadsBySource('Google Ads');
    const campLeads = CAMPAIGNS.map(c => cur.filter(l => l.campaign === c[0]).length);
    const campVis = allocFloor(paidVisitors, CAMPAIGNS.map(c => c[1]), campLeads);
    const paid = [];
    CAMPAIGNS.forEach((c, ci) => {
      const kl = c[2].map(k => cur.filter(l => l.keyword === k[0]).length);
      allocFloor(campVis[ci], c[2].map(k => k[1]), kl).forEach((v, ki) => paid.push([c[2][ki][0], c[0], v, kl[ki]]));
    });
    const PAID_ORDER = ['led wall rental', 'video wall rental near me', 'ohio video walls', 'led screen hire'];
    paid.sort((a, b) => PAID_ORDER.indexOf(a[0]) - PAID_ORDER.indexOf(b[0]));

    // Pages: views split the site's views, entries and exits each split sessions, leads are counted.
    const views = Math.round(sessions * 4120 / 1688);
    const pViews = alloc(views, PAGES.map(r => r[1])), pEntries = alloc(sessions, PAGES.map(r => r[4])), pExits = alloc(sessions, PAGES.map(r => r[5]));
    const pLeads = countBy(cur, 'page', PAGES.map(r => r[0]));
    const pages = PAGES.map((r, i) => {
      const vis = Math.min(pViews[i], Math.max(pLeads[i], Math.round(r[2] * visitors / 1302)));
      return [r[0], pViews[i], vis, r[3], pViews[i] ? Math.min(100, Math.round(pExits[i] / pViews[i] * 100)) : 0, pLeads[i], pEntries[i], pExits[i]];
    });
    const pageRow = pg => pages.find(r => r[0] === pg);
    const devCur = alloc(visitors, [64, 33, 3]), devPrev = alloc(prevVisitors, [61, 35, 4]);
    const devShare = alloc(100, devCur), devShareP = alloc(100, devPrev);
    const countriesAll = alloc(visitors, [1241, 22, 14, 9, 16]);

    // Funnels, from the same pages and leads.
    const disp = pageRow('/displays')[2], opened = Math.min(pageRow('/contact')[2], Math.round(disp * 0.18)), sent = Math.min(opened, forms);
    const rent = pageRow('/rentals')[2], rOpened = Math.min(pageRow('/contact')[2], Math.round(rent * 0.194)), rSent = Math.min(rOpened, Math.round(forms / 3));

    // ---- Google search ----
    const googleEnd = dateOf(GOOGLE_LAG).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const clicks = win(B.clicks, p), pClicks = win(B.clicks, p, p), impressions = win(B.impressions, p), pImpr = win(B.impressions, p, p);
    const qClicks = alloc(clicks, QUERIES.map(q => q[1]).concat(QUERY_OTHER[0])), qImpr = alloc(impressions, QUERIES.map(q => q[2]).concat(QUERY_OTHER[1]));
    const spClicks = alloc(clicks, SEARCH_PAGES.map(r => r[1])), spImpr = alloc(impressions, SEARCH_PAGES.map(r => r[2]));
    const ctr = impressions ? Math.round(clicks / impressions * 1000) / 10 : 0, pCtr = pImpr ? Math.round(pClicks / pImpr * 1000) / 10 : 0;

    // ---- AI ----
    const aiIdx = SOURCES.map((s, i) => s[1] === 'AI answers' ? i : -1).filter(i => i >= 0);
    const aiVisits = sum(aiIdx.map(i => srcCur[i])), pAiVisits = sum(aiIdx.map(i => srcPrev[i]));
    const aiLeadNames = aiIdx.map(i => SOURCES[i][0]);
    const aiLeads = sum(aiLeadNames.map(leadsBySource)), pAiLeads = sum(aiLeadNames.map(prevLeadsBySource));
    const botCur = BOTS.map((b, i) => win(B.bots[i], p)), botPrev = BOTS.map((b, i) => win(B.bots[i], p, p));
    const purpose = (name, arr) => sum(BOTS.map((b, i) => b[2] === name ? arr[i] : 0));
    const reads = purpose('Live answer', botCur), pReads = purpose('Live answer', botPrev), indexCrawls = purpose('Search index', botCur);
    const crawls = sum(botCur), pCrawls = sum(botPrev);
    const crawlByDay = {}; PURPOSES.forEach(name => { crawlByDay[name] = bucket(addH(B.bots.filter((h, i) => BOTS[i][2] === name)), p); });
    const aiRead = alloc(reads, AI_PAGES.map(r => r[1])), aiIndex = alloc(indexCrawls, AI_PAGES.map(r => r[2])), aiSent = alloc(aiVisits, AI_PAGES.map(r => r[3]));
    const aiPages = AI_PAGES.map((r, i) => [r[0], aiRead[i], aiIndex[i], aiSent[i]]);
    const platforms = AI_SOURCES.map(([name, eng]) => { const i = SOURCES.findIndex(s => s[0] === name); return [name, i >= 0 ? srcCur[i] : 0, i >= 0 && srcCur[i] ? eng : 0, leadsBySource(name)]; });

    const d = {
      p, label, unit, buckets, end: '2026-10-20', freshness: 'Through yesterday. Updated 4 min ago.',
      leads: {
        total: leadsTotal, forms, calls, emails,
        prev: { total: prevTotal, forms: pForms, calls: pCalls, emails: pEmails },
        dTotal: cmp(leadsTotal, prevTotal, 'both'), dForms: cmp(forms, pForms), dCalls: cmp(calls, pCalls), dEmails: cmp(emails, pEmails),
        byDay: formsByDay.map((v, i) => v + callsByDay[i] + emailsByDay[i]), formsByDay, callsByDay, emailsByDay,
        rate: visitors ? Math.round(leadsTotal / visitors * 1000) / 10 : 0, ratePrev: prevVisitors ? Math.round(prevTotal / prevVisitors * 1000) / 10 : 0, target: 3,
        byDevice: ['Phone', 'Desktop', 'Tablet'].map(x => [x, cur.filter(l => l.device === x).length]),
        // Every lead in the period, newest first. Fields: when, t (ms), day (0 = Oct 20), hour, type, page, source,
        // channel, medium, campaign and keyword (Google Ads only, from utm_term), device, landing (first page of the visit), address (email leads).
        log: cur.map(l => ({ ...l })),
        formList: FORMS.map(([name, page, per, failEvery]) => {
          const submitted = formLeads.filter(l => l.page === page).length, started = Math.max(submitted, Math.round(submitted * per));
          return { name, page, started, submitted, failed: failEvery ? Math.min(started - submitted, Math.floor(started / failEvery)) : 0 };
        }),
        callsByHour: Array.from({ length: 24 }, (_, h) => callList.filter(l => l.hour === h).length),
        callPages: LEAD_PAGE.Call.map(([pg]) => [pg, callList.filter(l => l.page === pg).length]),
        callsFromPhones: calls ? Math.round(callsPhone / calls * 100) : 0, callsPhone,
        emailAddresses: LEAD_ADDRESS.map(([a]) => [a, mailList.filter(l => l.address === a).length]),
        emailPages: LEAD_PAGE.Email.map(([pg]) => [pg, mailList.filter(l => l.page === pg).length])
      },
      traffic: {
        visitors, prevVisitors, sessions, views, engaged: 58, avgTime: '1m 48s', newShare: 81,
        dVisitors: cmp(visitors, prevVisitors, 'pct'), dSessions: cmp(sessions, prevSessions, 'pct'), dEngaged: pts(58, 60), dAvgTime: ['up', 'Up 6s'],
        byDay: bucket(visDaily, p), sessionsByDay: bucket(sesDaily, p),
        channels: channelRows.map(([name, v, l]) => [name, v, CHANNELS.find(c => c[0] === name)[1], l]),
        sources: SOURCES.map((s, i) => [s[0], srcCur[i], leadsBySource(s[0])]),
        mediums: group(2, MEDIUMS),
        campaigns: CAMPAIGNS.map((c, i) => [c[0], campVis[i], campLeads[i]]),
        referrers: REFERRERS.map(host => { const i = SOURCES.findIndex(s => s[3] === host); return [host, srcCur[i], leadsBySource(SOURCES[i][0])]; }),
        // page, views, visitors, avg time, exit rate %, leads, entries, exits
        pages,
        // devices: [name, share %, change in share]; deviceVisitors: [name, visitors] (sums to visitors)
        devices: ['Phone', 'Desktop', 'Tablet'].map((x, i) => [x, devShare[i], pts(devShare[i], devShareP[i])]),
        deviceVisitors: ['Phone', 'Desktop', 'Tablet'].map((x, i) => [x, devCur[i]]),
        countries: [['United States', countriesAll[0]], ['Canada', countriesAll[1]], ['India', countriesAll[2]], ['United Kingdom', countriesAll[3]]],
        newVsReturning: [['New', 81], ['Returning', 19]],
        browsers: [['Safari', 48], ['Chrome', 41], ['Edge', 6], ['Other', 5]],
        funnels: [
          { name: 'Display to lead', pinned: true, target: 3, steps: [['Visited the site', visitors], ['Viewed a display page', disp, 45], ['Opened contact', opened, 30], ['Sent the form', sent, 30]] },
          { name: 'Services to contact', pinned: false, target: 5, steps: [['Viewed /rentals', rent], ['Opened contact', rOpened, 25], ['Sent the form', rSent, 35]] }
        ]
      },
      search: {
        clicks, impressions, ctr, position: 14.2,
        dClicks: cmp(clicks, pClicks, 'pct'), dImpressions: cmp(impressions, pImpr, 'pct'), dCtr: pts(ctr, pCtr), dPosition: pts(14.2, 15.5, '', true),
        // The Google history (B.clicks, B.impressions) has its day 0 on GOOGLE_LAG days before END, so every Google window ends on this date.
        end: googleEnd, lagNote: `Google data runs 2 to 3 days behind. Latest day: ${googleEnd}.`,
        byDay: bucket(B.clicks, p),
        // query, clicks, impressions, position, change in clicks %
        queries: QUERIES.map((q, i) => [q[0], qClicks[i], qImpr[i], q[3], q[4]]),
        // page, clicks, impressions, position, change %, on-site leads (leads whose visit started on that page)
        pages: SEARCH_PAGES.map((r, i) => [r[0], spClicks[i], spImpr[i], r[3], r[4], cur.filter(l => l.landing === r[0]).length]),
        // keyword, campaign, visitors, leads (keywords inside each campaign add up to the campaign)
        paid,
        adsConversions: true,
        // page, mobile, desktop, LCP s, INP ms, CLS
        speed: [['/displays', 48, 81, 5.8, 310, 0.21], ['/rentals', 61, 88, 4.1, 220, 0.08], ['/', 72, 93, 3.2, 180, 0.04], ['/about', 89, 98, 2.1, 120, 0.01], ['/contact', 94, 99, 1.8, 90, 0.0]],
        speedLastRun: 'Mon, Oct 20',
        fixes: [['Hero video is 9.1 MB', 'Compress it or load a poster image first', '2.9s'], ['Images are not sized for phones', 'Serve smaller images below 800px wide', '1.1s'], ['Layout shifts when the gallery loads', 'Reserve space for gallery images', 'CLS 0.21']],
        dataforseo: !!(P.flags && P.flags.dataforseo)
      },
      ai: {
        visits: aiVisits, reads, crawls, leads: aiLeads,
        dVisits: cmp(aiVisits, pAiVisits), dReads: cmp(reads, pReads, 'pct'), dCrawls: cmp(crawls, pCrawls, 'pct'), dLeads: cmp(aiLeads, pAiLeads),
        byDay: bucket(addH(aiIdx.map(i => B.src[i])), p),
        // platform, visits, engaged rate %, leads
        platforms,
        // bot, company, purpose, visits, last seen, allowed
        crawlers: BOTS.map((b, i) => [b[0], b[1], b[2], botCur[i], b[5], b[6]]),
        crawlByDay,
        // page, live reads, index crawls, visits sent (each column splits its total: reads, Search index crawls, visits)
        pages: aiPages,
        landings: aiPages.map(r => [r[0], r[3]]).sort((a, b) => b[1] - a[1])
      },
      improve: {
        doneThisPeriod: n(2),
        ideas: null,
        tests: [
          { name: 'Homepage headline', page: '/', status: 'Running', days: 12, a: { label: 'A: LED video walls for any event', visitors: n(612), rate: 2.1 }, b: { label: 'B: Ohio’s LED wall rental team', visitors: n(598), rate: 3.0 }, chance: 87, verdict: 'Leaning B. About 9 more days to be sure.' },
          { name: 'Contact button text', page: '/displays', status: 'Running', days: 6, a: { label: 'A: Contact us', visitors: n(270), rate: 1.8 }, b: { label: 'B: Get a quote', visitors: n(264), rate: 1.9 }, chance: 54, verdict: 'Too close to call.' },
          { name: 'Rentals hero photo', page: '/rentals', status: 'Finished', days: 21, a: { label: 'A: Stage photo', visitors: 1180, rate: 1.6 }, b: { label: 'B: Outdoor festival photo', visitors: 1164, rate: 2.4 }, chance: 97, verdict: 'B won. Shipped Oct 2.' }
        ],
        heatmaps: [
          { page: '/', views: pageRow('/')[1], top: [['Rentals (nav)', 22], ['Get a quote (hero)', 17], ['Displays (nav)', 14], ['Phone number (header)', 9]], scroll: [[25, 88], [50, 61], [75, 38], [100, 19]] },
          { page: '/displays', views: pageRow('/displays')[1], top: [['Gallery image 1', 26], ['Get a quote', 11], ['Phone number (header)', 8], ['Specs tab', 7]], scroll: [[25, 81], [50, 52], [75, 27], [100, 12]] },
          { page: '/contact', views: pageRow('/contact')[1], top: [['Name field', 41], ['Phone number', 18], ['Email link', 7]], scroll: [[25, 96], [50, 84], [75, 62], [100, 49]] }
        ],
        // Lead recordings are the newest rows of the lead log (same date, time, source and device); the
        // non-lead ones are fixed visits that did not become a lead. Newest first.
        recordings: recordings(cur, p),
        recordingCount: n(214)
      },
      settings: {
        site: { name: 'Ohio Video Walls', domain: 'ohiovideowalls.com', timezone: 'America/New_York', color: '#E5264A' },
        goals: { target: 3, leadEvents: [['Form submit', 'lead_form_submitted', true], ['Phone click', 'lead_phone_clicked', true], ['Email click', 'lead_email_clicked', true], ['Quote button click', 'cta_clicked', false]] },
        people: [['grant@ohiovideowalls.com', 'Client', 'Oct 20'], ['@ohiovideowalls.com', 'Client', 'Domain rule'], ['isaac@4thstreetagency.com', 'Team', 'Oct 21']],
        connections: [['Tracking', 'Connected', 'Last event 2 min ago', 'ANALYTICS_INGEST_KEY'], ['Google Search Console', 'Connected', 'Synced Oct 21, 6:00 AM', 'GSC_SERVICE_ACCOUNT_JSON'], ['PageSpeed Insights', 'Connected', 'Last run Oct 20', 'PAGESPEED_API_KEY'], ['Resend (email)', 'Waiting on DNS', 'Domain not verified yet', 'RESEND_API_KEY'], ['Google Tag Manager', 'Connected', 'Lead events sent to Google Ads', 'PUBLIC_GTM_ID'], ['DataForSEO', 'Off', 'Optional. Uses your own DataForSEO account, billed per lookup', 'DATAFORSEO_LOGIN'], ['Database (Neon)', 'Connected', '41 MB of 512 MB used', 'DATABASE_URL']],
        tokens: [['Claude Code (Isaac)', 'Read and write', 'Oct 14', 'Today'], ['Weekly report agent', 'Read only', 'Oct 2', 'Oct 20']],
        mcpUrl: 'https://ohiovideowalls.com/admin/api/mcp',
        digest: [['grant@ohiovideowalls.com', true, 'Monday'], ['isaac@4thstreetagency.com', true, 'Monday']],
        retention: '25 months of raw events, then daily totals only'
      }
    };
    d.improve.ideas = ideas(d);
    d.site = site(d);
    check(d);
    checkSite(d);
    return d;
  };

  // ---------- Site: the site's pages, their review status, and SAMPLE feedback ----------
  // The page list is the real route list of the OVW site (ovw-web/src/pages: index, displays/index, displays/[slug] for the
  // two display entries, services, about, faqs, contact, privacy-policy). Internal and utility routes (404, design-system,
  // page-map, robots.txt, sitemap.xml) are left out. Statuses, feedback and next steps are SAMPLE.
  // Fields: path, title, parent path, status, preview template.
  const SITE_PAGES = [
    ['/', 'Home', null, 'Approved', 'home'],
    ['/displays', 'Displays', '/', 'In progress', 'list'],
    ['/displays/8k-signature-series-p06-163', '8K Signature Series', '/displays', 'In progress', 'product'],
    ['/displays/conference-series-p125-217', 'Conference Series', '/displays', 'Draft', 'product'],
    ['/services', 'Services', '/', 'In progress', 'steps'],
    ['/about', 'About', '/', 'Approved', 'about'],
    ['/faqs', 'FAQs', '/', 'Approved', 'faq'],
    ['/contact', 'Contact', '/', 'Approved', 'form'],
    ['/privacy-policy', 'Privacy policy', '/', 'Approved', 'legal']
  ];
  const SITE_STATUSES = ['Draft', 'In progress', 'Approved'];
  // People who leave feedback: name and where they are from. One access level, so no roles. Dana signed in with an invite link.
  const SITE_PEOPLE = [['Grant', 'Ohio Video Walls'], ['Isaac', '4th Street'], ['Dana (designer)', 'Invite link']];
  // Feedback threads. at is local time; pin x and y are a percentage of the page preview; el names the part pinned.
  // Kinds: comment, question, poll (2 to 4 options, votes [voter, option]), vibe (votes [voter, 1 to 7]),
  // ship (votes [voter, 'yes' or 'no']), walkthrough (a recording; the player is a placeholder).
  const SITE_THREADS = [
    { id: 'c1', path: '/', kind: 'comment', by: 'Grant', at: '2026-10-06T09:40', pin: [20, 25, 'Hero headline'], body: 'Can the headline say Columbus? Most of our calls come from central Ohio.',
      replies: [['Isaac', '2026-10-06T13:05', 'Yes. I will draft two versions and post them here as a poll.']] },
    { id: 'c2', path: '/', kind: 'question', by: 'Dana (designer)', at: '2026-10-14T15:22', pin: [76, 33, 'Hero video'], body: 'Does the hero video need to load on phones? It pushes the first button below the fold.',
      replies: [['Isaac', '2026-10-15T08:50', 'No. A still image can stand in on phones. I will try it on a preview first.']] },
    { id: 'c3', path: '/', kind: 'ship', by: 'Isaac', at: '2026-09-29T11:10', pin: [50, 58, 'Trust bar'], body: 'The trust bar now uses the new logo files. Ship it?',
      votes: [['Grant', 'yes'], ['Dana (designer)', 'yes']], done: '2026-10-02T09:15' },
    { id: 'c4', path: '/displays', kind: 'comment', by: 'Grant', at: '2026-10-09T16:30', pin: [27, 50, 'First display card'], body: 'Put the Conference Series first. It is the one people ask about on calls.' },
    { id: 'c5', path: '/displays', kind: 'poll', by: 'Isaac', at: '2026-10-12T10:00', pin: [27, 70, 'Card button'], body: 'Which button text should the display cards use?',
      options: ['Get free Consultation', 'Get a quote', 'See the specs'], votes: [['Grant', 1], ['Dana (designer)', 0]] },
    { id: 'c6', path: '/displays', kind: 'comment', by: 'Dana (designer)', at: '2026-09-26T14:12', pin: [21, 20, 'Page heading'], body: 'The page heading is a size smaller than the one on Home.',
      replies: [['Isaac', '2026-09-30T11:20', 'Matched to the Home size. It is live now.']], done: '2026-10-01T10:05' },
    { id: 'c7', path: '/displays/8k-signature-series-p06-163', kind: 'comment', by: 'Grant', at: '2026-10-16T08:15', pin: [16, 64, 'Spec labels'], body: 'The spec labels have typos: RESOLTUION and THickness.',
      replies: [['Isaac', '2026-10-16T09:02', 'Those were kept on purpose to match the old site during the move. They are on the list now.']] },
    { id: 'c8', path: '/displays/8k-signature-series-p06-163', kind: 'vibe', by: 'Dana (designer)', at: '2026-10-17T11:30', pin: null, body: 'How premium does this page feel next to the Home page?',
      votes: [['Grant', 6], ['Isaac', 5], ['Dana (designer)', 4]] },
    { id: 'c9', path: '/displays/conference-series-p125-217', kind: 'walkthrough', by: 'Dana (designer)', at: '2026-10-18T17:05', pin: null, body: 'Walkthrough on a phone, from the menu to the consultation button.',
      recording: { length: '1m 48s', events: 14 } },
    { id: 'c10', path: '/displays/conference-series-p125-217', kind: 'question', by: 'Grant', at: '2026-10-19T10:40', pin: [15, 49, 'Price line'], body: 'Should the price line say installed or delivered?' },
    { id: 'c11', path: '/services', kind: 'comment', by: 'Dana (designer)', at: '2026-10-08T13:20', pin: [50, 50, 'Process steps'], body: 'The three steps would scan faster with the step numbers larger than the step titles.',
      replies: [['Grant', '2026-10-09T08:30', 'Agree. Bigger numbers.']] },
    { id: 'c12', path: '/services', kind: 'comment', by: 'Grant', at: '2026-10-20T09:10', pin: [36, 75, 'Installation section'], body: 'Can the installation section link straight to the contact form?' },
    { id: 'c13', path: '/about', kind: 'comment', by: 'Grant', at: '2026-09-24T12:00', pin: [28, 40, 'Story paragraph'], body: 'On my phone the story paragraph shows up twice.',
      replies: [['Isaac', '2026-09-25T10:30', 'Found it. The old site repeated it for each screen size. It shows once now.']], done: '2026-09-27T16:40' },
    { id: 'c14', path: '/faqs', kind: 'ship', by: 'Isaac', at: '2026-10-13T15:45', pin: [50, 34, 'First question'], body: 'Answers now open in place on the page. Ship it?',
      votes: [['Grant', 'yes']] },
    { id: 'c15', path: '/contact', kind: 'comment', by: 'Dana (designer)', at: '2026-10-02T10:25', pin: [13, 71, 'Send button'], body: 'The form did nothing when I pressed Send on the preview link. Is that expected?',
      replies: [['Isaac', '2026-10-02T11:00', 'Yes, the preview never sends. The live form sends. I checked it after launch.']], done: '2026-10-13T14:30' }
  ];
  // Next steps: work distilled from comments, each citing the comments it came from.
  const SITE_STEPS = [
    { id: 'n1', title: 'Name Columbus and central Ohio in the Home headline', note: 'Draft two headline options for Grant to pick.', cites: ['c1'], at: '2026-10-15T09:00' },
    { id: 'n2', title: 'Fix the spec label typos on the display pages', note: 'RESOLTUION, THickness and COnfiguration were kept from the old site.', cites: ['c7'], at: '2026-10-16T09:10' },
    { id: 'n3', title: 'Keep the first button above the fold on phones', note: 'Swap the hero video for a still image on phones and check both display pages.', cites: ['c2', 'c9'], at: '2026-10-19T09:30' },
    { id: 'n4', title: 'Show the About story once on phones', note: '', cites: ['c13'], at: '2026-09-25T10:00', done: '2026-09-27T16:40' }
  ];
  // Open, done and all counts, computed from threads (never typed in). Used by the data and by the Site pages,
  // which pass in the threads with the prototype's own changes applied.
  P.siteCounts = function (threads, pages) {
    const by = {};
    pages.forEach(pg => { by[pg.path] = { open: 0, done: 0, all: 0 }; });
    threads.forEach(t => { const b = by[t.path]; if (!b) return; b.all++; if (t.status === 'done') b.done++; else b.open++; });
    const status = {}; SITE_STATUSES.forEach(s => { status[s] = pages.filter(pg => pg.status === s).length; });
    return { byPage: by, open: threads.filter(t => t.status !== 'done').length, done: threads.filter(t => t.status === 'done').length, all: threads.length, status };
  };
  function site(d) {
    const T = d.traffic, S = d.search, A = d.ai;
    const row = (rows, path) => rows.find(r => r[0] === path);
    // Each page's numbers for the period, from the existing SAMPLE rows; null where the page is not in that data set.
    const metrics = path => {
      const tp = row(T.pages, path), sp = row(S.pages, path), sd = row(S.speed, path), ap = row(A.pages, path);
      return { visitors: tp ? tp[2] : null, leads: tp ? tp[5] : null, clicks: sp ? sp[1] : null, speed: sd ? sd[1] : null, reads: ap ? ap[1] : null };
    };
    const pages = SITE_PAGES.map(([path, title, parent, status, template]) => ({ path, title, parent, status, template, metrics: metrics(path) }));
    const threads = SITE_THREADS.map(t => ({
      id: t.id, path: t.path, kind: t.kind, by: t.by, at: t.at, body: t.body,
      pin: t.pin ? { x: t.pin[0], y: t.pin[1], el: t.pin[2] } : null,
      status: t.done ? 'done' : 'open', doneAt: t.done || null, doneBy: t.done ? 'Isaac' : null,
      replies: (t.replies || []).map(([by, at, body]) => ({ by, at, body })),
      options: t.options ? t.options.slice() : null, votes: (t.votes || []).map(v => v.slice()), recording: t.recording ? { ...t.recording } : null
    }));
    const steps = SITE_STEPS.map(s => ({ ...s, cites: s.cites.slice(), done: s.done || null }));
    const counts = P.siteCounts(threads, pages);
    return { pages, threads, steps, counts, statuses: SITE_STATUSES.slice(), people: SITE_PEOPLE.map(x => x.slice()), window: { from: dateOf(BLOCK - 1), to: END }, domain: 'ohiovideowalls.com' };
  }
  function checkSite(d) {
    const p = d.p, X = d.site, ok = (cond, what) => console.assert(cond, `Proto.data(${p}): site: ${what}`);
    const paths = X.pages.map(pg => pg.path), ids = X.threads.map(t => t.id), who = X.people.map(x => x[0]);
    const iso = s => new Date(s);
    const from = new Date(X.window.from.getFullYear(), X.window.from.getMonth(), X.window.from.getDate()), to = new Date(X.window.to.getFullYear(), X.window.to.getMonth(), X.window.to.getDate(), 23, 59);
    const inWin = s => iso(s) >= from && iso(s) <= to;
    // The tree
    ok(X.pages.filter(pg => pg.parent === null).length === 1, 'exactly one root page');
    ok(X.pages.every(pg => pg.parent === null || paths.includes(pg.parent)), 'every parent is a page');
    ok(X.pages.every(pg => pg.parent === null || pg.path.startsWith(pg.parent === '/' ? '/' : pg.parent + '/')), 'every page sits under its parent path');
    ok(new Set(paths).size === paths.length && new Set(ids).size === ids.length, 'paths and comment ids are unique');
    ok(X.pages.every(pg => X.statuses.includes(pg.status)), 'every status is Draft, In progress or Approved');
    // Threads
    ok(X.threads.every(t => paths.includes(t.path)), 'every comment is on a page of the site');
    ok(X.threads.every(t => who.includes(t.by) && t.replies.every(r => who.includes(r.by)) && t.votes.every(v => who.includes(v[0]))), 'every author, replier and voter is a known person');
    ok(X.threads.every(t => !t.pin || (t.pin.x >= 0 && t.pin.x <= 100 && t.pin.y >= 0 && t.pin.y <= 100 && !!t.pin.el)), 'pins are a percentage of the preview and name the part pinned');
    ok(X.threads.every(t => inWin(t.at) && t.replies.every(r => inWin(r.at) && iso(r.at) >= iso(t.at)) && (!t.doneAt || (inWin(t.doneAt) && iso(t.doneAt) >= iso(t.at)))), 'comment, reply and done dates sit inside the period window, in order');
    ok(X.threads.every(t => t.kind !== 'poll' || (t.options.length >= 2 && t.options.length <= 4 && t.votes.every(v => v[1] >= 0 && v[1] < t.options.length))), 'polls have 2 to 4 options and votes on them');
    ok(X.threads.every(t => t.kind !== 'vibe' || t.votes.every(v => Number.isInteger(v[1]) && v[1] >= 1 && v[1] <= 7)), 'vibe checks are 1 to 7');
    ok(X.threads.every(t => t.kind !== 'ship' || t.votes.every(v => v[1] === 'yes' || v[1] === 'no')), 'ship it votes are yes or no');
    ok(X.threads.every(t => t.votes.every((v, i) => t.votes.findIndex(w => w[0] === v[0]) === i)), 'one vote per person');
    // Counts, all from the threads
    const C = X.counts;
    ok(C.open + C.done === C.all && C.all === X.threads.length, `open + done = all (${C.open} + ${C.done} vs ${C.all})`);
    ok(Object.values(C.byPage).every(b => b.open + b.done === b.all), 'each page: open + done = all');
    ok(Object.values(C.byPage).reduce((a, b) => a + b.open, 0) === C.open, 'open by page sums to open');
    ok(SITE_STATUSES.reduce((a, s) => a + C.status[s], 0) === X.pages.length, 'pages by status sum to pages');
    // Next steps cite existing comments
    ok(X.steps.every(s => s.cites.length > 0 && s.cites.every(id => ids.includes(id))), 'each next step cites existing comments');
    ok(X.steps.every(s => inWin(s.at) && (!s.done || inWin(s.done))), 'next step dates sit inside the period window');
    // Page numbers come from the existing rows
    X.pages.forEach(pg => {
      const m = pg.metrics, tp = d.traffic.pages.find(r => r[0] === pg.path), sp = d.search.pages.find(r => r[0] === pg.path), sd = d.search.speed.find(r => r[0] === pg.path), ap = d.ai.pages.find(r => r[0] === pg.path);
      ok(m.visitors === (tp ? tp[2] : null) && m.leads === (tp ? tp[5] : null) && m.clicks === (sp ? sp[1] : null) && m.speed === (sd ? sd[1] : null) && m.reads === (ap ? ap[1] : null), `${pg.path} numbers match the traffic, search and AI rows`);
    });
  }

  // Ideas, written from this period's figures so the words match the pages they point to.
  function ideas(d) {
    const S = d.search, T = d.traffic, A = d.ai, label = d.label;
    const q = name => S.queries.find(x => x[0] === name), sp = name => S.pages.find(x => x[0] === name);
    const outdoor = q('outdoor led screen'), ohio = q('video wall ohio'), displays = sp('/displays');
    const topClicks = S.pages.slice().sort((a, b) => b[1] - a[1])[0];
    const f = T.funnels[0].steps, stepRate = f[1][1] ? Math.round(f[2][1] / f[1][1] * 100) : 0, stepTgt = f[2][2];
    // Leads a month if the /displays to /contact step reached its target, at this period's later step rates.
    const perMonth = 28 / d.p, later = f[2][1] ? f[3][1] / f[2][1] : 0;
    const gain = Math.max(0, Math.round(f[1][1] * Math.max(0, stepTgt - stepRate) / 100 * later * perMonth));
    const faqs = A.pages.find(r => r[0] === '/faqs');
    const phone = T.devices.find(x => x[0] === 'Phone')[1];
    const ctrOf = r => r[2] ? Math.round(r[1] / r[2] * 100) : 0;
    const fall = Math.abs(displays[4]);
    return [
      { id: 'i1', cat: 'Search', impact: 'High', title: `/displays lost ${fall}% of its Google clicks`,
        saw: `It showed up ${fmt(outdoor[2])} times for "outdoor led screen" at position ${Math.round(outdoor[3])} in the last ${label}, but the page never mentions outdoor screens.`,
        why: `${topClicks[0] === '/displays' ? 'This page gets the most Google clicks on the site' : 'This page is one of your main Google pages'}, so winning its clicks back is the fastest way to add leads.`,
        effect: 'About 4 more leads a month if clicks recover.',
        prompt: `On the /displays page of ohiovideowalls.com, Google clicks fell ${fall}% in the last ${label}. The page ranks at position ${Math.round(outdoor[3])} for "outdoor led screen" (${fmt(outdoor[2])} impressions) but never mentions outdoor screens. Add a short section about outdoor LED screens (sizes, brightness for daylight, weather rating, rental options) and add the phrase to the page title and one heading. Keep the existing layout and tone.` },
      { id: 'i2', cat: 'Speed', impact: 'High', title: '/displays is slow on phones',
        saw: 'Mobile score 48. The page takes 5.8s to show its main content. The hero video is 9.1 MB.',
        why: `${phone}% of visitors are on phones, and slow pages lose them before the contact button.`,
        effect: 'Mobile score above 80 is realistic.',
        prompt: 'The /displays page has a PageSpeed mobile score of 48 and a 5.8s LCP. The hero video is 9.1 MB. Replace it with a poster image that loads first and lazy-load a compressed video (under 2 MB), serve responsive images below 800px wide, and reserve space for gallery images to fix a 0.21 layout shift.' },
      { id: 'i3', cat: 'Conversion', impact: 'Medium', title: `Only ${stepRate}% go from /displays to /contact`,
        saw: `Your target for this step is ${stepTgt}%. On phones the contact button sits below three screens of photos.`,
        why: 'This is the biggest drop in the pinned funnel.',
        effect: gain ? `Reaching the target would add about ${gain} ${gain === 1 ? 'lead' : 'leads'} a month.` : 'Reaching the target would add a few leads a month.',
        prompt: `On /displays, only ${stepRate}% of visitors continue to /contact (target ${stepTgt}%). On phones the contact button is below three screens of photos. Add a sticky "Get a quote" button on phones and a second call to action after the first gallery row.` },
      { id: 'i4', cat: 'AI', impact: 'Medium', title: 'AI assistants read /faqs often but send few visits',
        saw: `ChatGPT and Perplexity read /faqs live ${fmt(faqs[1])} times in the last ${label} while answering people, and ${faqs[3] === 1 ? 'only 1 visit came' : `only ${fmt(faqs[3])} visits came`} back.`,
        why: 'AI answers use the page but do not give a reason to click through.',
        effect: 'More AI referral visits from questions you already answer.',
        prompt: `AI assistants read /faqs ${fmt(faqs[1])} times in the last ${label} but sent ${faqs[3] === 1 ? '1 visit' : fmt(faqs[3]) + ' visits'}. Add a short, quotable answer at the top of each FAQ that names the service area (Columbus and central Ohio), and link each answer to the matching rental page.` },
      { id: 'i5', cat: 'Search', impact: 'Low', title: `"video wall ohio" gets few clicks for position ${Math.round(ohio[3])}`,
        saw: `Position ${ohio[3].toFixed(1)} with ${fmt(ohio[2])} impressions but a ${ctrOf(ohio)}% click rate in the last ${label}. The home page title does not include Ohio.`,
        why: 'A better title can lift clicks without any ranking change.',
        effect: 'A few more clicks a week.',
        prompt: `The home page ranks at position ${ohio[3].toFixed(1)} for "video wall ohio" with a ${ctrOf(ohio)}% click rate. Rewrite the page title and meta description to include "Ohio" and a clear benefit, under 60 and 155 characters.` }
    ];
  }

  // Every part-to-whole relation, asserted on each build. A failure prints "Proto.data(p): <relation>".
  function check(d) {
    const p = d.p, L = d.leads, T = d.traffic, S = d.search, A = d.ai, log = L.log;
    const ok = (cond, what) => console.assert(cond, `Proto.data(${p}): ${what}`);
    const eq = (a, b, what) => ok(a === b, `${what} (${a} vs ${b})`);
    const col = (rows, i) => sum(rows.map(r => r[i]));
    const sumOf = a => sum(a);
    const logCount = (key, val) => log.filter(l => l[key] === val).length;
    // Leads
    eq(L.forms + L.calls + L.emails, L.total, 'forms + calls + emails = leads');
    eq(L.prev.forms + L.prev.calls + L.prev.emails, L.prev.total, 'previous forms + calls + emails = previous leads');
    eq(log.length, L.total, 'lead log rows = leads');
    eq(logCount('type', 'Form'), L.forms, 'log forms = forms'); eq(logCount('type', 'Call'), L.calls, 'log calls = calls'); eq(logCount('type', 'Email'), L.emails, 'log emails = emails');
    ok(log.every((l, i) => !i || log[i - 1].t >= l.t), 'log is newest first');
    ok(log.every(l => l.day >= 0 && l.day < p), 'every log row is inside the period');
    eq(L.byDay.length, d.buckets, 'lead chart has one bar per bucket');
    ok(L.byDay.every((v, i) => v === L.formsByDay[i] + L.callsByDay[i] + L.emailsByDay[i]), 'each lead bar = forms + calls + emails');
    eq(sumOf(L.byDay), L.total, 'lead bars sum to leads'); eq(sumOf(L.formsByDay), L.forms, 'form bars sum to forms'); eq(sumOf(L.callsByDay), L.calls, 'call bars sum to calls'); eq(sumOf(L.emailsByDay), L.emails, 'email bars sum to emails');
    eq(col(L.byDevice, 1), L.total, 'leads by device sum to leads');
    L.byDevice.forEach(([x, v]) => eq(v, logCount('device', x), `leads on ${x} = log rows on ${x}`));
    eq(sumOf(L.callsByHour), L.calls, 'calls by hour sum to calls');
    eq(col(L.callPages, 1), L.calls, 'call pages sum to calls'); eq(col(L.emailPages, 1), L.emails, 'email pages sum to emails'); eq(col(L.emailAddresses, 1), L.emails, 'email addresses sum to emails');
    ok(log.filter(l => l.type === 'Email').every(l => L.emailPages.some(r => r[0] === l.page)), 'email leads only on pages listed for email clicks');
    ok(log.filter(l => l.type === 'Call').every(l => L.callPages.some(r => r[0] === l.page)), 'call leads only on pages listed for phone clicks');
    eq(L.formList.reduce((a, f) => a + f.submitted, 0), L.forms, 'form submits by form sum to forms');
    ok(L.formList.every(f => f.submitted <= f.started && f.failed <= f.started - f.submitted), 'each form: submitted and failed fit inside started');
    ok(log.filter(l => l.type === 'Form').every(l => L.formList.some(f => f.page === l.page)), 'form leads only on pages with a form');
    eq(L.callsPhone, log.filter(l => l.type === 'Call' && l.device === 'Phone').length, 'calls from phones = log calls on phones');
    ok(log.every(l => l.source === 'Google Ads' ? !!l.keyword && !!l.campaign : !l.keyword && !l.campaign), 'only Google Ads leads carry a keyword and campaign');
    // Traffic
    eq(col(T.sources, 1), T.visitors, 'source visitors sum to visitors'); eq(col(T.sources, 2), L.total, 'source leads sum to leads');
    T.sources.forEach(s => { eq(s[2], logCount('source', s[0]), `${s[0]} leads = log rows`); ok(s[2] <= s[1], `${s[0]} leads <= visitors`); });
    eq(col(T.channels, 1), T.visitors, 'channel visitors sum to visitors'); eq(col(T.channels, 3), L.total, 'channel leads sum to leads');
    T.channels.forEach(ch => eq(ch[3], logCount('channel', ch[0]), `${ch[0]} leads = log rows`));
    eq(col(T.mediums, 1), T.visitors, 'medium visitors sum to visitors'); eq(col(T.mediums, 2), L.total, 'medium leads sum to leads');
    const paidCh = T.channels.find(c => c[0] === 'Paid Search');
    eq(col(T.campaigns, 1), paidCh[1], 'campaign visitors sum to Paid Search visitors'); eq(col(T.campaigns, 2), paidCh[3], 'campaign leads sum to Paid Search leads');
    T.referrers.forEach(r => { const s = T.sources.find(x => x[0] === r[0] || (r[0] === 'chatgpt.com' && x[0] === 'ChatGPT') || (r[0] === 'facebook.com' && x[0] === 'Facebook') || (r[0] === 'perplexity.ai' && x[0] === 'Perplexity') || (r[0] === 'gemini.google.com' && x[0] === 'Gemini')); ok(s && s[1] === r[1] && s[2] === r[2], `referrer ${r[0]} = its source`); });
    eq(col(T.pages, 5), L.total, 'page leads sum to leads');
    T.pages.forEach(r => { eq(r[5], logCount('page', r[0]), `${r[0]} leads = log rows`); ok(r[5] <= r[2] && r[2] <= r[1] && r[2] <= T.visitors, `${r[0]}: leads <= visitors <= views`); });
    eq(col(T.pages, 1), T.views, 'page views sum to views'); eq(col(T.pages, 6), T.sessions, 'entries sum to sessions'); eq(col(T.pages, 7), T.sessions, 'exits sum to sessions');
    ok(col(T.countries, 1) <= T.visitors, 'listed countries fit inside visitors');
    eq(col(T.deviceVisitors, 1), T.visitors, 'device visitors sum to visitors'); eq(col(T.devices, 1), 100, 'device shares sum to 100');
    eq(sumOf(T.byDay), T.visitors, 'visitor bars sum to visitors'); eq(sumOf(T.sessionsByDay), T.sessions, 'session bars sum to sessions');
    ok(T.sessions >= T.visitors, 'sessions >= visitors');
    T.funnels.forEach(f => ok(f.steps.every((s, i) => !i || s[1] <= f.steps[i - 1][1]), `funnel ${f.name} never grows step to step`));
    eq(T.funnels[0].steps[0][1], T.visitors, 'pinned funnel starts with visitors'); eq(T.funnels[0].steps[1][1], T.pages.find(r => r[0] === '/displays')[2], 'funnel display step = /displays visitors');
    ok(T.funnels[0].steps[3][1] <= L.forms && T.funnels[1].steps[2][1] <= L.forms, 'funnel form steps <= form submits');
    // Search
    eq(sumOf(S.byDay), S.clicks, 'click bars sum to clicks');
    eq(col(S.pages, 1), S.clicks, 'search page clicks sum to clicks'); eq(col(S.pages, 2), S.impressions, 'search page impressions sum to impressions');
    ok(col(S.queries, 1) <= S.clicks && col(S.queries, 2) <= S.impressions, 'listed queries fit inside clicks and impressions');
    S.pages.forEach(r => eq(r[5], logCount('landing', r[0]), `on-site leads for ${r[0]} = log rows that started there`));
    eq(col(S.paid, 2), paidCh[1], 'paid keyword visitors = Paid Search visitors'); eq(col(S.paid, 3), paidCh[3], 'paid keyword leads = Paid Search leads');
    T.campaigns.forEach(c => { const k = S.paid.filter(x => x[1] === c[0]); eq(col(k, 2), c[1], `keywords in ${c[0]} sum to its visitors`); eq(col(k, 3), c[2], `keyword leads in ${c[0]} sum to its leads`); });
    S.paid.forEach(k => { eq(k[3], logCount('keyword', k[0]), `keyword ${k[0]} leads = log rows`); ok(k[3] <= k[2], `keyword ${k[0]} leads <= visitors`); });
    // AI
    const aiCh = T.channels.find(c => c[0] === 'AI answers');
    eq(A.visits, aiCh[1], 'AI visits = AI answers channel visitors'); eq(A.leads, aiCh[3], 'AI leads = AI answers channel leads');
    eq(col(A.platforms, 1), A.visits, 'platform visits sum to AI visits'); eq(col(A.platforms, 3), A.leads, 'platform leads sum to AI leads');
    eq(sumOf(A.byDay), A.visits, 'AI visit bars sum to AI visits');
    eq(col(A.pages, 3), A.visits, 'visits sent by page sum to AI visits'); eq(col(A.landings, 1), A.visits, 'AI landings sum to AI visits');
    eq(col(A.crawlers, 3), A.crawls, 'crawler visits sum to crawls');
    PURPOSES.forEach(name => eq(sumOf(A.crawlByDay[name]), col(A.crawlers.filter(b => b[2] === name), 3), `${name} bars sum to ${name} crawlers`));
    eq(col(A.crawlers.filter(b => b[2] === 'Live answer'), 3), A.reads, 'Live answer crawlers = live reads');
    eq(col(A.pages, 1), A.reads, 'live reads by page sum to live reads');
    eq(col(A.pages, 2), col(A.crawlers.filter(b => b[2] === 'Search index'), 3), 'index crawls by page = Search index crawlers');
    // Small sample flag on every count delta
    const flag = (pair, cur, prev, what) => eq(pair[2] === 'small', cur < SMALL || prev < SMALL, `${what} small sample flag`);
    flag(L.dTotal, L.total, L.prev.total, 'leads'); flag(L.dForms, L.forms, L.prev.forms, 'forms'); flag(L.dCalls, L.calls, L.prev.calls, 'calls'); flag(L.dEmails, L.emails, L.prev.emails, 'emails');
    flag(T.dVisitors, T.visitors, T.prevVisitors, 'visitors');
  }
})(globalThis);
