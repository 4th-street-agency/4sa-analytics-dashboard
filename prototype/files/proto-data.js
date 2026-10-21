/* SAMPLE data for the prototype. Not a live client number anywhere.
   Proto.data(p) returns every group's figures for a period p of 7, 28 or 90 days.
   Counts scale with the period; rates stay put. 90 days is bucketed by week. */
(function (G) {
  const P = G.Proto = G.Proto || {};

  function rng(seed) { let s = seed; return () => { s = (s * 9301 + 49297) % 233280; return s / 233280; }; }
  // Spread a total across n buckets with deterministic noise and a weekly rhythm.
  function spread(total, n, seed) {
    const r = rng(seed), w = [];
    for (let i = 0; i < n; i++) w.push(Math.max(0.05, 0.6 + r() * 0.9 + (n > 13 && i % 7 >= 5 ? -0.45 : 0)));
    const sum = w.reduce((a, b) => a + b, 0);
    const out = w.map(x => Math.floor(x / sum * total));
    let rest = total - out.reduce((a, b) => a + b, 0);
    for (let i = 0; rest > 0; i = (i + 3) % n, rest--) out[i]++;
    return out;
  }

  P.data = function (p) {
    const m = { 7: 0.25, 28: 1, 90: 3.05 }[p] || p / 28; // any custom length scales from the 28-day base
    const n = x => Math.max(0, Math.round(x * m));
    const buckets = p > 60 ? Math.ceil(p / 7) : p;
    const unit = p > 60 ? 'week' : 'day';
    const label = p + ' days';
    const ser = (total, seed) => spread(total, buckets, seed + p);
    const delta = (x, dir) => { const v = n(Math.abs(x)); return v === 0 ? ['flat', 'Flat'] : [dir || (x > 0 ? 'up' : 'down'), (x > 0 ? 'Up ' : 'Down ') + v.toLocaleString('en-US')]; };
    const pct = (x, dir) => x === 0 ? ['flat', 'Flat'] : [dir || (x > 0 ? 'up' : 'down'), (x > 0 ? 'Up ' : 'Down ') + Math.abs(x) + '%'];
    const fmt = x => x.toLocaleString('en-US');

    const leadsTotal = n(42), forms = n(27), calls = n(11), emails = n(4);
    const visitors = n(1302);

    const sources = [['Google organic', 612, 18], ['Google Ads', 341, 12], ['Direct', 214, 9], ['ChatGPT', 29, 2], ['Facebook', 58, 0], ['Perplexity', 8, 1], ['Bing', 36, 0], ['Gemini', 4, 0]];
    const channels = [['Organic Search', 648, 61, 18], ['Paid Search', 341, 54, 12], ['Direct', 214, 49, 9], ['AI answers', 41, 72, 3], ['Organic Social', 58, 38, 0]];
    const leadLogTypes = ['Form', 'Call', 'Form', 'Call', 'Form', 'Email', 'Form', 'Form', 'Call', 'Form', 'Call', 'Form', 'Form', 'Email', 'Call', 'Form', 'Form', 'Call', 'Form', 'Form', 'Email', 'Form', 'Call', 'Form', 'Form'];
    const logSrc = [['/displays', 'Google organic', 'led video wall rental'], ['/contact', 'Google Ads', 'led wall rental'], ['/rentals', 'Direct', ''], ['/displays', 'ChatGPT', ''], ['/', 'Google Ads', 'video wall rental near me'], ['/contact', 'Google organic', 'video wall ohio']];

    return {
      p, label, unit, buckets, end: '2026-10-20', freshness: 'Through yesterday. Updated 4 min ago.',
      leads: {
        total: leadsTotal, forms, calls, emails,
        dTotal: [ 'up', 'Up ' + n(8) + ', 24%' ], dForms: delta(3), dCalls: delta(6), dEmails: delta(-1),
        byDay: ser(leadsTotal, 7), formsByDay: ser(forms, 11), callsByDay: ser(calls, 13), emailsByDay: ser(emails, 17),
        rate: 2.4, target: 3, ratePrev: 2.1,
        byDevice: [['Phone', n(24)], ['Desktop', n(16)], ['Tablet', n(2)]],
        log: leadLogTypes.map((t, i) => {
          const d = new Date(2026, 9, 20 - Math.floor(i * (p / 25))); const s = logSrc[i % logSrc.length];
          return { when: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ', ' + ((i * 5) % 12 + 1) + ':' + String((i * 17) % 60).padStart(2, '0') + ((i % 3) ? ' PM' : ' AM'), type: t, page: s[0], source: s[1], keyword: s[2] };
        }),
        formList: [
          { name: 'Contact form', page: '/contact', started: n(64), submitted: n(19), failed: n(1) },
          { name: 'Quote request', page: '/displays', started: n(29), submitted: n(8), failed: 0 }
        ],
        callsByHour: [0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 2, 2, 1, 2, 3, 2, 1, 1, 0, 0, 0, 0, 0, 0].map(x => n(x * 0.6)),
        callPages: [['/contact', n(5)], ['/displays', n(3)], ['/', n(2)], ['/rentals', n(1)]],
        callsFromPhones: 82,
        emailAddresses: [['info@ohiovideowalls.com', n(3)], ['grant@ohiovideowalls.com', n(1)]],
        emailPages: [['/contact', n(2)], ['/about', n(1)], ['/faqs', n(1)]]
      },
      traffic: {
        visitors, sessions: n(1688), views: n(4120), engaged: 58, avgTime: '1m 48s', newShare: 81,
        dVisitors: pct(6.2), dSessions: pct(4.8), dEngaged: ['down', 'Down 2 pts'], dAvgTime: ['up', 'Up 6s'],
        byDay: ser(visitors, 3), sessionsByDay: ser(n(1688), 5),
        channels: channels.map(([a, v, e, l]) => [a, n(v), e, n(l)]),
        sources: sources.map(([a, v, l]) => [a, n(v), n(l)]),
        mediums: [['organic', n(648), n(18)], ['cpc', n(341), n(12)], ['(none)', n(214), n(9)], ['referral', n(41), n(3)], ['social', n(58), 0]],
        campaigns: [['fall-rentals', n(212), n(7)], ['brand', n(96), n(4)], ['events-columbus', n(33), n(1)]],
        referrers: [['chatgpt.com', n(29), n(2)], ['facebook.com', n(58), 0], ['perplexity.ai', n(8), n(1)], ['ohioeventplanners.org', n(14), n(1)], ['gemini.google.com', n(4), 0]],
        // page, views, visitors, avg time, exit rate %, leads, entries, exits
        pages: [['/', n(2210), n(980), '0m 52s', 31, n(5), n(760), n(540)], ['/displays', n(1240), n(540), '2m 10s', 44, n(16), n(310), n(390)], ['/contact', n(388), n(201), '1m 31s', 52, n(11), n(48), n(150)], ['/rentals', n(301), n(160), '1m 44s', 39, n(7), n(80), n(96)], ['/about', n(190), n(120), '0m 58s', 48, n(1), n(22), n(70)], ['/faqs', n(160), n(98), '1m 12s', 55, n(2), n(41), n(66)]],
        devices: [['Phone', 64, ['up', 'Up 3%']], ['Desktop', 33, ['down', 'Down 2%']], ['Tablet', 3, ['flat', 'Flat']]],
        countries: [['United States', n(1241)], ['Canada', n(22)], ['India', n(14)], ['United Kingdom', n(9)]],
        newVsReturning: [['New', 81], ['Returning', 19]],
        browsers: [['Safari', 48], ['Chrome', 41], ['Edge', 6], ['Other', 5]],
        funnels: [
          { name: 'Display to lead', pinned: true, target: 3, steps: [['Visited the site', visitors], ['Viewed a display page', n(540), 45], ['Opened contact', n(97), 30], ['Sent the form', n(27), 30]] },
          { name: 'Services to contact', pinned: false, target: 5, steps: [['Viewed /rentals', n(160)], ['Opened contact', n(31), 25], ['Sent the form', n(9), 35]] }
        ]
      },
      search: {
        clicks: n(486), impressions: n(21400), ctr: 2.3, position: 14.2,
        dClicks: pct(11), dImpressions: pct(18), dCtr: ['down', 'Down 0.2 pts'], dPosition: ['up', 'Up 1.3'],
        lagNote: 'Google data runs 2 to 3 days behind. Latest day: Oct 18.',
        byDay: ser(n(486), 19),
        // query, clicks, impressions, position, change in clicks %
        queries: [['led video wall rental', n(96), n(1840), 6.1, 14], ['video wall ohio', n(71), n(960), 3.2, -8], ['ohio video walls', n(64), n(120), 1.0, 2], ['led screen rental columbus', n(38), n(1420), 9.8, 31], ['outdoor led screen', n(22), n(3100), 18.4, -22], ['video wall rental near me', n(19), n(870), 11.2, 5], ['jumbotron rental ohio', n(12), n(410), 7.7, 40]],
        // page, clicks, impressions, position, change %, on-site leads
        pages: [['/displays', n(211), n(9400), 12.1, -22, n(16)], ['/', n(142), n(3100), 4.4, 9, n(5)], ['/rentals', n(88), n(5200), 15.6, 18, n(7)], ['/faqs', n(31), n(2600), 21.0, 3, n(2)], ['/about', n(14), n(1100), 8.3, 0, n(1)]],
        // keyword, campaign, visitors, leads
        paid: [['led wall rental', 'fall-rentals', n(212), n(5)], ['video wall rental near me', 'fall-rentals', n(96), n(4)], ['ohio video walls', 'brand', n(96), n(2)], ['led screen hire', 'events-columbus', n(41), n(1)]],
        adsConversions: true,
        // page, mobile, desktop, LCP s, INP ms, CLS
        speed: [['/displays', 48, 81, 5.8, 310, 0.21], ['/rentals', 61, 88, 4.1, 220, 0.08], ['/', 72, 93, 3.2, 180, 0.04], ['/about', 89, 98, 2.1, 120, 0.01], ['/contact', 94, 99, 1.8, 90, 0.0]],
        speedLastRun: 'Mon, Oct 20',
        fixes: [['Hero video is 9.1 MB', 'Compress it or load a poster image first', '2.9s'], ['Images are not sized for phones', 'Serve smaller images below 800px wide', '1.1s'], ['Layout shifts when the gallery loads', 'Reserve space for gallery images', 'CLS 0.21']],
        dataforseo: !!(P.flags && P.flags.dataforseo)
      },
      ai: {
        visits: n(41), reads: n(318), crawls: n(1261), leads: n(3),
        dVisits: ['up', 'Up ' + n(22)], dReads: pct(37), dCrawls: pct(12), dLeads: delta(2),
        byDay: ser(n(41), 23),
        platforms: [['ChatGPT', n(29), 74, n(2)], ['Perplexity', n(8), 69, n(1)], ['Gemini', n(4), 61, 0], ['Claude', n(0), 0, 0], ['Copilot', n(0), 0, 0]],
        // bot, company, purpose, visits, last seen, allowed
        crawlers: [['GPTBot', 'OpenAI', 'Training', n(402), 'Oct 20', true], ['OAI-SearchBot', 'OpenAI', 'Search index', n(288), 'Oct 20', true], ['ChatGPT-User', 'OpenAI', 'Live answer', n(211), 'Oct 20', true], ['ClaudeBot', 'Anthropic', 'Training', n(164), 'Oct 19', true], ['PerplexityBot', 'Perplexity', 'Search index', n(89), 'Oct 20', true], ['Claude-User', 'Anthropic', 'Live answer', n(50), 'Oct 18', true], ['Perplexity-User', 'Perplexity', 'Live answer', n(57), 'Oct 20', true], ['CCBot', 'Common Crawl', 'Training', n(0), 'Sep 30', false]],
        crawlByDay: { 'Training': ser(n(566), 29), 'Search index': ser(n(377), 31), 'Live answer': ser(n(318), 37) },
        // page, live reads, index crawls, visits sent
        pages: [['/displays', n(142), n(260), n(12)], ['/faqs', n(88), n(140), n(2)], ['/rentals', n(51), n(118), n(9)], ['/about', n(37), n(90), n(3)], ['/', n(0), n(150), n(15)]],
        landings: [['/', n(15)], ['/displays', n(12)], ['/rentals', n(9)], ['/about', n(3)], ['/faqs', n(2)]]
      },
      improve: {
        doneThisPeriod: n(2),
        ideas: [
          { id: 'i1', cat: 'Search', impact: 'High', title: '/displays lost 22% of its Google clicks', saw: 'It shows up 3,100 times for "outdoor led screen" at position 18, but the page never mentions outdoor screens.', why: 'This page brings the most leads. Winning back its clicks is the fastest way to add leads.', effect: 'About 4 more leads a month if clicks recover.', prompt: 'On the /displays page of ohiovideowalls.com, Google clicks fell 22% in the last 28 days. The page ranks at position 18 for "outdoor led screen" (3,100 impressions) but never mentions outdoor screens. Add a short section about outdoor LED screens (sizes, brightness for daylight, weather rating, rental options) and add the phrase to the page title and one heading. Keep the existing layout and tone.' },
          { id: 'i2', cat: 'Speed', impact: 'High', title: '/displays is slow on phones', saw: 'Mobile score 48. The page takes 5.8s to show its main content. The hero video is 9.1 MB.', why: '64% of visitors are on phones, and slow pages lose them before the contact button.', effect: 'Mobile score above 80 is realistic.', prompt: 'The /displays page has a PageSpeed mobile score of 48 and a 5.8s LCP. The hero video is 9.1 MB. Replace it with a poster image that loads first and lazy-load a compressed video (under 2 MB), serve responsive images below 800px wide, and reserve space for gallery images to fix a 0.21 layout shift.' },
          { id: 'i3', cat: 'Conversion', impact: 'Medium', title: 'Only 18% go from /displays to /contact', saw: 'Your target for this step is 30%. On phones the contact button sits below three screens of photos.', why: 'This is the biggest drop in the pinned funnel.', effect: 'Reaching the target would add about 6 leads a month.', prompt: 'On /displays, only 18% of visitors continue to /contact (target 30%). On phones the contact button is below three screens of photos. Add a sticky "Get a quote" button on phones and a second call to action after the first gallery row.' },
          { id: 'i4', cat: 'AI', impact: 'Medium', title: 'ChatGPT reads /faqs often but sends few visits', saw: 'ChatGPT and Perplexity read /faqs live 88 times while answering people, and only 2 visits came back.', why: 'AI answers use the page but do not give a reason to click through.', effect: 'More AI referral visits from questions you already answer.', prompt: 'AI assistants read /faqs 88 times in the last 28 days but sent 2 visits. Add a short, quotable answer at the top of each FAQ that names the service area (Columbus and central Ohio), and link each answer to the matching rental page.' },
          { id: 'i5', cat: 'Search', impact: 'Low', title: '"video wall ohio" gets few clicks for position 3', saw: 'Position 3.2 with 960 impressions but a 7% click rate. The home page title does not include Ohio.', why: 'A better title can lift clicks without any ranking change.', effect: 'A few more clicks a week.', prompt: 'The home page ranks at position 3.2 for "video wall ohio" with a 7% click rate. Rewrite the page title and meta description to include "Ohio" and a clear benefit, under 60 and 155 characters.' }
        ],
        tests: [
          { name: 'Homepage headline', page: '/', status: 'Running', days: 12, a: { label: 'A: LED video walls for any event', visitors: n(612), rate: 2.1 }, b: { label: 'B: Ohio’s LED wall rental team', visitors: n(598), rate: 3.0 }, chance: 87, verdict: 'Leaning B. About 9 more days to be sure.' },
          { name: 'Contact button text', page: '/displays', status: 'Running', days: 6, a: { label: 'A: Contact us', visitors: n(270), rate: 1.8 }, b: { label: 'B: Get a quote', visitors: n(264), rate: 1.9 }, chance: 54, verdict: 'Too close to call.' },
          { name: 'Rentals hero photo', page: '/rentals', status: 'Finished', days: 21, a: { label: 'A: Stage photo', visitors: 1180, rate: 1.6 }, b: { label: 'B: Outdoor festival photo', visitors: 1164, rate: 2.4 }, chance: 97, verdict: 'B won. Shipped Oct 2.' }
        ],
        heatmaps: [
          { page: '/', views: n(2210), top: [['Rentals (nav)', 22], ['Get a quote (hero)', 17], ['Displays (nav)', 14], ['Phone number (header)', 9]], scroll: [[25, 88], [50, 61], [75, 38], [100, 19]] },
          { page: '/displays', views: n(1240), top: [['Gallery image 1', 26], ['Get a quote', 11], ['Phone number (header)', 8], ['Specs tab', 7]], scroll: [[25, 81], [50, 52], [75, 27], [100, 12]] },
          { page: '/contact', views: n(388), top: [['Name field', 41], ['Phone number', 18], ['Email link', 7]], scroll: [[25, 96], [50, 84], [75, 62], [100, 49]] }
        ],
        recordings: [
          { when: 'Oct 20, 3:14 PM', length: '4m 12s', pages: 5, device: 'Phone', source: 'Google Ads', lead: true },
          { when: 'Oct 20, 11:02 AM', length: '0m 38s', pages: 1, device: 'Phone', source: 'Google organic', lead: false },
          { when: 'Oct 19, 4:47 PM', length: '2m 55s', pages: 3, device: 'Desktop', source: 'ChatGPT', lead: true },
          { when: 'Oct 19, 9:20 AM', length: '1m 06s', pages: 2, device: 'Desktop', source: 'Direct', lead: false },
          { when: 'Oct 18, 7:33 PM', length: '6m 40s', pages: 7, device: 'Phone', source: 'Google organic', lead: false },
          { when: 'Oct 18, 1:15 PM', length: '1m 52s', pages: 3, device: 'Tablet', source: 'Facebook', lead: false }
        ],
        recordingCount: n(214)
      },
      settings: {
        site: { name: 'Ohio Video Walls', domain: 'ohiovideowalls.com', timezone: 'America/New_York', color: '#E5264A' },
        goals: { target: 3, leadEvents: [['Form submit', 'lead_form_submitted', true], ['Phone click', 'lead_phone_clicked', true], ['Email click', 'lead_email_clicked', true], ['Quote button click', 'cta_clicked', false]] },
        people: [['grant@ohiovideowalls.com', 'Client', 'Oct 20'], ['@ohiovideowalls.com', 'Client', 'Domain rule'], ['isaac@4thstreetagency.com', 'Team', 'Oct 21']],
        connections: [['Tracking', 'Connected', 'Last event 2 min ago', 'ANALYTICS_INGEST_KEY'], ['Google Search Console', 'Connected', 'Synced Oct 21, 6:00 AM', 'GSC_SERVICE_ACCOUNT_JSON'], ['PageSpeed Insights', 'Connected', 'Last run Oct 20', 'PAGESPEED_API_KEY'], ['Resend (email)', 'Waiting on DNS', 'Domain not verified yet', 'RESEND_API_KEY'], ['Google Tag Manager', 'Connected', 'Lead events sent to Google Ads', 'PUBLIC_GTM_ID'], ['DataForSEO', 'Off', 'Optional. Bills the client per use', 'DATAFORSEO_LOGIN'], ['Database (Neon)', 'Connected', '41 MB of 512 MB used', 'DATABASE_URL']],
        tokens: [['Claude Code (Isaac)', 'Read and write', 'Oct 14', 'Today'], ['Weekly report agent', 'Read only', 'Oct 2', 'Oct 20']],
        mcpUrl: 'https://ohiovideowalls.com/admin/api/mcp',
        digest: [['grant@ohiovideowalls.com', true, 'Monday'], ['isaac@4thstreetagency.com', true, 'Monday']],
        retention: '25 months of raw events, then daily totals only'
      }
    };
  };
})(globalThis);
