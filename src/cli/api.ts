// Library entry for the "./cli" subpath. Import from here, not from index.ts.
// index.ts is the executable (it parses argv at import time) and must never be imported.
export { registerSetupCommand } from "./setup/command.js";
export { runSetup, formatSummary, STEPS } from "./setup/run.js";
export type { StepStatus, StepResult, RunOptions as RunSetupOptions } from "./setup/run.js";
export { parseSetupInput, buildEnvValues, POSTHOG_APP_HOSTS } from "./setup/config.js";
export type {
  SetupConfig,
  RawSetupInput,
  ParseResult,
  PostHogHost,
  VercelTarget,
} from "./setup/config.js";
export { ENV, VERCEL_ENV_NAMES } from "./env-names.js";
export type { EnvName } from "./env-names.js";
