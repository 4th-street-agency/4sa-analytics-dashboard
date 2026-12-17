// Every handler, for mounting in Astro or Vercel routes. See core/server/README.md.
export { collect } from './collect.ts';
export { login, verify, logout, me } from './auth.ts';
export { data } from './data.ts';
export { funnels } from './funnels.ts';
export { cron } from './jobs.ts';
export { leads } from './leads.ts';
// Not a handler: the site's own form route calls it after the inbox and CRM delivery (INSTALL.md, "Form entries").
export { saveLeadEntry } from './lead-entries.ts';
export type { EntryStatus, LeadEntryInput, SaveReason } from './lead-entries.ts';
export { canEditFunnels, canEditPrompts, canRemoveLeads } from './permissions.ts';
export { prompts } from './prompts.ts';
// The catch-all for /admin/api/*: every route in router.ts ROUTES, the cron and the rollup routes among them.
export { handle } from './router.ts';
export { status } from './status.ts';
export type { Env, Query, SiteConfig } from './shared.ts';
