// Form entries (docs/superpowers/specs/2026-12-16-form-entries-design.md): what GET /admin/api/lead-entries answers, and
// the fields GET /admin/api/data and /admin/api/status gain, to the contract in docs/superpowers/plans/2026-12-16-form-entries.md.
// Used by smoke.mjs (its own block: these fields live in the period data, not in ctx.x, so shapes() is empty) and by
// checks/lead-entries.mjs (the mock API). Neutral names only. Everything a stranger can type also comes as markup.
export const HOSTILE = '<img src=x onerror="window.__xss=1">\' "><script>window.__xss=1</script>';
export const ROW_KEYS = ['id', 'when', 't', 'status', 'rule', 'form', 'name', 'company', 'page', 'matched', 'shared'];
export const DETAIL_KEYS = ROW_KEYS.concat(['message', 'answers', 'deployment', 'layout', 'lead']);
export const LEAD_KEYS = ['id', 'when', 'source', 'medium', 'campaign', 'device', 'landing'];

const T0 = Date.parse('2026-12-14T16:32:00Z');
const base = { status: 'accepted', rule: '', form: 'contact', name: '', company: '', page: '/contact', matched: false, shared: false, message: '', answers: [], deployment: '', layout: '', lead: null };
const lead = o => ({ id: '0', when: 'Dec 14, 10:32 AM', source: 'Google Ads', medium: 'cpc', campaign: 'studio', device: 'Phone', landing: '/services', ...o });
// The first three are matched to the first three form leads of the period, in order.
const SPECIAL = [
  { id: 'e1', name: 'Dana Reed', company: 'Sample Co', matched: true, message: 'Hello,\n\nWe need a two day shoot in March.\n  Call after 3pm: [phone removed]', deployment: 'abc123', layout: 'short-form',
    answers: [{ label: 'Budget', answer: '$10,000 to $25,000' }, { label: 'How did you hear about us?', answer: 'A friend' }], lead: lead({}) },
  { id: 'e2', name: HOSTILE, company: HOSTILE, matched: true, message: HOSTILE, form: HOSTILE, rule: HOSTILE, page: '/' + HOSTILE, deployment: HOSTILE, layout: HOSTILE,
    answers: [{ label: HOSTILE, answer: HOSTILE }], lead: lead({ source: HOSTILE, medium: HOSTILE, campaign: HOSTILE, device: HOSTILE, landing: '/' + HOSTILE }) },
  { id: 'e3', matched: true, message: 'No name on this one.', lead: lead({ source: 'Direct', medium: '', campaign: '' }) },
  { id: 'e4', name: 'Robin Hale', company: 'Sample Studio', message: 'Their browser blocked the tracker.' },
  { id: 'e5', name: 'Alex Moss', shared: true, message: 'One ID, sent by two people.' },
  { id: 'e6', name: 'Pat Vale', status: 'blocked_filter', rule: 'Too many links', message: 'Buy links here' },
  { id: 'e7', name: 'Jo Finch', status: 'blocked_filter', rule: HOSTILE, message: 'x' },
  { id: 'e8', status: 'blocked_turnstile', rule: 'token expired', page: '' },
  { id: 'e9', name: 'Test Person', status: 'test', message: 'A test' }
];
// filler: more accepted entries with no lead, for paging.
export function entries(filler = 0) {
  const more = Array.from({ length: filler }, (_, i) => ({ id: 'f' + i, name: `Visitor ${i + 1}` }));
  return SPECIAL.concat(more).map((e, i) => {
    const t = T0 - i * 37 * 60000;
    return { ...base, ...e, t, when: new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago' }) };
  });
}
// The same entries with ordinary words in place of the markup, for screenshots.
const tame = { name: 'Morgan Lane', company: 'Sample Studio', message: 'Do you film on weekends?', form: 'contact', rule: '', page: '/services', deployment: 'abc123', layout: 'short-form', answers: [], lead: lead({ source: 'Direct', medium: '', campaign: '' }) };
export const plainEntries = filler => entries(filler).map(e => (e.id === 'e2' ? { ...e, ...tame } : e.id === 'e7' ? { ...e, rule: 'Blocked word: casino' } : e));

const GROUP = { accepted: ['accepted'], blocked: ['blocked_filter', 'blocked_turnstile'], test: ['test'] };
const pick = (o, keys) => Object.fromEntries(keys.map(k => [k, o[k]]));
export function listAnswer(all, status, cut = false) {
  const rows = all.filter(e => !status || GROUP[status].includes(e.status));
  return { ok: true, count: rows.length, cut, entries: rows.map(e => pick(e, ROW_KEYS)) };
}
export const detailAnswer = e => ({ ok: true, entry: pick(e, DETAIL_KEYS) });

// The period data of a site that stores entries: the first form leads carry the matched ones that still exist.
export function withEntries(d, all = entries(), cleanup = null) {
  d.leads.log.forEach((l, i) => { l.id = l.id || String(i + 1); });
  const forms = d.leads.log.filter(l => l.type === 'Form');
  ['e1', 'e2', 'e3'].forEach((id, i) => { const e = all.find(x => x.id === id); if (e && forms[i]) forms[i].entry = { id: e.id, name: e.name, company: e.company }; });
  d.leads.entries = all.length > 0;
  d.leads.entryCleanup = cleanup;
  return d;
}
export const shapes = () => [];
