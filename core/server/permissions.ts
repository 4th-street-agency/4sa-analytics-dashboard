// Who may change what in the dashboard. Every permission rule lives here, so loosening one is a one-line change.
// Everyone who can sign in can see everything; these rules only gate changes.

/**
 * True when this signed-in email may create, edit and delete funnels: everyone who can sign in. The client has the
 * same access as the 4th Street team (Isaac, 2026-10-23). The email has already passed the allowlist (sessionEmail),
 * so a rule here could only narrow who may write; keep any future rule in this one function.
 */
export function canEditFunnels(email: string): boolean {
  return email.trim().length > 0;
}
