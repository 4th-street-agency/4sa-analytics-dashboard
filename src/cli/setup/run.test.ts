import assert from "node:assert/strict";
import os from "node:os";
import { test } from "node:test";
import type { FetchImpl } from "./checks.js";
import { parseSetupInput, type SetupConfig } from "./config.js";
import { STEPS, formatSummary, runSetup } from "./run.js";
import type { Runner } from "./vercel.js";

function config(): SetupConfig {
  const r = parseSetupInput({
    projectId: "123",
    host: "https://us.i.posthog.com",
    posthogPersonalApiKey: "phx_fake_key",
    resendApiKey: "re_fake_key",
    senderName: "Acme Reports",
    senderEmail: "reports@acme.com",
    allowlist: "@acme.com",
    vercelProject: "acme-site",
    vercelTarget: "preview",
  });
  assert.ok(r.ok);
  return r.config;
}

/** PostHog answers 200 with a count; Resend answers with the given status. Records every URL. */
function fakeFetch(resendStatus: number): { fetchImpl: FetchImpl; urls: string[] } {
  const urls: string[] = [];
  const fetchImpl = (async (url: string | URL | Request) => {
    const u = String(url);
    urls.push(u);
    if (u.includes("posthog.com")) return new Response(JSON.stringify({ results: [[1]] }), { status: 200 });
    return new Response(JSON.stringify({ data: [{ name: "acme.com", status: "verified" }] }), { status: resendStatus });
  }) as FetchImpl;
  return { fetchImpl, urls };
}

function okRunner(): { runner: Runner; argv: string[][] } {
  const argv: string[][] = [];
  const runner: Runner = async (cmd, args) => {
    if (cmd === "vercel") argv.push(args);
    return { code: 0, stdout: "", stderr: "" };
  };
  return { runner, argv };
}

const base = { dryRun: false, skipChecks: false, overwrite: false, homeDir: os.tmpdir() };

test("Resend 401 restricted_api_key is reported as SKIP with the sending-only message, and setup does not fail", async () => {
  const fetchImpl = (async (url: string | URL | Request) => {
    if (String(url).includes("posthog.com")) return new Response(JSON.stringify({ results: [[1]] }), { status: 200 });
    return new Response(JSON.stringify({ name: "restricted_api_key", message: "This API key is restricted to only send emails" }), { status: 401 });
  }) as FetchImpl;
  const results = await runSetup(config(), { ...base, fetchImpl, runner: okRunner().runner });
  const rs = results.find((r) => r.step === STEPS.resend);
  assert.equal(rs?.status, "skipped");
  assert.equal(
    rs?.detail,
    "Resend key is sending-only; domain check needs a full-access key. Verify the domain in the Resend dashboard.",
  );
  assert.ok(!results.some((r) => r.status === "fail"));
  assert.ok(formatSummary(results).some((l) => l.startsWith("SKIP  Resend sender domain: Resend key is sending-only")));
});

test("Resend 200 with a verified domain still passes", async () => {
  const { fetchImpl } = fakeFetch(200);
  const results = await runSetup(config(), { ...base, fetchImpl, runner: okRunner().runner });
  assert.equal(results.find((r) => r.step === STEPS.resend)?.status, "pass");
});

test("skipResendCheck skips the Resend check without calling the API", async () => {
  const { fetchImpl, urls } = fakeFetch(200);
  const results = await runSetup(config(), { ...base, skipResendCheck: true, fetchImpl, runner: okRunner().runner });
  const rs = results.find((r) => r.step === STEPS.resend);
  assert.equal(rs?.status, "skipped");
  assert.ok(!urls.some((u) => u.includes("resend.com")), urls.join(", "));
  // PostHog is still checked.
  assert.ok(urls.some((u) => u.includes("posthog.com")));
  assert.equal(results.find((r) => r.step === STEPS.posthog)?.status, "pass");
});

test("vercel adds pass --force only when replaceVercel is set", async () => {
  const off = okRunner();
  await runSetup(config(), { ...base, skipChecks: true, runner: off.runner });
  assert.ok(off.argv.length > 0);
  for (const a of off.argv) assert.ok(!a.includes("--force"));

  const on = okRunner();
  await runSetup(config(), { ...base, skipChecks: true, replaceVercel: true, runner: on.runner });
  assert.ok(on.argv.length > 0);
  for (const a of on.argv) assert.ok(a.includes("--force"));
});

test("dry run with no secrets and no Vercel project parses and plans without calls", async () => {
  const r = parseSetupInput(
    {
      projectId: "123",
      host: "https://us.i.posthog.com",
      senderName: "Acme Reports",
      senderEmail: "reports@acme.com",
      allowlist: "@acme.com",
    },
    { dryRun: true },
  );
  assert.ok(r.ok);
  const { fetchImpl, urls } = fakeFetch(200);
  const { runner, argv } = okRunner();
  const results = await runSetup(r.config, { ...base, dryRun: true, fetchImpl, runner });
  assert.ok(results.every((x) => x.status === "skipped"));
  assert.equal(urls.length, 0);
  assert.equal(argv.length, 0);
});
