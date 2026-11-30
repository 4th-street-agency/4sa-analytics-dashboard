// brand-match.ts: which phrases are somebody's name. A trade word ("window", "repair") in a name is not a brand word, so a
// name like "Sample Day Window Repair Services" no longer hides every window and repair phrase. When unsure, a phrase is
// shown: a person can remove it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commonWords, domainLabel, isBranded, siteNames } from '../server/brand-match.ts';
import { pickSeeds } from '../server/keywords.ts';
import { makeEnv, newDb } from './helpers.ts';

type Q = { keyword: string; impressions: number; position: number };
const at = (position: number, ...keywords: string[]): Q[] => keywords.map(keyword => ({ keyword, impressions: 40, position }));
const yes = (phrases: string[], names: string[], common: Set<string>) => { for (const p of phrases) assert.equal(isBranded(p, names, common), true, `${p} is branded by ${names.join(', ')}`); };
const no = (phrases: string[], names: string[], common: Set<string>) => { for (const p of phrases) assert.equal(isBranded(p, names, common), false, `${p} is not branded by ${names.join(', ')}`); };

const SITE = ['Sample Day Window Repair Services'];

test('a long name made of trade words hides only itself, run together or spelled out', () => {
  const common = commonWords([SITE], []);
  no(['window glass repair', 'emergency window repair', 'repair near me', 'window repair services mesa', 'sample day spa'], SITE, common);
  yes(['sample day window repair services', 'sampledaywindowrepair reviews', 'sample day window repair mesa', 'Sample Day Window Repair Services, LLC'], SITE, common);
});

test('rivals that share trade words make them trade words; a rival\'s own word stays its name', () => {
  const rivals = [['A1 Window Repair Service', 'a1window'], ['Best Window Repair', 'bestwindowrepair'], ['Mesa Window and Door', 'mesawindow']];
  const common = commonWords([['Sample Co', 'sample'], ...rivals], []);
  const names = rivals.flat();
  // "Best Window Repair" is made only of words a search uses, so even its exact name cannot be told from the search: shown.
  no(['window repair mesa', 'window opener fix', 'emergency spring repair', 'best window repair near me', 'best window repair'], names, common);
  yes(['a1 window repair reviews', 'a1 window repair services', 'a1window'], names, common);
});

test('a two word name: both words, the two run together, never one of them alone', () => {
  const names = ['Bluebird Glazing'], common = commonWords([names], []);
  yes(['bluebird glazing reviews', 'bluebirdglazing', 'bluebird glazings'], names, common);
  no(['bluebird nest box', 'glazing cost'], names, common);
});

test('a name made only of trade words is shown, even as the exact name', () => {
  // A name made only of trade words cannot be told from the trade, so the search is shown: a person can remove it.
  const names = ['Window Repair', 'windowrepair'];
  const common = commonWords([names], at(20, 'window repair cost', 'window repair near me', 'broken window repair', 'window repair kit', 'home window repair'));
  no(['emergency window repair', 'window repair mesa', 'window repairs near me', 'window repair', 'Window Repairs', 'windowrepair'], names, common);
});

test('a domain label run together from the trade does not name the trade; the site\'s own name still does', () => {
  // An exact match domain: the site is Precision Door Co, its domain spells its trade.
  const names = ['Precision Door Co', domainLabel('garagedoorrepair.com')];
  const all = ['garage door repair', 'garage door repair cost', 'garage door spring', 'opener garage door', 'installer garage door', 'parts garage door', 'cable garage door', 'track garage door']
    .map(keyword => ({ keyword, impressions: 100, position: 12, page: '/' }));
  const common = commonWords([names], all);
  assert.ok(common.has('garage') && common.has('door') && !common.has('repair'), 'repair is in too few queries to be learned as a trade word');
  no(['garage door repair', 'garage doors repair', 'garage door repair cost'], names, common);
  yes(['precision door co reviews', 'precision door co', 'garagedoorrepair'], names, common);
  assert.deepEqual(pickSeeds(all, names, common), ['garage door repair', 'opener garage door', 'installer garage door']);
});

test('a place in the name is a trade word, and so is a domain label made of trade words', () => {
  const names = ['Ohio Display Walls', 'ohiodisplaywalls'];
  const common = commonWords([names], at(20, 'display walls for sale', 'display wall shelves', 'retail display walls', 'display walls cost', 'slatwall display wall'));
  // Every word of the name is a place or a trade word, so its exact name is shown too.
  no(['display walls columbus', 'display wall ohio', 'ohio display walls near me', 'ohio display walls'], names, common);
});

test('a brand word with many queries at position 1 stays a brand word', () => {
  const names = ['Novalux Films'];
  const common = commonWords([names], at(1.2, 'novalux', 'novalux films', 'novalux reviews', 'novalux pricing', 'novalux address', 'novalux careers'));
  assert.equal(common.has('novalux'), false);
  yes(['novalux films pricing', 'novalux films reviews'], names, common);
});

test('the site\'s own name is left out of the average, so its searches do not hide its trade words', () => {
  // 3000 searches for the name at 1.1 would make window and repair look like brand words that rank first.
  const names = ['Sample Window Repair'];
  const queries = [{ keyword: 'sample window repair', impressions: 3000, position: 1.1 }, ...at(9, 'window repair mesa', 'window repair cost', 'broken window repair', 'window repair near me', 'window repair kit')];
  const common = commonWords([names], queries);
  assert.ok(common.has('window') && common.has('repair'));
  no(['window repair mesa', 'window repairs near me'], names, common);
  yes(['sample window repair reviews'], names, common);
});

test('whole words only, with plurals alike: digitl is not digital, a name is not inside another word', () => {
  const common = commonWords([['Sample Digitl']], []);
  no(['digital agency', 'sample digital'], ['Sample Digitl'], common);
  yes(['sample digitl'], ['Sample Digitl'], common);
  // Run together, a name still starts and ends on a word: "replace roofing" does not hold Ace Roofing.
  no(['replace roofing', 'surface roofing cost'], ['Ace Roofing'], commonWords([['Ace Roofing']], []));
  yes(['ace roofing reviews', 'aceroofing'], ['Ace Roofing'], commonWords([['Ace Roofing']], []));
});

test('a short word counts, a one letter one does not count toward the name', () => {
  yes(['a1 pricing'], ['A1'], commonWords([['A1']], []));
  no(['roofing contractors', 'j roofing'], ['J & J Roofing'], commonWords([['J & J Roofing']], []));
  yes(['j j roofing reviews', 'jj roofing'], ['J & J Roofing'], commonWords([['J & J Roofing']], []));
});

test('an alias whose only own word is short leaves the trade word alone, across seven rivals', () => {
  // A rival saved with aliases "A1" and "A1 Garage" once hid every "garage" phrase from the gaps of every rival, since
  // the gaps check every tracked name at once (found on a live site).
  const rivals = [['A1 Garage Door Service', 'a1garage', 'A1', 'A1 Garage'], ['Precision Garage Door', 'precisiondoor'], ['Valley Garage Doors', 'valleygaragedoors'],
    ['Desert Door Pros', 'desertdoor'], ['Summit Overhead Door', 'summitoverhead'], ['Canyon Garage Door Repair', 'canyongarage'], ['Mesa Garage Doors', 'mesagaragedoors']];
  const names = rivals.flat();
  for (const common of [commonWords([['Sample Co', 'sample'], ...rivals], []), commonWords([['Sample Co', 'sample'], ...rivals], at(12, 'garage door repair', 'garage door opener', 'garage door spring', 'new garage door', 'garage door cost'))]) {
    no(['garage door repair', 'garage opener repair', 'emergency garage door', 'garage door spring repair mesa', 'garage'], names, common);
    yes(['a1 garage', 'a1 garage door service reviews', 'precision garage door reviews', 'a1garage'], names, common);
  }
});

test('a name with its own word brands a phrase only when that word is there: its trade words alone are the trade', () => {
  const names = ['Precision Garage Door', 'precisiongaragedoor'];
  // No search data yet: garage and door are not known to be trade words, and still do not make the trade a brand.
  const none = commonWords([names], []);
  no(['garage door repair', 'garage door spring repair', 'emergency garage door'], names, none);
  yes(['precision garage door reviews', 'precision garage door', 'precisiongaragedoor'], names, none);
  // A local business: its own name carries most of the impressions at the top, its trade sits on page 2. The name's searches
  // pull garage and door's average up front, so they look like brand words; the trade is still offered as seeds.
  const all = [
    { keyword: 'precision garage door reviews', impressions: 1500, position: 1.1, page: '/' },
    { keyword: 'precision garage door near me', impressions: 1000, position: 1.2, page: '/' },
    { keyword: 'garage door repair', impressions: 120, position: 14, page: '/repair' },
    { keyword: 'garage door spring repair', impressions: 60, position: 18, page: '/springs' },
    { keyword: 'opener installation garage door', impressions: 40, position: 22, page: '/openers' },
    { keyword: 'new garage door cost', impressions: 30, position: 25, page: '/new' },
    { keyword: 'emergency garage door service', impressions: 20, position: 16, page: '/' }
  ];
  const common = commonWords([names], all);
  assert.ok(!common.has('garage') && !common.has('door'), 'the name\'s own searches make them look like brand words');
  assert.deepEqual(pickSeeds(all.filter(g => g.position >= 3), names, common), ['garage door repair', 'opener installation garage door', 'new garage door cost']);
});

test('a rival\'s brand searches stay its own, even when the site shows low for them and the name is long', () => {
  // Found on a live site: the site showed at position 15 or so for searches of a rival's name, which made the rival's own
  // word look like a trade word, and a two word search of a four word name ("lumen windows") was not "most of the name".
  const site = ['Same Day Window Services', 'samedaywindowservices'];
  const rivals = [['Z9 Window Service', 'z9window', 'Z9', 'Z9 Window'], ['Lumen Window Service', 'lumenwindow'], ['Corvid Window Services', 'corvidwindowservices'],
    ['MasterLite Window Service', 'masterlitewindowservice'], ['On Point Window Service', 'onpointwindowservice']];
  const names = rivals.flat();
  const qs = at(15, 'z9 window repair', 'z9 window', 'z9 windows', 'z9 window service', 'z9 window cost', 'lumen window reviews', 'lumen windows', 'lumen window service',
    'lumen window phoenix', 'lumen window cost', 'window repair', 'window installation cost', 'emergency window repair', 'window repair near me', 'broken window repair');
  for (const common of [commonWords([site, ...rivals], []), commonWords([site, ...rivals], qs)]) {
    yes(['z9 window service', 'z9 windows', 'z9 window careers', 'tommy owner z9 window', 'z9window.com', 'lumen windows', 'lumen window service phoenix', 'corvid window',
      'masterlite window installation', 'on point windows', 'onpoint windows', 'on point window service'], names, common);
    no(['window repair', 'window installation cost', 'emergency window repair', 'window service near me', 'point of sale window'], names, common);
  }
});

test('words a search puts in front of any trade are not a brand', () => {
  const cases: Array<[string, string]> = [['Affordable Dental', 'affordable dental implants'], ['24/7 Plumbing', '24 7 plumbing near me'], ['Family Law Group', 'family law attorney'],
    ['Same Day Garage Door Services', 'same day garage door repair'], ['Emergency Plumbing Pros', 'emergency plumbing near me']];
  for (const [name, phrase] of cases) no([phrase], [name], commonWords([[name]], []));
  yes(['affordable dental'], ['Affordable Dental'], commonWords([['Affordable Dental']], []));
});

test('a domain label is the name part of the host, not a subdomain or a country ending', () => {
  assert.deepEqual(['sample.test', 'www.sample.test', 'https://blog.rival.example/x', 'shop.sample.co.uk', 'window-repair.com', 'localhost', ''].map(domainLabel),
    ['sample', 'sample', 'rival', 'sample', 'window-repair', '', '']);
});

test('siteNames: the site name, its domain label, the saved domain\'s label and the saved brand names', async () => {
  const { q } = await newDb();
  const env = makeEnv(q, { site: { name: 'Sample Day Window Repair Services', domain: 'www.sampledaywindowrepair.test' } });
  await q(`UPDATE a_prompt_settings SET domain = 'sampleday.example', brand_names = ARRAY['Sample Day', 'SDWR'] WHERE id = 1`, []);
  assert.deepEqual(await siteNames(q, env), ['Sample Day Window Repair Services', 'sampledaywindowrepair', 'sampleday', 'Sample Day', 'SDWR']);
  assert.deepEqual(await siteNames(q, makeEnv(q, { site: undefined })), ['sampleday', 'Sample Day', 'SDWR'], 'a route with no site still has the saved names');
});
