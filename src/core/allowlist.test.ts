import { test } from "node:test";
import assert from "node:assert/strict";
import { isAllowed, normalizeAllowlist } from "./allowlist.js";

test("exact address match", () => {
  const entries = ["jane@example.com"];
  assert.equal(isAllowed("jane@example.com", entries), true);
  assert.equal(isAllowed("john@example.com", entries), false);
});

test("domain match", () => {
  const entries = ["@example.com"];
  assert.equal(isAllowed("anyone@example.com", entries), true);
  assert.equal(isAllowed("anyone@other.com", entries), false);
});

test("case-insensitive and trimmed", () => {
  assert.equal(isAllowed("  Jane@Example.COM ", ["jane@example.com"]), true);
  assert.equal(isAllowed("x@EXAMPLE.com", ["@Example.com"]), true);
});

test("subdomains do not match a domain entry", () => {
  assert.equal(isAllowed("x@mail.example.com", ["@example.com"]), false);
});

test("malformed emails are rejected without throwing", () => {
  const entries = ["@example.com"];
  for (const bad of ["", "no-at-sign", "a@b@example.com", "@example.com", "a@", "a@example", "a b@example.com"]) {
    assert.equal(isAllowed(bad, entries), false, bad);
  }
  assert.equal(isAllowed(undefined as unknown as string, entries), false);
});

test("normalizeAllowlist splits, lowercases and drops empties", () => {
  const { entries, errors } = normalizeAllowlist("  @Example.com, Jane@Other.org;\n bob@third.io  ,,");
  assert.deepEqual(entries, ["@example.com", "jane@other.org", "bob@third.io"]);
  assert.deepEqual(errors, []);
});

test("normalizeAllowlist reports invalid tokens", () => {
  const { entries, errors } = normalizeAllowlist("@example.com notanemail @nodot a@b");
  assert.deepEqual(entries, ["@example.com"]);
  assert.equal(errors.length, 3);
  assert.ok(errors.some((e) => e.includes("notanemail")));
  assert.ok(errors.some((e) => e.includes("@nodot")));
  assert.ok(errors.some((e) => e.includes("a@b")));
});

test("normalizeAllowlist dedupes", () => {
  const { entries } = normalizeAllowlist("@example.com, @EXAMPLE.com a@b.co a@b.co");
  assert.deepEqual(entries, ["@example.com", "a@b.co"]);
});
