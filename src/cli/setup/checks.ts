import { POSTHOG_APP_HOSTS, type PostHogHost } from "./config.js";

export type FetchImpl = typeof fetch;

export interface CheckResult {
  ok: boolean;
  /** Set when the check could not run (reported as SKIP, not FAIL). */
  skipped?: boolean;
  detail: string;
}

export const RESEND_SENDING_ONLY_DETAIL =
  "Resend key is sending-only; domain check needs a full-access key. Verify the domain in the Resend dashboard.";

export interface BuiltRequest {
  url: string;
  init: { method: string; headers: Record<string, string>; body?: string };
}

const HOGQL = "SELECT count() FROM events WHERE timestamp > now() - INTERVAL 1 DAY";

export function buildPostHogQuery(args: {
  host: PostHogHost;
  projectId: string;
  personalApiKey: string;
}): BuiltRequest {
  return {
    url: `${POSTHOG_APP_HOSTS[args.host]}/api/projects/${encodeURIComponent(args.projectId)}/query/`,
    init: {
      method: "POST",
      headers: {
        Authorization: `Bearer ${args.personalApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query: { kind: "HogQLQuery", query: HOGQL } }),
    },
  };
}

export function buildResendDomainsRequest(apiKey: string): BuiltRequest {
  return {
    url: "https://api.resend.com/domains",
    init: { method: "GET", headers: { Authorization: `Bearer ${apiKey}` } },
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

export async function checkPostHog(
  args: { host: PostHogHost; projectId: string; personalApiKey: string },
  fetchImpl: FetchImpl = globalThis.fetch,
): Promise<CheckResult> {
  const req = buildPostHogQuery(args);
  let res: Response;
  try {
    res = await fetchImpl(req.url, req.init);
  } catch {
    return { ok: false, detail: "Network error reaching PostHog." };
  }
  if (res.status !== 200) {
    const hint = res.status === 401 || res.status === 403 ? "check the personal API key and its read-only query scope" : "check the project id and host";
    return { ok: false, detail: `PostHog returned HTTP ${res.status}; ${hint}.` };
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { ok: false, detail: "PostHog returned HTTP 200 but the body was not JSON." };
  }
  const results = isRecord(body) ? body["results"] : undefined;
  const row = Array.isArray(results) ? results[0] : undefined;
  const count = Array.isArray(row) ? row[0] : undefined;
  if (typeof count !== "number") {
    return { ok: false, detail: "PostHog returned HTTP 200 but no numeric count in results." };
  }
  return { ok: true, detail: `Query ok, ${count} events in the last 24h.` };
}

export async function checkResend(
  args: { senderEmail: string; apiKey: string },
  fetchImpl: FetchImpl = globalThis.fetch,
): Promise<CheckResult> {
  const domain = args.senderEmail.split("@")[1]?.toLowerCase() ?? "";
  const req = buildResendDomainsRequest(args.apiKey);
  let res: Response;
  try {
    res = await fetchImpl(req.url, req.init);
  } catch {
    return { ok: false, detail: "Network error reaching Resend." };
  }
  // Sending-only keys cannot list domains, so the check cannot run with them.
  if (res.status === 401 || res.status === 403) {
    return { ok: false, skipped: true, detail: RESEND_SENDING_ONLY_DETAIL };
  }
  if (res.status !== 200) {
    return { ok: false, detail: `Resend returned HTTP ${res.status}; check the API key.` };
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { ok: false, detail: "Resend returned HTTP 200 but the body was not JSON." };
  }
  const data = isRecord(body) && Array.isArray(body["data"]) ? (body["data"] as unknown[]) : [];
  for (const item of data) {
    if (!isRecord(item)) continue;
    const name = item["name"];
    if (typeof name === "string" && name.toLowerCase() === domain) {
      const status = String(item["status"] ?? "unknown");
      return status === "verified"
        ? { ok: true, detail: `Domain ${domain} is verified.` }
        : { ok: false, detail: `Domain ${domain} status is ${status}.` };
    }
  }
  return { ok: false, detail: `Domain ${domain} not found in this account.` };
}
