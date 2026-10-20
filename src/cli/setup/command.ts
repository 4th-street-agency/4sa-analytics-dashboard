import os from "node:os";
import type { Command } from "commander";
import { ENV } from "../env-names.js";
import { parseSetupInput, type RawSetupInput } from "./config.js";
import { collectInteractive } from "./prompts.js";
import { formatSummary, runSetup } from "./run.js";

interface SetupFlags {
  nonInteractive?: boolean;
  posthogProjectId?: string;
  posthogHost?: string;
  senderName?: string;
  senderEmail?: string;
  allowlist?: string;
  vercelProject?: string;
  vercelTarget: string;
  client?: string;
  writeSecretsFile?: boolean;
  dryRun?: boolean;
  skipChecks?: boolean;
  skipResendCheck?: boolean;
  overwrite?: boolean;
  replaceVercel?: boolean;
}

/** Non-interactive input: flags for non-secrets, env vars (named in ENV) for everything else. */
function readNonInteractive(flags: SetupFlags, env: NodeJS.ProcessEnv): { input: RawSetupInput; missing: string[] } {
  const pick = (flag: string | undefined, name: string): string | undefined => flag ?? (env[name] || undefined);
  const input: RawSetupInput = {
    projectId: pick(flags.posthogProjectId, ENV.POSTHOG_PROJECT_ID),
    host: flags.posthogHost,
    posthogPersonalApiKey: env[ENV.POSTHOG_PERSONAL_API_KEY] || undefined,
    resendApiKey: env[ENV.RESEND_API_KEY] || undefined,
    senderName: pick(flags.senderName, ENV.ADMIN_EMAIL_FROM_NAME),
    senderEmail: pick(flags.senderEmail, ENV.ADMIN_EMAIL_FROM),
    allowlist: pick(flags.allowlist, ENV.ADMIN_ALLOWLIST),
    vercelProject: flags.vercelProject,
    vercelTarget: flags.vercelTarget,
    writeSecretsFile: flags.writeSecretsFile ?? false,
    clientSlug: flags.client,
  };
  const missing: string[] = [];
  if (!input.projectId) missing.push(ENV.POSTHOG_PROJECT_ID);
  if (!input.host) missing.push("--posthog-host");
  if (!input.posthogPersonalApiKey && !flags.dryRun) missing.push(ENV.POSTHOG_PERSONAL_API_KEY);
  if (!input.resendApiKey && !flags.dryRun) missing.push(ENV.RESEND_API_KEY);
  if (!input.senderEmail) missing.push(ENV.ADMIN_EMAIL_FROM);
  if (!input.senderName) missing.push(ENV.ADMIN_EMAIL_FROM_NAME);
  if (!input.allowlist) missing.push(ENV.ADMIN_ALLOWLIST);
  if (!input.vercelProject && !flags.dryRun) missing.push("--vercel-project");
  if (input.writeSecretsFile && !input.clientSlug) missing.push("--client");
  return { input, missing };
}

export function registerSetupCommand(program: Command): void {
  program
    .command("setup")
    .description("Check connections, write env vars to Vercel, and optionally save a local secrets file.")
    .option("--non-interactive", `read secrets only from environment variables (${ENV.POSTHOG_PERSONAL_API_KEY}, ${ENV.RESEND_API_KEY})`)
    .option("--posthog-project-id <id>", "PostHog project id")
    .option("--posthog-host <url>", "PostHog ingest host, exactly https://us.i.posthog.com or https://eu.i.posthog.com (required)")
    .option("--sender-name <name>", "sender display name")
    .option("--sender-email <address>", "sender email address")
    .option("--allowlist <list>", "comma or space separated domains (@example.com) and addresses")
    .option("--vercel-project <name>", "Vercel project name (required unless --dry-run)")
    .option("--vercel-target <preview|production>", "Vercel environment to write to", "preview")
    .option("--client <slug>", "client slug used for ~/.secrets/<slug>.env")
    .option("--write-secrets-file", "write ~/.secrets/<client>.env (mode 600)")
    .option("--dry-run", "print planned actions only; no network calls or writes")
    .option("--skip-checks", "skip the PostHog and Resend connection checks")
    .option("--skip-resend-check", "skip only the Resend sender domain check")
    .option("--overwrite", "overwrite an existing secrets file")
    .option("--replace-vercel", "overwrite Vercel env vars that already exist (vercel env add --force)")
    .action(async (flags: SetupFlags) => {
      const interactive = !flags.nonInteractive && Boolean(process.stdin.isTTY);
      let input: RawSetupInput;
      if (interactive) {
        input = await collectInteractive(
          {
            projectId: flags.posthogProjectId,
            host: flags.posthogHost,
            senderName: flags.senderName,
            senderEmail: flags.senderEmail,
            allowlist: flags.allowlist,
            vercelProject: flags.vercelProject,
            vercelTarget: flags.vercelTarget === "preview" ? undefined : flags.vercelTarget,
            writeSecretsFile: flags.writeSecretsFile ? true : undefined,
            clientSlug: flags.client,
            posthogPersonalApiKey: process.env[ENV.POSTHOG_PERSONAL_API_KEY] || undefined,
            resendApiKey: process.env[ENV.RESEND_API_KEY] || undefined,
          },
          { dryRun: Boolean(flags.dryRun) },
        );
      } else if (flags.nonInteractive) {
        const read = readNonInteractive(flags, process.env);
        if (read.missing.length > 0) {
          console.error(`Missing required values: ${read.missing.join(", ")}`);
          process.exit(2);
        }
        input = read.input;
      } else {
        console.error("stdin is not a TTY. Re-run with --non-interactive and the required environment variables.");
        process.exit(2);
      }

      const parsed = parseSetupInput(input, { dryRun: Boolean(flags.dryRun) });
      if (!parsed.ok) {
        for (const e of parsed.errors) console.error(`Error: ${e}`);
        process.exit(2);
      }

      const results = await runSetup(parsed.config, {
        dryRun: Boolean(flags.dryRun),
        skipChecks: Boolean(flags.skipChecks),
        skipResendCheck: Boolean(flags.skipResendCheck),
        overwrite: Boolean(flags.overwrite),
        replaceVercel: Boolean(flags.replaceVercel),
        homeDir: os.homedir(),
        log: (line) => console.log(line),
      });
      console.log("");
      for (const line of formatSummary(results)) console.log(line);
      if (results.some((r) => r.status === "fail")) process.exit(1);
    });
}
