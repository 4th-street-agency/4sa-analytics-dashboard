import assert from "node:assert/strict";
import { test } from "node:test";
import { buildEnvValues, parseSetupInput, type RawSetupInput } from "./config.js";

const PH_SECRET = "phx_supersecret_value";
const RS_SECRET = "re_supersecret_value";

const valid: RawSetupInput = {
  projectId: "12345",
  host: "us",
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
    assert.equal(r.config.host, "us");
    assert.equal(r.config.vercelTarget, "preview");
    assert.equal(buildEnvValues(r.config).POSTHOG_HOST, "https://us.posthog.com");
  }
});

test("bad host fails", () => {
  assert.match(errorsFor({ host: "asia" }).join("\n"), /host/i);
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
