import assert from "node:assert/strict";
import { test } from "node:test";
import { POSTHOG_APP_HOSTS, buildEnvValues, parseSetupInput, type RawSetupInput } from "./config.js";

const PH_SECRET = "phx_supersecret_value";
const RS_SECRET = "re_supersecret_value";

const valid: RawSetupInput = {
  projectId: "12345",
  host: "https://us.i.posthog.com",
  posthogPersonalApiKey: PH_SECRET,
  resendApiKey: RS_SECRET,
  senderName: "Acme Reports",
  senderEmail: "reports@acme.com",
  allowlist: "@acme.com, owner@other.com",
  vercelProject: "acme-site",
  vercelTarget: "preview",
  writeSecretsFile: true,
  clientSlug: "acme-co",
};

function errorsFor(patch: RawSetupInput): string[] {
  const r = parseSetupInput({ ...valid, ...patch });
  assert.equal(r.ok, false);
  return r.ok ? [] : r.errors;
}

test("valid input parses", () => {
  const r = parseSetupInput(valid);
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.config.host, "https://us.i.posthog.com");
    assert.equal(r.config.vercelTarget, "preview");
  }
});

test("accepts the US ingest host and derives the US app host", () => {
  const r = parseSetupInput({ ...valid, host: "https://us.i.posthog.com" });
  assert.equal(r.ok, true);
  if (r.ok) {
    const env = buildEnvValues(r.config);
    assert.equal(env.POSTHOG_HOST, "https://us.i.posthog.com");
    assert.equal(env.POSTHOG_APP_HOST, "https://us.posthog.com");
  }
});

test("accepts the EU ingest host and derives the EU app host", () => {
  const r = parseSetupInput({ ...valid, host: "https://eu.i.posthog.com" });
  assert.equal(r.ok, true);
  if (r.ok) {
    const env = buildEnvValues(r.config);
    assert.equal(env.POSTHOG_HOST, "https://eu.i.posthog.com");
    assert.equal(env.POSTHOG_APP_HOST, "https://eu.posthog.com");
  }
});

test("app host mapping is exact", () => {
  assert.deepEqual(POSTHOG_APP_HOSTS, {
    "https://us.i.posthog.com": "https://us.posthog.com",
    "https://eu.i.posthog.com": "https://eu.posthog.com",
  });
});

test("rejects shorthand, app hosts, other hosts, http and trailing slashes", () => {
  for (const host of [
    "us",
    "eu",
    "asia",
    "https://us.posthog.com",
    "https://eu.posthog.com",
    "https://app.posthog.com",
    "https://example.com",
    "http://us.i.posthog.com",
    "https://us.i.posthog.com/",
    "https://EU.i.posthog.com",
    " https://eu.i.posthog.com",
  ]) {
    assert.match(errorsFor({ host }).join("\n"), /host/i, host);
  }
});

test("missing host fails with no default", () => {
  assert.match(errorsFor({ host: undefined }).join("\n"), /host is required/i);
  assert.match(errorsFor({ host: "" }).join("\n"), /host is required/i);
});

test("vercel project is required unless dry run", () => {
  assert.match(errorsFor({ vercelProject: "" }).join("\n"), /--vercel-project/);
  const dry = parseSetupInput({ ...valid, vercelProject: undefined }, { dryRun: true });
  assert.equal(dry.ok, true);
  if (dry.ok) assert.equal(dry.config.vercelProject, undefined);
});

test("both secrets are required unless dry run", () => {
  const errs = errorsFor({ posthogPersonalApiKey: undefined, resendApiKey: undefined }).join("\n");
  assert.match(errs, /POSTHOG_PERSONAL_API_KEY is required/);
  assert.match(errs, /RESEND_API_KEY is required/);
  const dry = parseSetupInput({ ...valid, posthogPersonalApiKey: undefined, resendApiKey: undefined }, { dryRun: true });
  assert.equal(dry.ok, true);
});

test("bad sender email fails", () => {
  assert.match(errorsFor({ senderEmail: "not-an-email" }).join("\n"), /email/i);
});

test("bad allowlist fails", () => {
  assert.ok(errorsFor({ allowlist: "" }).length > 0);
});

test("bad slug fails", () => {
  assert.match(errorsFor({ clientSlug: "Bad Slug!" }).join("\n"), /slug/i);
});

test("bad target fails", () => {
  assert.match(errorsFor({ vercelTarget: "staging" }).join("\n"), /target/i);
});

test("errors never contain supplied secrets", () => {
  const errs = errorsFor({ host: "nope", senderEmail: "x", clientSlug: "BAD", allowlist: "" });
  const all = errs.join("\n");
  assert.ok(!all.includes(PH_SECRET));
  assert.ok(!all.includes(RS_SECRET));
});
