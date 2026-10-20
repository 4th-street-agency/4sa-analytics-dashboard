import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { VERCEL_ENV_NAMES, type EnvName } from "../env-names.js";
import { writeVercelEnv, type RunResult, type Runner } from "./vercel.js";

const values = Object.fromEntries(VERCEL_ENV_NAMES.map((n) => [n, `value-of-${n}`])) as Record<EnvName, string>;

interface Call {
  cmd: string;
  args: string[];
  stdin?: string;
}

function fakeRunner(respond: (call: Call) => RunResult): { runner: Runner; calls: Call[] } {
  const calls: Call[] = [];
  const runner: Runner = async (cmd, args, opts) => {
    const call: Call = { cmd, args, stdin: opts?.stdin };
    calls.push(call);
    return respond(call);
  };
  return { runner, calls };
}

test("value goes on stdin and never in argv", async () => {
  const { runner, calls } = fakeRunner(() => ({ code: 0, stdout: "", stderr: "" }));
  const res = await writeVercelEnv(values, "preview", "acme-site", runner);
  assert.equal(res.ok, true);
  const adds = calls.filter((c) => c.cmd === "vercel");
  assert.equal(adds.length, VERCEL_ENV_NAMES.length);
  for (const c of adds) {
    const name = c.args[2] as EnvName;
    assert.deepEqual(c.args.slice(0, 2), ["env", "add"]);
    assert.equal(c.args[3], "preview");
    assert.equal(c.stdin, `${values[name]}\n`);
    assert.ok(!c.args.join(" ").includes(values[name]));
  }
});

test("every add names the project and passes --yes", async () => {
  const { runner, calls } = fakeRunner(() => ({ code: 0, stdout: "", stderr: "" }));
  await writeVercelEnv(values, "production", "acme-site", runner);
  const adds = calls.filter((c) => c.cmd === "vercel");
  assert.equal(adds.length, VERCEL_ENV_NAMES.length);
  for (const c of adds) {
    const i = c.args.indexOf("--project");
    assert.ok(i >= 0);
    assert.equal(c.args[i + 1], "acme-site");
    assert.ok(c.args.includes("--yes"));
  }
});

test("failure message has only the name and exit code, never child output", async () => {
  const { runner } = fakeRunner((c) =>
    c.cmd === "vercel"
      ? { code: 1, stdout: `out ${c.stdin}`, stderr: `Error: bad input ${values.RESEND_API_KEY} ${values.POSTHOG_PERSONAL_API_KEY}` }
      : { code: 0, stdout: "/usr/bin/vercel", stderr: "" },
  );
  const res = await writeVercelEnv(values, "production", "acme-site", runner);
  assert.equal(res.ok, false);
  assert.deepEqual(
    res.failures,
    VERCEL_ENV_NAMES.map((n) => `${n}: exit 1`),
  );
});

// Stub `vercel` executables on PATH, used through the real defaultRunner.

const CLI = fileURLToPath(new URL("../index.js", import.meta.url));

function makeStub(body: (dir: string) => string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "vercel-stub-"));
  mkdirSync(path.join(dir, "store"));
  const file = path.join(dir, "vercel");
  writeFileSync(file, `#!/bin/sh\n${body(dir)}\n`);
  chmodSync(file, 0o755);
  return dir;
}

/** Echoes stdin to stdout and stderr (as a misbehaving CLI might) and exits 1. Logs stdin so the test can prove it saw the secret. */
const echoStub = (dir: string): string =>
  [`input=$(cat)`, `printf '%s\\n' "$input" >> '${dir}/stdin.log'`, `echo "boom $input"`, `echo "boom $input" >&2`, `exit 1`].join("\n");

/** Simulates a store: a name that exists is rejected unless --force is passed. Logs argv per call. */
const storeStub = (dir: string): string =>
  [
    `printf '%s\\n' "$*" >> '${dir}/calls.log'`,
    `value=$(cat)`,
    `case " $* " in *" --force "*) force=1 ;; *) force=0 ;; esac`,
    `if [ -f '${dir}/store/'"$3" ] && [ "$force" = 0 ]; then`,
    `  echo "Error: The variable \\"$3\\" has already been added to all Environments." >&2`,
    `  exit 1`,
    `fi`,
    `printf '%s' "$value" > '${dir}/store/'"$3"`,
    `exit 0`,
  ].join("\n");

async function withPath<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const saved = process.env["PATH"];
  process.env["PATH"] = `${dir}${path.delimiter}${saved ?? ""}`;
  try {
    return await fn();
  } finally {
    process.env["PATH"] = saved;
  }
}

test("no fragment of any secret reaches stdout, stderr or the Next line when vercel echoes stdin", () => {
  const dir = makeStub(echoStub);
  const home = mkdtempSync(path.join(os.tmpdir(), "setup-home-"));
  const PH = "FAKEPH123SECRETXYZ";
  const RS = "FAKERS123SECRETXYZ";
  // Minimal env: nothing inherited, so no real value can reach the child.
  const res = spawnSync(
    process.execPath,
    [
      CLI,
      "setup",
      "--non-interactive",
      "--skip-checks",
      "--posthog-project-id",
      "123",
      "--posthog-host",
      "https://us.i.posthog.com",
      "--sender-name",
      "Acme Reports",
      "--sender-email",
      "reports@acme.com",
      "--allowlist",
      "@acme.com",
      "--vercel-project",
      "acme-site",
    ],
    {
      encoding: "utf8",
      env: { PATH: `${dir}${path.delimiter}${process.env["PATH"] ?? ""}`, HOME: home, POSTHOG_PERSONAL_API_KEY: PH, RESEND_API_KEY: RS },
    },
  );
  // The stub really did receive (and echo) the secrets.
  const seen = readFileSync(path.join(dir, "stdin.log"), "utf8");
  assert.ok(seen.includes(PH) && seen.includes(RS));

  const all = `${res.stdout}\n${res.stderr}`;
  assert.equal(res.status, 1);
  assert.match(all, /Next: fix "Vercel env vars"/);
  assert.match(all, /POSTHOG_PERSONAL_API_KEY: exit 1/);
  assert.match(all, /RESEND_API_KEY: exit 1/);
  assert.match(all, /POSTHOG_PROJECT_ID: exit 1/);
  for (const frag of [PH, RS, "FAKEPH", "FAKERS", "SECRETXYZ", "123SECRET", "boom", "redacted"]) {
    assert.ok(!all.includes(frag), `output contains "${frag}"`);
  }
});

test("default path: an existing name is not overwritten and no overwrite flag is passed", async () => {
  const dir = makeStub(storeStub);
  writeFileSync(path.join(dir, "store", "RESEND_API_KEY"), "old-value");
  const res = await withPath(dir, () => writeVercelEnv(values, "preview", "acme-site"));
  const calls = readFileSync(path.join(dir, "calls.log"), "utf8").trim().split("\n");
  assert.equal(calls.length, VERCEL_ENV_NAMES.length);
  for (const c of calls) assert.ok(!c.includes("--force"), c);
  assert.equal(readFileSync(path.join(dir, "store", "RESEND_API_KEY"), "utf8"), "old-value");
  assert.equal(res.ok, false);
  assert.deepEqual(res.failures, [
    "RESEND_API_KEY: exit 1, already exists in preview and was not changed. Pass --replace-vercel to overwrite it",
  ]);
  assert.ok(!res.written.includes("RESEND_API_KEY"));
});

test("replace path: --force is passed and the existing name is overwritten", async () => {
  const dir = makeStub(storeStub);
  writeFileSync(path.join(dir, "store", "RESEND_API_KEY"), "old-value");
  const res = await withPath(dir, () => writeVercelEnv(values, "preview", "acme-site", undefined, undefined, true));
  const calls = readFileSync(path.join(dir, "calls.log"), "utf8").trim().split("\n");
  assert.equal(calls.length, VERCEL_ENV_NAMES.length);
  for (const c of calls) assert.ok(c.split(" ").includes("--force"), c);
  assert.equal(readFileSync(path.join(dir, "store", "RESEND_API_KEY"), "utf8"), values.RESEND_API_KEY);
  assert.equal(res.ok, true);
  assert.equal(res.written.length, VERCEL_ENV_NAMES.length);
});

test("missing CLI fails clearly and runs nothing else", async () => {
  const { runner, calls } = fakeRunner(() => ({ code: 1, stdout: "", stderr: "" }));
  const res = await writeVercelEnv(values, "preview", "acme-site", runner);
  assert.equal(res.ok, false);
  assert.deepEqual(res.failures, ["Vercel CLI not found on PATH"]);
  assert.equal(calls.length, 1);
});
