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

for (const status of [401, 403]) {
  test(`Resend ${status} (sending-only key) is a skip with the dashboard hint`, async () => {
    const r = await checkResend({ senderEmail: "reports@acme.com", apiKey: "re_fake_key" }, fakeFetch(status, {}));
    assert.equal(r.skipped, true);
    assert.equal(r.ok, false);
    assert.equal(r.detail, RESEND_SENDING_ONLY_DETAIL);
    assert.equal(
      r.detail,
      "Resend key is sending-only; domain check needs a full-access key. Verify the domain in the Resend dashboard.",
    );
    assert.ok(!r.detail.includes("re_fake_key"));
  });
}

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
