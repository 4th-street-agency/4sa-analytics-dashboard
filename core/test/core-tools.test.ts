// The core tool list helper: a site's own extra tools are fine, a missing core tool is named.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORE_TOOLS, coreToolProblems } from './core-tools.mjs';

test('there are 56 core tools, none twice', () => {
  assert.equal(CORE_TOOLS.length, 56);
  assert.equal(new Set(CORE_TOOLS).size, 56);
});

test('the 56 plus 2 of a site\'s own pass', () => {
  assert.deepEqual(coreToolProblems([...CORE_TOOLS, 'lead_service_a', 'lead_service_b']), { missing: [], twice: [] });
});

test('a list missing one core name fails naming it, and a repeated name is named', () => {
  assert.deepEqual(coreToolProblems(CORE_TOOLS.filter(n => n !== 'get_war_room')), { missing: ['get_war_room'], twice: [] });
  assert.deepEqual(coreToolProblems([...CORE_TOOLS, 'get_client']), { missing: [], twice: ['get_client'] });
});
