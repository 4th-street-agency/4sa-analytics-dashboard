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
