import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildPostHogQuery,
  buildResendDomainsRequest,
  checkPostHog,
  checkResend,
  RESEND_SENDING_ONLY_DETAIL,
  type FetchImpl,
} from "./checks.js";

const KEY = "phx_secret_key";

function fakeFetch(status: number, body: unknown): FetchImpl {
  return (async () => new Response(JSON.stringify(body), { status })) as FetchImpl;
}

test("PostHog request builder shape per host", () => {
  const us = buildPostHogQuery({ host: "https://us.i.posthog.com",projectId: "42", personalApiKey: KEY });
  assert.equal(us.url, "https://us.posthog.com/api/projects/42/query/");
  assert.equal(us.init.method, "POST");
  assert.equal(us.init.headers["Authorization"], `Bearer ${KEY}`);
  assert.equal(us.init.headers["Content-Type"], "application/json");
  const body = JSON.parse(us.init.body ?? "{}") as { query: { kind: string; query: string } };
  assert.equal(body.query.kind, "HogQLQuery");
  assert.equal(body.query.query, "SELECT count() FROM events WHERE timestamp > now() - INTERVAL 1 DAY");
  const eu = buildPostHogQuery({ host: "https://eu.i.posthog.com",projectId: "42", personalApiKey: KEY });
  assert.equal(eu.url, "https://eu.posthog.com/api/projects/42/query/");
});

test("Resend request builder shape", () => {
  const req = buildResendDomainsRequest("re_key");
  assert.equal(req.url, "https://api.resend.com/domains");
  assert.equal(req.init.method, "GET");
  assert.equal(req.init.headers["Authorization"], "Bearer re_key");
});

test("PostHog passes with numeric count", async () => {
  const r = await checkPostHog({ host: "https://us.i.posthog.com", projectId: "1", personalApiKey: KEY }, fakeFetch(200, { results: [[17]] }));
  assert.equal(r.ok, true);
  assert.match(r.detail, /17/);
});

test("PostHog 401 fails without leaking the key", async () => {
  const r = await checkPostHog({ host: "https://us.i.posthog.com", projectId: "1", personalApiKey: KEY }, fakeFetch(401, {}));
  assert.equal(r.ok, false);
  assert.match(r.detail, /401/);
  assert.ok(!r.detail.includes(KEY));
});

test("PostHog 200 without a count fails", async () => {
  const r = await checkPostHog({ host: "https://us.i.posthog.com", projectId: "1", personalApiKey: KEY }, fakeFetch(200, { results: [] }));
  assert.equal(r.ok, false);
});

test("Resend verified domain passes", async () => {
  const f = fakeFetch(200, { data: [{ name: "acme.com", status: "verified" }] });
  const r = await checkResend({ senderEmail: "reports@acme.com", apiKey: "k" }, f);
  assert.equal(r.ok, true);
});

test("Resend unverified domain fails with status", async () => {
  const f = fakeFetch(200, { data: [{ name: "acme.com", status: "pending" }] });
  const r = await checkResend({ senderEmail: "reports@acme.com", apiKey: "k" }, f);
  assert.equal(r.ok, false);
  assert.match(r.detail, /acme\.com/);
  assert.match(r.detail, /pending/);
});

const RESEND_TEST_KEY = "re_test_key";
const RESEND_ARGS = { senderEmail: "reports@acme.com", apiKey: RESEND_TEST_KEY };

test("Resend 401 restricted_api_key (sending-only key) is a skip with the dashboard hint", async () => {
  const r = await checkResend(
    RESEND_ARGS,
    fakeFetch(401, { name: "restricted_api_key", message: "This API key is restricted to only send emails" }),
  );
  assert.equal(r.skipped, true);
  assert.equal(r.ok, false);
  assert.equal(r.detail, RESEND_SENDING_ONLY_DETAIL);
  assert.equal(
    r.detail,
    "Resend key is sending-only; domain check needs a full-access key. Verify the domain in the Resend dashboard.",
  );
  assert.ok(!r.detail.includes(RESEND_TEST_KEY));
});

test("Resend 403 restricted_api_key (key not active) fails", async () => {
  const r = await checkResend(RESEND_ARGS, fakeFetch(403, { name: "restricted_api_key", message: "API key is not active" }));
  assert.equal(r.ok, false);
  assert.ok(!r.skipped);
  assert.match(r.detail, /403/);
});

test("Resend 401 validation_error (invalid key) fails without leaking the key or raw body", async () => {
  const r = await checkResend(
    RESEND_ARGS,
    fakeFetch(401, { name: "validation_error", message: "API key is invalid re_test_key SECRET_BODY_TEXT" }),
  );
  assert.equal(r.ok, false);
  assert.ok(!r.skipped);
  assert.match(r.detail, /401/);
  assert.match(r.detail, /validation_error/);
  assert.ok(!r.detail.includes(RESEND_TEST_KEY));
  assert.ok(!r.detail.includes("SECRET_BODY_TEXT"));
});

test("Resend 403 suspended_api_key fails", async () => {
  const r = await checkResend(RESEND_ARGS, fakeFetch(403, { name: "suspended_api_key", message: "suspended" }));
  assert.equal(r.ok, false);
  assert.ok(!r.skipped);
  assert.match(r.detail, /suspended_api_key/);
});

test("Resend 401 with a non-JSON body fails and does not echo it", async () => {
  const f = (async () => new Response("<html>GARBAGE_BODY re_test_key</html>", { status: 401 })) as FetchImpl;
  const r = await checkResend(RESEND_ARGS, f);
  assert.equal(r.ok, false);
  assert.ok(!r.skipped);
  assert.ok(!r.detail.includes("GARBAGE_BODY"));
  assert.ok(!r.detail.includes(RESEND_TEST_KEY));
});

test("Resend 401 with an empty body fails", async () => {
  const f = (async () => new Response("", { status: 401 })) as FetchImpl;
  const r = await checkResend(RESEND_ARGS, f);
  assert.equal(r.ok, false);
  assert.ok(!r.skipped);
});

test("Resend 401 JSON without a name field fails", async () => {
  const r = await checkResend(RESEND_ARGS, fakeFetch(401, { message: "restricted_api_key" }));
  assert.equal(r.ok, false);
  assert.ok(!r.skipped);
});

test("Resend 401 with a non-string name fails", async () => {
  const r = await checkResend(RESEND_ARGS, fakeFetch(401, { name: 123 }));
  assert.equal(r.ok, false);
  assert.ok(!r.skipped);
});

test("Resend error name is truncated to 64 characters", async () => {
  const r = await checkResend(RESEND_ARGS, fakeFetch(401, { name: "x".repeat(200) }));
  assert.equal(r.ok, false);
  assert.ok(!r.detail.includes("x".repeat(65)));
});

test("Resend 200 with a verified domain is not a skip", async () => {
  const f = fakeFetch(200, { data: [{ name: "acme.com", status: "verified" }] });
  const r = await checkResend({ senderEmail: "reports@acme.com", apiKey: "k" }, f);
  assert.equal(r.ok, true);
  assert.ok(!r.skipped);
});

test("Resend 500 still fails", async () => {
  const r = await checkResend({ senderEmail: "reports@acme.com", apiKey: "k" }, fakeFetch(500, {}));
  assert.equal(r.ok, false);
  assert.ok(!r.skipped);
  assert.match(r.detail, /500/);
});

test("Resend missing domain fails", async () => {
  const r = await checkResend({ senderEmail: "a@nope.com", apiKey: "k" }, fakeFetch(200, { data: [] }));
  assert.equal(r.ok, false);
  assert.match(r.detail, /not found in this account/);
});
