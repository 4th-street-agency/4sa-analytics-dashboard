// Agent keys: what GET /admin/api/agent-keys answers, as Settings, Connections receives it in ctx.x. Used by smoke.mjs
// (shapes, and its Agent access block) and by checks/agent-keys.mjs (the mock API). Neutral names only. The prefixes
// are made up and match no real key.
const T = '2026-10-21T17:00:00.000Z';
export const HOSTILE = '<img src=x onerror="alert(1)"> A very long agent name that has to wrap on a phone screen';

export const keyRow = (id, label, scope, o = {}) => ({
  id, label, scope, prefix: 'ak_' + String(id).padStart(2, '0') + 'Fx7Qm9', createdAt: T, createdBy: 'owner@sample.test', lastUsedAt: null, revokedAt: null, ...o
});

/** none: no keys and no master key. master: ANALYTICS_MCP_KEY only. list: two live keys, one revoked, and the master key. */
export function keysAnswer(state) {
  if (state === 'master') return { ok: true, master: true, keys: [] };
  if (state === 'list') return { ok: true, master: true, keys: [
    keyRow(3, 'Laptop agent', 'full', { lastUsedAt: new Date(Date.now() - 3 * 3600e3).toISOString() }),
    keyRow(2, HOSTILE, 'read'),
    keyRow(1, 'Old agent', 'full', { revokedAt: T, lastUsedAt: T })
  ] };
  return { ok: true, master: false, keys: [] };
}

export function shapes() {
  const at = (x, err) => ({ group: 'settings', page: 'connections', x, ...(err ? { err } : {}) });
  return [
    ['agent keys: none', at(keysAnswer('none'))],
    ['agent keys: master key only', at(keysAnswer('master'))],
    ['agent keys: a list with a revoked key', at(keysAnswer('list'))],
    ['agent keys: failed read', at(null)],
    ['agent keys: before the migration', at(null, 503)]
  ];
}
