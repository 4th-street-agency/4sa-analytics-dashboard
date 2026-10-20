import assert from "node:assert/strict";
import { test } from "node:test";
import { ENV, VERCEL_ENV_NAMES } from "./env-names.js";

test("ENV has exactly the 8 names and values equal keys", () => {
  assert.deepEqual(Object.keys(ENV).sort(), [
    "ADMIN_ALLOWLIST",
    "ADMIN_EMAIL_FROM",
    "ADMIN_EMAIL_FROM_NAME",
    "POSTHOG_APP_HOST",
    "POSTHOG_HOST",
    "POSTHOG_PERSONAL_API_KEY",
    "POSTHOG_PROJECT_ID",
    "RESEND_API_KEY",
  ]);
  for (const [k, v] of Object.entries(ENV)) assert.equal(k, v);
});

test("VERCEL_ENV_NAMES covers every ENV name", () => {
  assert.deepEqual([...VERCEL_ENV_NAMES].sort(), Object.values(ENV).sort());
});
