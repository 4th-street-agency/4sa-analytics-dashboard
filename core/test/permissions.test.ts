// Every permission rule lives in permissions.ts. The modules that used to hold their own copy export the same function.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as permissions from '../server/permissions.ts';
import { canEditCompetitors as fromCompetitors } from '../server/competitors.ts';
import { canEditSuggestions as fromGaps } from '../server/gaps.ts';
import { canEditKeywords as fromKeywords } from '../server/keywords.ts';

test('suggestions, keywords and competitors: everyone signed in may change them, and the rule is the one in permissions.ts', () => {
  for (const rule of [permissions.canEditSuggestions, permissions.canEditKeywords, permissions.canEditCompetitors]) {
    assert.equal(rule('person@sample.test'), true);
    assert.equal(rule('   '), false);
  }
  assert.equal(permissions.canEditCompetitors, permissions.canEditKeywords, 'competitors share the keyword rule');
  assert.equal(fromGaps, permissions.canEditSuggestions);
  assert.equal(fromKeywords, permissions.canEditKeywords);
  assert.equal(fromCompetitors, permissions.canEditKeywords);
});

test('approving on the review board: everyone signed in may, the rule is in permissions.ts', () => {
  assert.equal(permissions.canApproveReview('person@sample.test'), true);
  assert.equal(permissions.canApproveReview('  '), false);
});
