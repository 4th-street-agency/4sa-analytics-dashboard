import { normalizeAllowlist } from "../../core/allowlist.js";
import { ENV, type EnvName } from "../env-names.js";

/** The two accepted PostHog ingest hosts. No default; the caller must choose one. */
export type PostHogHost = "https://us.i.posthog.com" | "https://eu.i.posthog.com";
export type VercelTarget = "preview" | "production";

export interface SetupConfig {
  projectId: string;
  host: PostHogHost;
  /** Empty only in a dry run. */
  posthogPersonalApiKey: string;
  /** Empty only in a dry run. */
  resendApiKey: string;
  senderName: string;
  senderEmail: string;
  allowlist: string[];
  /** Required for real writes; only a dry run may omit it. */
  vercelProject?: string;
  vercelTarget: VercelTarget;
  writeSecretsFile: boolean;
  clientSlug: string;
}

/** Raw, unvalidated values from prompts or flags. */
export interface RawSetupInput {
  projectId?: string;
  host?: string;
  posthogPersonalApiKey?: string;
  resendApiKey?: string;
  senderName?: string;
  senderEmail?: string;
  allowlist?: string;
  vercelProject?: string;
  vercelTarget?: string;
  writeSecretsFile?: boolean;
  clientSlug?: string;
}

export type ParseResult =
  | { ok: true; config: SetupConfig }
  | { ok: false; errors: string[] };

/** Ingest host to the matching app host (used for the HogQL query API). */
export const POSTHOG_APP_HOSTS: Record<PostHogHost, string> = {
  "https://us.i.posthog.com": "https://us.posthog.com",
  "https://eu.i.posthog.com": "https://eu.posthog.com",
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SLUG_RE = /^[a-z0-9-]+$/;
const PROJECT_ID_RE = /^[A-Za-z0-9_-]+$/;

export function isEmail(value: string): boolean {
  return EMAIL_RE.test(value);
}

/** Accepts exactly one of the two ingest hosts. No trimming, shorthand, trailing slash or http. */
export function normalizeHost(raw: string): PostHogHost | null {
  return Object.prototype.hasOwnProperty.call(POSTHOG_APP_HOSTS, raw) ? (raw as PostHogHost) : null;
}

export function parseSetupInput(input: RawSetupInput, opts: { dryRun?: boolean } = {}): ParseResult {
  const errors: string[] = [];
  const projectId = (input.projectId ?? "").trim();
  if (!projectId) errors.push("PostHog project id is required.");
  else if (!PROJECT_ID_RE.test(projectId)) errors.push("PostHog project id may only contain letters, digits, dash and underscore.");

  const host = normalizeHost(input.host ?? "");
  if (!host) errors.push("PostHog host is required and must be exactly https://us.i.posthog.com or https://eu.i.posthog.com.");

  // A dry run makes no calls and writes nothing, so it needs no secrets.
  const posthogPersonalApiKey = (input.posthogPersonalApiKey ?? "").trim();
  if (!posthogPersonalApiKey && !opts.dryRun) errors.push(`${ENV.POSTHOG_PERSONAL_API_KEY} is required.`);
  const resendApiKey = (input.resendApiKey ?? "").trim();
  if (!resendApiKey && !opts.dryRun) errors.push(`${ENV.RESEND_API_KEY} is required.`);

  const senderName = (input.senderName ?? "").trim();
  if (!senderName) errors.push("Sender name is required.");

  const senderEmail = (input.senderEmail ?? "").trim();
  if (!isEmail(senderEmail)) errors.push("Sender address must be a valid email address.");

  const allow = normalizeAllowlist(input.allowlist ?? "");
  if (allow.errors.length > 0) errors.push(...allow.errors.map((e) => `Allowlist: ${e}`));
  else if (allow.entries.length === 0) errors.push("Allowlist needs at least one domain or address.");

  const vercelProject = (input.vercelProject ?? "").trim();
  if (!vercelProject && !opts.dryRun) errors.push("Vercel project name is required (--vercel-project).");

  const target = (input.vercelTarget ?? "preview").trim().toLowerCase();
  if (target !== "preview" && target !== "production") errors.push("Vercel target must be 'preview' or 'production'.");

  const writeSecretsFile = input.writeSecretsFile ?? false;
  const clientSlug = (input.clientSlug ?? "").trim();
  if (writeSecretsFile && !SLUG_RE.test(clientSlug)) {
    errors.push("Client slug must match /^[a-z0-9-]+$/ (lowercase letters, digits, dashes).");
  } else if (clientSlug && !SLUG_RE.test(clientSlug)) {
    errors.push("Client slug must match /^[a-z0-9-]+$/ (lowercase letters, digits, dashes).");
  }

  if (errors.length > 0 || !host) return { ok: false, errors };
  return {
    ok: true,
    config: {
      projectId,
      host,
      posthogPersonalApiKey,
      resendApiKey,
      senderName,
      senderEmail,
      allowlist: allow.entries,
      vercelProject: vercelProject || undefined,
      vercelTarget: target as VercelTarget,
      writeSecretsFile,
      clientSlug,
    },
  };
}

/** Values keyed by env name, exactly as written to Vercel and the secrets file. */
export function buildEnvValues(config: SetupConfig): Record<EnvName, string> {
  return {
    [ENV.POSTHOG_PROJECT_ID]: config.projectId,
    [ENV.POSTHOG_HOST]: config.host,
    [ENV.POSTHOG_APP_HOST]: POSTHOG_APP_HOSTS[config.host],
    [ENV.POSTHOG_PERSONAL_API_KEY]: config.posthogPersonalApiKey,
    [ENV.RESEND_API_KEY]: config.resendApiKey,
    [ENV.ADMIN_EMAIL_FROM]: config.senderEmail,
    [ENV.ADMIN_EMAIL_FROM_NAME]: config.senderName,
    [ENV.ADMIN_ALLOWLIST]: config.allowlist.join(","),
  };
}
