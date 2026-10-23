// Who may change what in the dashboard. Every permission rule lives here, so loosening one is a one-line change.
// Everyone who can sign in can see everything; these rules only gate changes.

/** People with an address at this domain are the 4th Street team. */
export const TEAM_DOMAIN = '4thstreetagency.com';

/**
 * True when this signed-in email may create, edit and delete funnels. Today: the 4th Street team only.
 * To let anyone who can sign in edit funnels, make this return true.
 * The email has already passed the allowlist (sessionEmail), so this only narrows who may write.
 */
export function canEditFunnels(email: string): boolean {
  return email.trim().toLowerCase().endsWith('@' + TEAM_DOMAIN);
}
