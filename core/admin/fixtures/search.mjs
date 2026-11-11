// Workstream 1: answers from GET /admin/api/content/search (core/server/gsc.ts), for smoke.mjs and checks/search.mjs.
// Neutral names only. answer(kind, days) builds one answer; shapes() lists the page states smoke builds.

const DAY = 86_400_000;
const iso = ms => new Date(ms).toISOString().slice(0, 10);
// Data ends 3 days before today, as Google's final figures do. Fixed for smoke, so its output never changes.
const END = '2026-10-18';
const addDays = (s, n) => iso(Date.parse(s + 'T00:00:00Z') + n * DAY);

/** A 300 character query with no spaces, and one with markup, to prove wrapping and escaping. */
export const LONG_QUERY = 'sample' + 'x'.repeat(288) + 'ending';
export const HTML_QUERY = '<img src=x onerror="window.__xss=1">sample <b>bold</b> query';

const base = (over = {}) => ({
  ok: true, configured: true, connected: true, property: 'sc-domain:sample.test', error: null,
  lastSyncAt: '2026-10-21T13:02:00.000Z', syncing: false, ...over
});

function windowOf(days, end = END) {
  const from = addDays(end, -(days - 1)), prevTo = addDays(from, -1);
  return { days, from, to: end, prevFrom: addDays(prevTo, -(days - 1)), prevTo };
}

function data(days, { long = false } = {}) {
  const byDay = Array.from({ length: days }, (_, i) => Math.round(18 + 9 * Math.sin(i / 3) + (i % 7 === 5 ? -8 : 0) + i * 0.05));
  const clicks = byDay.reduce((a, b) => a + b, 0), impressions = clicks * 31;
  const queries = [
    ['sample service near me', 140, 4200, 0.0333, 4.2, 1.3],
    ['sample co', 210, 1900, 0.1105, 1.4, 0],
    ['how to choose a sample service', 22, 1650, 0.0133, 9.8, -2.4],
    ['sample service pricing', 31, 980, 0.0316, 6.1, null],
    ['best sample studio', 9, 760, 0.0118, 12.4, 3.1],
    ['sample design ideas', 4, 610, 0.0066, 18.2, -0.6]
  ];
  if (long) queries.unshift([LONG_QUERY, 3, 5000, 0.0006, 22.5, null], [HTML_QUERY, 1, 4800, 0.0002, 30.1, -1.1]);
  return {
    ...base(), ...windowOf(days),
    totals: { clicks, impressions, ctr: Math.round(clicks / impressions * 10000) / 10000, position: 7.4, prev: { clicks: Math.round(clicks * 0.88), impressions: Math.round(impressions * 0.95), ctr: 0.0298, position: 8.1 } },
    byDay,
    queries,
    pages: [
      ['https://sample.test/', 260, 5100, 0.051, 3.2],
      ['https://sample.test/services', 120, 3900, 0.0308, 5.8],
      ['https://sample.test/blog/choosing-a-sample-service', 30, 2100, 0.0143, 9.1],
      ['https://sample.test/pricing', 21, 900, 0.0233, 6.6],
      ...(long ? [['https://sample.test/' + 'very-long-path-segment-'.repeat(12) + 'end', 1, 400, 0.0025, 15.5]] : [])
    ],
    devices: [['mobile', 280, 8200], ['desktop', 140, 3300], ['tablet', 11, 500]],
    movers: {
      up: [['best sample studio', 15.5, 12.4, 760], ['sample service near me', 5.5, 4.2, 4200]],
      down: [['how to choose a sample service', 7.4, 9.8, 1650], ['sample design ideas', 17.6, 18.2, 610]]
    }
  };
}

function empty(days, over = {}) {
  return {
    ...base(over), ...windowOf(days),
    totals: { clicks: 0, impressions: 0, ctr: 0, position: null, prev: { clicks: 0, impressions: 0, ctr: 0, position: null } },
    byDay: Array(days).fill(0), queries: [], pages: [], devices: [], movers: { up: [], down: [] }
  };
}

/**
 * One answer. kind: off (settings missing), connect (settings in, not connected), new (connected, never synced),
 * empty (synced, no rows), data, long (data with a 300 character query and markup), revoked (data and the revoked error).
 */
export function answer(kind, days = 28) {
  switch (kind) {
    case 'off': return { ...empty(days, { configured: false, connected: false, property: null, lastSyncAt: null }) };
    case 'connect': return { ...empty(days, { connected: false, property: null, lastSyncAt: null }) };
    case 'nomatch': return { ...empty(days, { connected: false, property: null, lastSyncAt: null, error: 'No Search Console property for sample.test. This Google user can see sc-domain:other.test. Give it access to sample.test, or connect with a user that has it.' }) };
    case 'new': return empty(days, { lastSyncAt: null, syncing: true });
    case 'empty': return empty(days);
    case 'long': return data(days, { long: true });
    case 'revoked': return { ...data(days), error: 'The Google grant was revoked or expired. Connect Search Console again.' };
    default: return data(days);
  }
}

export function shapes() {
  const s = (x, err = 0) => ({ group: 'content', page: 'search', x, err });
  return [
    ['not set up', s(answer('off'))],
    ['set up, not connected', s(answer('connect'))],
    ['connected to no matching property', s(answer('nomatch'))],
    ['connected, never synced', s(answer('new'))],
    ['connected, no rows', s(answer('empty'))],
    ['connected with data, 28 days', s(answer('data', 28))],
    ['connected with data, 90 days', s(answer('data', 90))],
    ['connected with data, 365 days', s(answer('data', 365))],
    ['a long query and markup', s(answer('long'))],
    ['revoked grant', s(answer('revoked'))],
    ['failed read', s(null, 500)],
    ['before the migration', s(null, 503)],
    ['network down', s(null, 0)]
  ];
}
