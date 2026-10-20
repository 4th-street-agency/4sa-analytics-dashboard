import { cancel, confirm, intro, isCancel, password, select, text } from "@clack/prompts";
import { normalizeAllowlist } from "../../core/allowlist.js";
import { ENV } from "../env-names.js";
import { isEmail, type RawSetupInput } from "./config.js";

function bail(): never {
  cancel("Setup cancelled. Nothing was written.");
  process.exit(130);
}

function unwrap<T>(value: T | symbol): T {
  if (isCancel(value)) bail();
  return value as T;
}

/** Injection point: tests pass fakes to observe which prompts are shown. */
export interface PromptApi {
  intro: typeof intro;
  text: typeof text;
  password: typeof password;
  select: typeof select;
  confirm: typeof confirm;
}

const clackPrompts: PromptApi = { intro, text, password, select, confirm };

export interface CollectOptions {
  /** A dry run needs no secrets and no Vercel project, so neither is asked for. */
  dryRun?: boolean;
  prompts?: PromptApi;
}

/**
 * Asks for every value in order. Values already supplied (via flags) are not asked again.
 * Secrets are read with masked prompts and never echoed.
 */
export async function collectInteractive(preset: RawSetupInput, opts: CollectOptions = {}): Promise<RawSetupInput> {
  const { intro, text, password, select, confirm } = opts.prompts ?? clackPrompts;
  intro("4SA analytics setup");
  const out: RawSetupInput = { ...preset };

  out.projectId ??= unwrap(
    await text({
      message: "PostHog project id",
      validate: (v) => (v?.trim() ? undefined : "Required."),
    }),
  );
  out.host ??= unwrap(
    await select({
      message: "PostHog host",
      options: [
        { value: "https://us.i.posthog.com", label: "https://us.i.posthog.com" },
        { value: "https://eu.i.posthog.com", label: "https://eu.i.posthog.com" },
      ],
    }),
  );
  if (!opts.dryRun) {
    out.posthogPersonalApiKey ??= unwrap(
      await password({
        message: `${ENV.POSTHOG_PERSONAL_API_KEY} (personal key, read-only query scope; never printed)`,
        validate: (v) => (v?.trim() ? undefined : "Required."),
      }),
    );
    out.resendApiKey ??= unwrap(
      await password({
        message: `${ENV.RESEND_API_KEY} (never printed)`,
        validate: (v) => (v?.trim() ? undefined : "Required."),
      }),
    );
  }
  out.senderName ??= unwrap(
    await text({ message: "Sender name", validate: (v) => (v?.trim() ? undefined : "Required.") }),
  );
  out.senderEmail ??= unwrap(
    await text({
      message: "Sender address",
      placeholder: "reports@example.com",
      validate: (v) => (isEmail((v ?? "").trim()) ? undefined : "Enter a valid email address."),
    }),
  );
  out.allowlist ??= unwrap(
    await text({
      message: "Allowlist (domains like @example.com and exact addresses, comma or space separated)",
      validate: (v) => {
        const r = normalizeAllowlist(v ?? "");
        if (r.errors.length > 0) return r.errors.join(" ");
        return r.entries.length > 0 ? undefined : "Add at least one entry.";
      },
    }),
  );
  if (!opts.dryRun) {
    out.vercelProject ??= unwrap(
      await text({ message: "Vercel project name", validate: (v) => (v?.trim() ? undefined : "Required.") }),
    );
  }
  out.vercelTarget ??= unwrap(
    await select({
      message: "Vercel target",
      initialValue: "preview",
      options: [
        { value: "preview", label: "preview" },
        { value: "production", label: "production" },
      ],
    }),
  );
  out.writeSecretsFile ??= unwrap(
    await confirm({ message: "Write ~/.secrets/<client>.env?", initialValue: true }),
  );
  if (out.writeSecretsFile) {
    out.clientSlug ??= unwrap(
      await text({
        message: "Client slug (used as the file name)",
        placeholder: "acme-co",
        validate: (v) => (/^[a-z0-9-]+$/.test(v ?? "") ? undefined : "Lowercase letters, digits and dashes only."),
      }),
    );
  }
  return out;
}
