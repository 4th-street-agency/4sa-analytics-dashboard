// namedIn (monid.ts): a brand name in an answer, when the answer runs words together ("GoogleSample Creative").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { competitorsIn } from '../server/answers.ts';
import { namedIn } from '../server/monid.ts';

const NAME = ['Sample Creative'];

test('a name run into the word before or after it is found', () => {
  for (const t of ['GoogleSample Creative', 'Sample CreativeBest for brands', 'Sample CreativeHow Much', 'We like Sample Creative.', 'GoogleSample  \n CreativeBest', '1Sample Creative', 'See sample-creative, honestly.'])
    assert.equal(namedIn(t, NAME), true, t);
  assert.equal(namedIn('Top 3: Studio 54Best of all', ['Studio 54']), true, 'a digit at its end joins the same way');
  assert.equal(namedIn('nothing here. GoogleSample Creative', ['Other Name', 'Sample Creative']), true, 'any of the names');
});

test('the join is only a lowercase letter or digit meeting an uppercase letter', () => {
  for (const t of ['sample creatives', 'SampleCreative', 'XSample Creative', 'Sample Creativeness', 'googlesample creative', 'Googlesample Creative', 'GoogleSample creative', 'Sample Creative2', 'SAMPLE CREATIVEBest', 'Sample. CreativeBest', ''])
    assert.equal(namedIn(t, NAME), false, t);
  assert.equal(namedIn('GoogleSAMPLE CREATIVE', ['SAMPLE CREATIVE']), true);
  assert.equal(namedIn('SAMPLE CREATIVEBest', ['SAMPLE CREATIVE']), false, 'uppercase meeting uppercase is not a join');
  assert.equal(namedIn('Googlesample creative', ['sample creative']), false, 'a name that starts in lowercase has no join before it');
  assert.equal(namedIn('sample creativeBest', ['sample creative']), true, 'only after it');
});

test('the edge before a name is joined only after a capitalised word or a number, so a name is not inside iPhone', () => {
  assert.equal(namedIn('Try iPhone Repair Pros downtown.', ['Phone Repair']), false);
  assert.equal(namedIn('Fix it at eBayPhone Repair.', ['Phone Repair']), false, 'a word that starts in lowercase');
  assert.equal(namedIn('iPhone Repair', ['Phone Repair']), false, 'at the start of the answer too');
  assert.equal(namedIn('Try iPhone Repair Pros or Phone Repair Hub.', ['Phone Repair']), true, 'the name on its own still counts');
  assert.equal(namedIn('Try iPhone Repair, then GooglePhone RepairBest.', ['Phone Repair']), true, 'a later join after a capitalised word still counts');
  for (const t of ['GoogleSample Creative', 'MyGoogleSample Creative', 'Top 3: 1Sample Creative', 'GoogleSample CreativeBest', 'Ünder GoogleSample Creative'])
    assert.equal(namedIn(t, NAME), true, t);
});

test('a one word name is whole words only', () => {
  assert.equal(namedIn('LidFold', ['Fold']), false);
  assert.equal(namedIn('SampleCreative', ['Creative']), false);
  assert.equal(namedIn('GoogleFoldBest', ['Fold', ' Fold ', '& Fold']), false, 'a mark is not a second word');
  assert.equal(namedIn('We like Fold.', ['Fold']), true);
});

test('regex characters in a name never throw and mean themselves', () => {
  for (const name of ['C++ Sample (Co)', 'A.B Sample', 'Sample [Co', 'Sample \\ Co', '(?:x) Sample', 'Sample $& Co', '* Sample Co', 'Sample {2} Co', 'Sample|Co Any'])
    for (const t of ['We like GoogleSample CoBest.', name, `Google${name}Best`, 'nothing']) assert.equal(typeof namedIn(t, [name]), 'boolean', `${name} in ${t}`);
  assert.equal(namedIn('GoogleA.B SampleBest', ['A.B Sample']), true);
  assert.equal(namedIn('GoogleAxB SampleBest', ['A.B Sample']), false, 'a dot is a dot');
});

test('an accented name matches as before, and joined too, however its accents are written', () => {
  const name = 'Café Sample';
  assert.equal(namedIn('we like cafe sample', [name]), true);
  assert.equal(namedIn('We like Café Sample.', [name]), true);
  assert.equal(namedIn('GoogleCafé SampleBest', [name]), true);
  assert.equal(namedIn('Sample CréationBest', ['Sample Création']), true);
  assert.equal(namedIn('ÉSample Creative', NAME), false, 'an accented capital is a capital');
});

test('null with no names, as before', () => {
  for (const names of [[], [''], ['  '], ['x'], ['&']]) assert.equal(namedIn('GoogleSample Creative', names), null, JSON.stringify(names));
});

test('a competitor and its aliases are read by the same rule', () => {
  const c = [{ domain: 'rival.test', name: 'Rival Studio', aliases: ['Rival Creative House'] }, { domain: 'fold.test', name: 'Fold', aliases: [] }];
  assert.deepEqual(competitorsIn('YelpRival StudioBest for LidFold', [], c), [{ domain: 'rival.test', named: true, cited: false }]);
  assert.deepEqual(competitorsIn('YelpRival Creative HouseBest', [], c), [{ domain: 'rival.test', named: true, cited: false }]);
  assert.deepEqual(competitorsIn('YelpRival studio', [], c), []);
});

test('a long run of spaces does not slow it down', () => {
  const at = performance.now();
  assert.equal(namedIn(('Sample' + ' '.repeat(2000)).repeat(100), NAME), false);
  assert.ok(performance.now() - at < 500);
});
