import { VERCEL_ENV_NAMES } from "../env-names.js";
import { checkPostHog, checkResend, type FetchImpl } from "./checks.js";
import { POSTHOG_APP_HOSTS, buildEnvValues, type SetupConfig } from "./config.js";
import { writeSecretsFile } from "./secrets-file.js";
import { defaultRunner, writeVercelEnv, type Runner } from "./vercel.js";

export type StepStatus = "pass" | "fail" | "skipped";

export interface StepResult {
  step: string;
  status: StepStatus;
  detail: string;
}

export interface RunOptions {
  dryRun: boolean;
  skipChecks: boolean;
  /** Skip only the Resend domain check (reported as SKIP). */
  skipResendCheck?: boolean;
  overwrite: boolean;
  /** Overwrite names that already exist in Vercel (vercel env add --force). Off by default. */
  replaceVercel?: boolean;
  homeDir: string;
  cwd?: string;
  fetchImpl?: FetchImpl;
  runner?: Runner;
  log?: (line: string) => void;
}

export const STEPS = {
  posthog: "PostHog connection",
  resend: "Resend sender domain",
  vercel: "Vercel env vars",
  secrets: "Secrets file",
} as const;

export async function runSetup(config: SetupConfig, opts: RunOptions): Promise<StepResult[]> {
  const log = opts.log ?? (() => {});
  const names = VERCEL_ENV_NAMES.join(", ");
  const results: StepResult[] = [];

  if (opts.dryRun) {
    log(`Dry run. Planned actions (names only, no values):`);
    log(`  1. POST PostHog HogQL query (${POSTHOG_APP_HOSTS[config.host]}) for project ${config.projectId}`);
    log(
      opts.skipChecks || opts.skipResendCheck
        ? `  2. Resend domain check skipped`
        : `  2. GET Resend domains, expect sender domain verified`,
    );
    log(
      `  3. vercel env add <NAME> ${config.vercelTarget} --project ${config.vercelProject ?? "<name>"} --yes${opts.replaceVercel ? " --force" : ""} for: ${names}`,
    );
    log(
      config.writeSecretsFile
        ? `  4. Write ~/.secrets/${config.clientSlug}.env with: ${names}`
        : `  4. Secrets file not requested`,
    );
    return Object.values(STEPS).map((step) => ({ step, status: "skipped", detail: "dry run" }));
  }

  if (opts.skipChecks) {
    results.push({ step: STEPS.posthog, status: "skipped", detail: "skip-checks" });
    results.push({ step: STEPS.resend, status: "skipped", detail: "skip-checks" });
  } else {
    const ph = await checkPostHog(
      { host: config.host, projectId: config.projectId, personalApiKey: config.posthogPersonalApiKey },
      opts.fetchImpl,
    );
    results.push({ step: STEPS.posthog, status: ph.ok ? "pass" : "fail", detail: ph.detail });
    if (opts.skipResendCheck) {
      results.push({ step: STEPS.resend, status: "skipped", detail: "skip-resend-check" });
    } else {
      const rs = await checkResend({ senderEmail: config.senderEmail, apiKey: config.resendApiKey }, opts.fetchImpl);
      results.push({ step: STEPS.resend, status: rs.skipped ? "skipped" : rs.ok ? "pass" : "fail", detail: rs.detail });
    }
  }

  const values = buildEnvValues(config);
  if (!config.vercelProject) {
    results.push({ step: STEPS.vercel, status: "fail", detail: "--vercel-project is required to write env vars." });
  } else {
    const vc = await writeVercelEnv(
      values,
      config.vercelTarget,
      config.vercelProject,
      opts.runner ?? defaultRunner,
      opts.cwd,
      Boolean(opts.replaceVercel),
    );
    results.push({
      step: STEPS.vercel,
      status: vc.ok ? "pass" : "fail",
      detail: vc.ok
        ? `Added ${vc.written.length} names to ${config.vercelTarget} (project ${config.vercelProject}).`
        : vc.failures.join("; "),
    });
  }

  if (!config.writeSecretsFile) {
    results.push({ step: STEPS.secrets, status: "skipped", detail: "not requested" });
  } else {
    try {
      const file = await writeSecretsFile({
        homeDir: opts.homeDir,
        client: config.clientSlug,
        values,
        overwrite: opts.overwrite,
      });
      results.push({ step: STEPS.secrets, status: "pass", detail: `Wrote ${file} (mode 600).` });
    } catch (err) {
      results.push({ step: STEPS.secrets, status: "fail", detail: err instanceof Error ? err.message : "write failed" });
    }
  }
  return results;
}

const MARK: Record<StepStatus, string> = { pass: "PASS", fail: "FAIL", skipped: "SKIP" };

export function formatSummary(results: StepResult[]): string[] {
  const lines = results.map((r) => `${MARK[r.status]}  ${r.step}: ${r.detail}`);
  const failed = results.find((r) => r.status === "fail");
  lines.push(
    failed
      ? `Next: fix "${failed.step}" (${failed.detail}) and re-run setup.`
      : "Next: redeploy the Vercel project so the new env vars take effect.",
  );
  return lines;
}
