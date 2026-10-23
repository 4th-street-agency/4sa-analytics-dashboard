// Who may change what in the dashboard. Every permission rule lives here, so changing one is a one-line change.
// Everyone who can sign in can see everything; these rules only gate changes.

/**
 * True when this signed-in email may create, edit and delete funnels. Today: everyone who can sign in.
 * The email has already passed the allowlist (sessionEmail), so returning false here would only narrow who may write.
 */
export function canEditFunnels(email: string): boolean {
  return email.trim().length > 0;
}
