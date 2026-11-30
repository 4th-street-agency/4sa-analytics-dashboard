// The optional modules: each outside service the dashboard can use, on the client's own account and key. A feature is
// off, with a locked card that names its setting, until its key is set. Settings are read by name; no value ever
// leaves this file.
// MONID_API_KEY is the default route for DataForSEO, Firecrawl and embeddings (and the tone of answers, which rides on
// embeddings): with it set they are on through Monid (via-monid.ts). Their own keys are optional overrides: when set,
// the direct route wins.
//   route(env, id)            'direct' when the module's own settings are set, else 'monid' for the modules Monid can
//                             run when MONID_API_KEY is set, else null (off)
//   configured(env, id)       true when the module has a route (PageSpeed is always on: it works without a key)
//   ready(q, env, id)         configured, and for Google also a stored grant (Connect Search Console has been done)
//   MODULES                   what each module is called, its settings and what it turns on, for Settings > Connections
//   moduleStatus(env, q)      one row per module for /admin/api/status: { key, name, ok, configured, set, settings, uses, detail },
//                             and for Google also { connected, property, account, lastSyncAt, fix, reconnect, properties, siteFromHost } so Settings can show
//                             and change the Search Console connection (fix: google.ts fixOf, the link that turns the API on)
// A module's last failure shows on its row: a_google.error, a_notion.error, or the error of the job that uses it
// (JOB_OF below), so a key that is set but wrong never reads as fine. The Monid row also carries the last failure of keyword
// data and of the site's weekly crawl while they run through Monid, since Connections does not list those two. Every error
// on a row reads in the pages' words (shared.ts ourNames), however an older version stored it.
import { activeKeys } from './agent-keys.ts';
import { timezone } from './data.ts';
import { fixOf, needsConnect, visibleOf } from './google.ts';
import { ourNames, type Env, type Query, type Row } from './shared.ts';

export type ModuleId = 'monid' | 'google' | 'dataforseo' | 'firecrawl' | 'pagespeed' | 'notion' | 'embeddings' | 'mcp';

export interface Module {
  id: ModuleId;
  name: string;
  /** The settings by name. Google and keyword data need all of them; embeddings needs either one. */
  env: string[];
  optional: true;
  /** One plain sentence: what setting the key turns on. */
  uses: string;
}

export const MODULES: Module[] = [
  { id: 'monid', name: 'Monid', env: ['MONID_API_KEY'], optional: true,
    uses: 'Checks target prompts in AI answers and the AI visibility part of the AI audit. It also runs keyword data, the crawls, embeddings and the tone of answers when their own keys are not set, and measures page speed when Google is limiting it.' },
  { id: 'google', name: 'Google Search Console', env: ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET'], optional: true,
    uses: 'Connects Search Console, for the Search Console page, ranking suggestions and the search part of the visibility score.' },
  { id: 'dataforseo', name: 'Keyword data', env: ['DATAFORSEO_LOGIN', 'DATAFORSEO_PASSWORD'], optional: true,
    uses: 'Adds keyword volume and difficulty, competitor keywords and domain authority.' },
  { id: 'firecrawl', name: 'Site crawl', env: ['FIRECRAWL_API_KEY'], optional: true,
    uses: 'Crawls the site for the weekly site health check and the AI audit.' },
  { id: 'pagespeed', name: 'PageSpeed Insights', env: ['PAGESPEED_API_KEY'], optional: true,
    uses: 'Scores page speed in site health and the AI audit.' },
  { id: 'notion', name: 'Notion', env: ['NOTION_TOKEN'], optional: true,
    uses: 'Pushes briefs into the team\'s Notion database and reads their status back.' },
  { id: 'embeddings', name: 'Embeddings', env: ['OPENAI_API_KEY', 'GEMINI_API_KEY'], optional: true,
    uses: 'Indexes the site\'s own pages so briefs can see what it already covers, and reads the tone of AI answers.' },
  { id: 'mcp', name: 'Agent access', env: ['ANALYTICS_MCP_KEY'], optional: true,
    uses: 'Lets coding agents read and work this site\'s suggestions at /admin/api/mcp, with an agent key from Settings, Connections, or ANALYTICS_MCP_KEY.' }
];

const has = (env: Env, name: string) => !!String(env[name] ?? '').trim();
const anyOf = (id: ModuleId) => id === 'embeddings';
const moduleOf = (id: ModuleId) => MODULES.find(m => m.id === id)!;
/** Whether the module's settings are present: all of them, or for embeddings either one. */
const settingsSet = (env: Env, m: Module) => anyOf(m.id) ? m.env.some(n => has(env, n)) : m.env.every(n => has(env, n));
/** The modules Monid can run when their own keys are not set. */
export const VIA_MONID: readonly ModuleId[] = ['dataforseo', 'firecrawl', 'embeddings'];

export type Route = 'direct' | 'monid' | null;
export function route(env: Env, id: ModuleId): Route {
  if (settingsSet(env, moduleOf(id))) return 'direct';
  return VIA_MONID.includes(id) && has(env, 'MONID_API_KEY') ? 'monid' : null;
}

export function configured(env: Env, id: ModuleId): boolean {
  if (id === 'pagespeed') return true;
  return route(env, id) !== null;
}

// Postgres "undefined table": the code runs before the migration that adds the rollup tables.
const missingTable = (err: unknown) => !!err && typeof err === 'object' && (err as { code?: string }).code === '42P01';

async function googleRow(q: Query): Promise<Row | null> {
  return (await q(`SELECT property, grant_sealed IS NOT NULL AS granted, granted_by, error FROM a_google WHERE id = 1`, []))[0] || null;
}

export async function ready(q: Query, env: Env, id: ModuleId): Promise<boolean> {
  if (!configured(env, id)) return false;
  if (id !== 'google') return true;
  try { return !!(await googleRow(q))?.granted; } catch (err) { if (missingTable(err)) return false; throw err; }
}

/** The jobs whose last error belongs on a module's row. dataforseo has no job; its client records failures under its own id. */
const JOB_OF: Partial<Record<ModuleId, string[]>> = {
  google: ['gsc-sync'], dataforseo: ['dataforseo'], firecrawl: ['health', 'audit'], notion: ['notion-watch'], embeddings: ['content-index']
};
/** What the Monid row says failed: keyword data, and the site's own weekly crawl. An audit can crawl an outside domain, so not it. */
const MONID_JOB_OF = { dataforseo: 'dataforseo', firecrawl: 'health' } as const;

export interface ModuleRow {
  key: ModuleId; name: string; ok: boolean; configured: boolean;
  /** Whether its settings are present, even when the module is not usable yet (Google before Connect). */
  set: boolean;
  /** The setting names as one phrase, for "Optional ..." or "Uses ...". */
  settings: string;
  uses: string;
  detail: string;
  /** Google only: whether a grant is stored, the property it reads, who connected it, the last good sync, and the fix
   *  for an error that has one. */
  connected?: boolean; property?: string | null; account?: string | null; lastSyncAt?: string | null; fix?: { text: string; url: string } | null; reconnect?: boolean;
  /** Google only: the properties to pick from when none is Your site, and whether Your site is still only the request host. */
  properties?: string[]; siteFromHost?: boolean;
  /** Agent access only: unrevoked agent keys (agent-keys.ts), null before the migration that adds them. */
  keys?: number | null;
}

const MIGRATE = 'Run the database migration (INSTALL.md step 3) to use this.';
const when = (v: unknown, tz: string) => new Date(v as string).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: tz });

export async function moduleStatus(env: Env, q: Query): Promise<ModuleRow[]> {
  let migrated = true;
  const safe = <T>(p: Promise<T>, empty: T): Promise<T> => p.catch(err => { if (missingTable(err)) { migrated = false; return empty; } throw err; });
  const [google, notion, jobs, mcp, synced, siteSaved, agentKeys] = await Promise.all([
    safe(googleRow(q), null),
    safe(q(`SELECT database_title, error FROM a_notion WHERE id = 1`, []).then(r => r[0] || null), null),
    safe(q(`SELECT id, error FROM a_jobs WHERE error IS NOT NULL`, []), [] as Row[]),
    safe(q(`SELECT max(called_at) AS last FROM a_mcp_calls`, []).then(r => r[0] || null), null),
    safe(q(`SELECT last_ok_at FROM a_jobs WHERE id = 'gsc-sync'`, []).then(r => r[0]?.last_ok_at ?? null), null),
    safe(q(`SELECT domain FROM a_prompt_settings WHERE id = 1`, []).then(r => !!String(r[0]?.domain || '').trim()), false),
    // Unrevoked agent keys (agent-keys.ts), null before the migration that adds them. Not part of "migrated": a site that
    // has not run that one yet keeps every other row as it was.
    activeKeys(q).catch(() => null)
  ]);
  const errorOf = (job: string) => { const e = jobs.find(r => r.id === job)?.error; return e ? ourNames(String(e)) : undefined; };
  const jobError = (id: ModuleId) => (JOB_OF[id] || []).map(errorOf).find(Boolean);
  const monid = has(env, 'MONID_API_KEY');
  return MODULES.map(m => {
    const set = settingsSet(env, m), own = m.env.join(anyOf(m.id) ? ' or ' : ' and ');
    // Keyword data and Site crawl name only MONID_API_KEY (their own keys still work and are not documented). Embeddings
    // name MONID_API_KEY first while it is off, and its own keys as the optional override once Monid runs it.
    const settings = m.id === 'dataforseo' || m.id === 'firecrawl' ? 'MONID_API_KEY' : VIA_MONID.includes(m.id) && !set && !monid ? `MONID_API_KEY, or ${own}` : own;
    const base = { key: m.id, name: m.name, set, settings, uses: m.uses };
    const off = (detail = `Off. ${m.uses}`): ModuleRow => ({ ...base, ok: false, configured: false, detail });
    const on = (detail: string, err?: string | null): ModuleRow => ({ ...base, ok: !err, configured: true, detail: err ? String(err) : detail });
    if (VIA_MONID.includes(m.id) && route(env, m.id) === 'monid') return on('Uses Monid.', jobError(m.id));
    switch (m.id) {
      case 'monid': {
        // Keyword data and Site crawl have no row of their own on Connections, so what failed last in either is said here, after
        // the row's own state. One on the site's own keys does not run through Monid, so it is not said.
        if (!set) return off();
        const failed = (['dataforseo', 'firecrawl'] as const).filter(id => route(env, id) === 'monid').flatMap(id => {
          const err = String(errorOf(MONID_JOB_OF[id]) || '').trim().replace(/\.$/, ''), name = moduleOf(id).name;
          return err ? [`${new RegExp(`^(the )?${name}\\b`, 'i').test(err) ? err : `${name}: ${err}`}.`] : [];
        });
        return { ...on(['Set.', ...failed].join(' ')), ok: !failed.length };
      }
      case 'pagespeed':
        return on((set ? 'Uses the site\'s own key.' : 'Without a key, at low volume.') + (monid ? ' Falls back to Monid when Google is limiting it.' : ''), jobError('pagespeed'));
      case 'google': {
        if (!set) return off();
        if (!migrated) return off(MIGRATE);
        const err = (google?.error as string) || (google?.granted ? jobError('google') : undefined) || null;
        const extra = { connected: !!google?.granted, property: google?.property ? String(google.property) : null, account: google?.granted_by ? String(google.granted_by) : null,
          lastSyncAt: synced ? new Date(synced as string).toISOString() : null, fix: fixOf(err), reconnect: needsConnect(err), properties: visibleOf(err),
          siteFromHost: !siteSaved && !String(env.site?.domain || '').trim() };
        if (!google?.granted) return { ...off(err || 'The settings are in. Connect Search Console here or on Content, Search Console.'), ...extra };
        const who = google.granted_by ? ` Connected by ${String(google.granted_by)}.` : '';
        return { ...on(`${google.property ? `Reads ${String(google.property)}.` : 'Connected, with no property picked yet.'}${who}`, err), ...extra };
      }
      case 'notion':
        if (!set) return off();
        return on(!migrated ? MIGRATE : notion?.database_title ? `Briefs go to ${String(notion.database_title)}.` : 'Set. Pick the database on Content, Suggestions.',
          (notion?.error as string) || jobError('notion'));
      case 'embeddings':
        if (!set) return off();
        return on(has(env, 'OPENAI_API_KEY') ? 'Uses OpenAI.' : 'Uses Gemini.', jobError('embeddings'));
      case 'mcp': {
        // On with ANALYTICS_MCP_KEY (32 characters or more, as mcp.ts KEY_MIN) or with any unrevoked agent key.
        const keys = agentKeys ?? 0, master = set && String(env.ANALYTICS_MCP_KEY ?? '').trim().length >= 32;
        const extra = { keys: agentKeys };
        if (!master && !keys) {
          // A short key: the endpoint answers 503, so the row says why instead of reading as on.
          if (set) return { ...off('Off: ANALYTICS_MCP_KEY must be at least 32 characters. Set a long random value, or create an agent key in Settings, Connections.'), ...extra };
          return { ...off(), ...extra };
        }
        const last = mcp?.last ? `Last agent call ${when(mcp.last, timezone(env))}.` : 'No agent has called yet.';
        const how = keys ? `${keys} agent ${keys === 1 ? 'key' : 'keys'}${master ? ' and ANALYTICS_MCP_KEY' : ''}.` : 'Set.';
        return { ...on(`${how} ${last}`), ...extra };
      }
      default:
        if (!set) return off();
        return on('Set.', jobError(m.id));
    }
  });
}
