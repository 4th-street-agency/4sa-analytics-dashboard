// Who may change what in the dashboard. Every permission rule lives here, so loosening one is a one-line change.
// Everyone who can sign in can see everything; these rules only gate changes.

/**
 * True when this signed-in email may create, edit and delete funnels: everyone who can sign in, with no roles.
 * The email has already passed the allowlist (sessionEmail),
 * so a rule here could only narrow who may write; keep any future rule in this one function.
 */
export function canEditFunnels(email: string): boolean {
  return email.trim().length > 0;
}

/** True when this signed-in email may remove a lead from the figures and restore it: everyone who can sign in. */
export function canRemoveLeads(email: string): boolean {
  return email.trim().length > 0;
}

/** True when this signed-in email may add, edit, pause, delete and run target prompts, and change what they look for. */
export function canEditPrompts(email: string): boolean {
  return email.trim().length > 0;
}

/** True when this signed-in email may add, edit, schedule and dismiss suggestions, and push their briefs to Notion. */
export function canEditSuggestions(email: string): boolean {
  return email.trim().length > 0;
}

/** True when this signed-in email may change keyword targets and run keyword research: everyone who can sign in. */
export function canEditKeywords(email: string): boolean {
  return email.trim().length > 0;
}

/** Competitors share the keyword rule: whoever may change keyword targets may change the competitor list. */
export const canEditCompetitors = canEditKeywords;

/**
 * True when this signed-in email may create and revoke agent keys (Settings > Connections, Agent access): everyone who
 * can sign in, the same rule as the company settings (Your site, under canEditPrompts). The client has the same access
 * as the team, so there is no team-only rule here.
 */
export function canManageAgentKeys(email: string): boolean {
  return email.trim().length > 0;
}

/** True when this signed-in email may create, edit, start, stop, delete and decide A/B tests: everyone who can sign in. */
export function canEditAbTests(email: string): boolean {
  return email.trim().length > 0;
}

/** True when this signed-in email may approve pages on the review board and move its cards between lanes: everyone who
 * can sign in. */
export function canApproveReview(email: string): boolean {
  return email.trim().length > 0;
}
