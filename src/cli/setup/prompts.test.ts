import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSetupInput } from "./config.js";
import { collectInteractive, type PromptApi } from "./prompts.js";

interface Asked {
  kind: string;
  message: string;
}

/** Fake prompts that record every question and answer with a fixed value per message. */
function fakePrompts(answers: Record<string, unknown>): { prompts: PromptApi; asked: Asked[] } {
  const asked: Asked[] = [];
  const ask = (kind: string) => async (o: { message: string }) => {
    asked.push({ kind, message: o.message });
    const hit = Object.keys(answers).find((k) => o.message.startsWith(k));
    assert.ok(hit, `unexpected prompt: ${o.message}`);
    return answers[hit];
  };
  const prompts = {
    intro: () => {},
    text: ask("text"),
    password: ask("password"),
    select: ask("select"),
    confirm: ask("confirm"),
  } as unknown as PromptApi;
  return { prompts, asked };
}

const answers: Record<string, unknown> = {
  "PostHog project id": "123",
  "PostHog host": "https://us.i.posthog.com",
  POSTHOG_PERSONAL_API_KEY: "phx_fake_key",
  RESEND_API_KEY: "re_fake_key",
  "Sender name": "Acme Reports",
  "Sender address": "reports@acme.com",
  Allowlist: "@acme.com",
  "Vercel project name": "acme-site",
  "Vercel target": "preview",
  "Write ~/.secrets": false,
};

test("interactive dry run never prompts for secrets or the Vercel project", async () => {
  const { prompts, asked } = fakePrompts(answers);
  const input = await collectInteractive({}, { dryRun: true, prompts });
  assert.ok(asked.length > 0);
  assert.ok(!asked.some((a) => a.kind === "password"), JSON.stringify(asked));
  for (const a of asked) {
    assert.ok(!a.message.includes("POSTHOG_PERSONAL_API_KEY"));
    assert.ok(!a.message.includes("RESEND_API_KEY"));
    assert.ok(!a.message.startsWith("Vercel project name"));
  }
  assert.equal(input.posthogPersonalApiKey, undefined);
  assert.equal(input.resendApiKey, undefined);
  assert.equal(input.vercelProject, undefined);
  assert.equal(parseSetupInput(input, { dryRun: true }).ok, true);
});

test("interactive real run still prompts for both secrets (masked) and the Vercel project", async () => {
  const { prompts, asked } = fakePrompts(answers);
  const input = await collectInteractive({}, { prompts });
  const passwords = asked.filter((a) => a.kind === "password").map((a) => a.message);
  assert.equal(passwords.length, 2);
  assert.ok(passwords[0]?.startsWith("POSTHOG_PERSONAL_API_KEY"));
  assert.ok(passwords[1]?.startsWith("RESEND_API_KEY"));
  assert.ok(asked.some((a) => a.message.startsWith("Vercel project name")));
  assert.equal(parseSetupInput(input).ok, true);
});
