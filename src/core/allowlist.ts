// Core owns the allowlist rule. Entries are "@domain.tld" or "local@domain.tld".

const HOST_LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
const LOCAL_PART = /^[a-z0-9._%+'-]+$/;

function isValidHostname(host: string): boolean {
  const labels = host.split(".");
  if (labels.length < 2) return false;
  if (!labels.every((l) => HOST_LABEL.test(l))) return false;
  const tld = labels[labels.length - 1] ?? "";
  return /^[a-z]{2,}$/.test(tld);
}

function isValidLocal(local: string): boolean {
  return (
    LOCAL_PART.test(local) && !local.startsWith(".") && !local.endsWith(".") && !local.includes("..")
  );
}

/** Splits an email into parts when syntactically valid, else null. Input must be lowercase. */
function parseEmail(email: string): { local: string; domain: string } | null {
  const parts = email.split("@");
  if (parts.length !== 2) return null;
  const [local, domain] = parts;
  if (local === undefined || domain === undefined) return null;
  if (!isValidLocal(local) || !isValidHostname(domain)) return null;
  return { local, domain };
}

export function normalizeAllowlist(raw: string): { entries: string[]; errors: string[] } {
  const entries: string[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();

  for (const token of raw.split(/[,;\s]+/)) {
    const entry = token.trim().toLowerCase();
    if (entry === "") continue;

    let valid = false;
    if (entry.startsWith("@")) {
      valid = isValidHostname(entry.slice(1));
    } else {
      valid = parseEmail(entry) !== null;
    }

    if (!valid) {
      errors.push(`Invalid allowlist entry: ${token.trim()}`);
      continue;
    }
    if (!seen.has(entry)) {
      seen.add(entry);
      entries.push(entry);
    }
  }
  return { entries, errors };
}

export function isAllowed(email: string, entries: readonly string[]): boolean {
  if (typeof email !== "string") return false;
  const parsed = parseEmail(email.trim().toLowerCase());
  if (parsed === null) return false;
  const address = `${parsed.local}@${parsed.domain}`;

  for (const rawEntry of entries) {
    if (typeof rawEntry !== "string") continue;
    const entry = rawEntry.trim().toLowerCase();
    if (entry.startsWith("@")) {
      if (entry.slice(1) === parsed.domain) return true;
    } else if (entry === address) {
      return true;
    }
  }
  return false;
}
