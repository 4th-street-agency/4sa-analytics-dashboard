import { normalizeAllowlist } from "../../core/allowlist.js";
import { ENV, type EnvName } from "../env-names.js";

export type PostHogRegion = "us" | "eu";
export type VercelTarget = "preview" | "production";

export interface SetupConfig {
  projectId: string;
  host: PostHogRegion;
  posthogPersonalApiKey: string;
  resendApiKey: string;
  senderName: string;
  senderEmail: string;
  allowlist: string[];
  vercelProject: string;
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

export const POSTHOG_APP_HOSTS: Record<PostHogRegion, string> = {
  us: "https://us.posthog.com",
  eu: "https://eu.posthog.com",
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SLUG_RE = /^[a-z0-9-]+$/;
const PROJECT_ID_RE = /^[A-Za-z0-9_-]+$/;

export function isEmail(value: string): boolean {
  return EMAIL_RE.test(value);
}

/** Accepts "us", "eu", or the matching posthog app URL. */
export function normalizeHost(raw: string): PostHogRegion | null {
  const v = raw.trim().toLowerCase().replace(/\/+$/, "");
  if (v === "us" || v === POSTHOG_APP_HOSTS.us || v === "https://us.i.posthog.com") return "us";
  if (v === "eu" || v === POSTHOG_APP_HOSTS.eu || v === "https://eu.i.posthog.com") return "eu";
  return null;
}

export function parseSetupInput(input: RawSetupInput): ParseResult {
  const errors: string[] = [];
  const projectId = (input.projectId ?? "").trim();
  if (!projectId) errors.push("PostHog project id is required.");
  else if (!PROJECT_ID_RE.test(projectId)) errors.push("PostHog project id may only contain letters, digits, dash and underscore.");

  const host = normalizeHost(input.host ?? "");
  if (!host) errors.push("PostHog host must be 'us' or 'eu'.");

  const posthogPersonalApiKey = (input.posthogPersonalApiKey ?? "").trim();
  if (!posthogPersonalApiKey) errors.push(`${ENV.POSTHOG_PERSONAL_API_KEY} is required.`);
  const resendApiKey = (input.resendApiKey ?? "").trim();
  if (!resendApiKey) errors.push(`${ENV.RESEND_API_KEY} is required.`);

  const senderName = (input.senderName ?? "").trim();
  if (!senderName) errors.push("Sender name is required.");

  const senderEmail = (input.senderEmail ?? "").trim();
  if (!isEmail(senderEmail)) errors.push("Sender address must be a valid email address.");

  const allow = normalizeAllowlist(input.allowlist ?? "");
  if (allow.errors.length > 0) errors.push(...allow.errors.map((e) => `Allowlist: ${e}`));
  else if (allow.entries.length === 0) errors.push("Allowlist needs at least one domain or address.");

  const vercelProject = (input.vercelProject ?? "").trim();
  if (!vercelProject) errors.push("Vercel project name is required.");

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
      vercelProject,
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
    [ENV.POSTHOG_HOST]: POSTHOG_APP_HOSTS[config.host],
    [ENV.POSTHOG_PERSONAL_API_KEY]: config.posthogPersonalApiKey,
    [ENV.RESEND_API_KEY]: config.resendApiKey,
    [ENV.ADMIN_EMAIL_FROM]: config.senderEmail,
    [ENV.ADMIN_EMAIL_FROM_NAME]: config.senderName,
    [ENV.ADMIN_ALLOWLIST]: config.allowlist.join(","),
  };
}
