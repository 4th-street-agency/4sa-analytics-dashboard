// Single source of truth for environment variable names. Do not repeat these as literals elsewhere.
export const ENV = {
  POSTHOG_PROJECT_ID: "POSTHOG_PROJECT_ID",
  POSTHOG_HOST: "POSTHOG_HOST",
  POSTHOG_APP_HOST: "POSTHOG_APP_HOST",
  POSTHOG_PERSONAL_API_KEY: "POSTHOG_PERSONAL_API_KEY",
  RESEND_API_KEY: "RESEND_API_KEY",
  ADMIN_EMAIL_FROM: "ADMIN_EMAIL_FROM",
  ADMIN_EMAIL_FROM_NAME: "ADMIN_EMAIL_FROM_NAME",
  ADMIN_ALLOWLIST: "ADMIN_ALLOWLIST",
} as const;

export type EnvName = (typeof ENV)[keyof typeof ENV];

/** Names written to Vercel (and the secrets file). Every name in ENV. */
export const VERCEL_ENV_NAMES: readonly EnvName[] = Object.values(ENV);
