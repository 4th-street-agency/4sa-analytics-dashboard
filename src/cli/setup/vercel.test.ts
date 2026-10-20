import assert from "node:assert/strict";
import { test } from "node:test";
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

test("failure message is scrubbed of the value", async () => {
  const { runner } = fakeRunner((c) =>
    c.cmd === "vercel"
      ? { code: 1, stdout: "", stderr: `Error: bad input ${values.RESEND_API_KEY} ${values.POSTHOG_PERSONAL_API_KEY}` }
      : { code: 0, stdout: "/usr/bin/vercel", stderr: "" },
  );
  const res = await writeVercelEnv(values, "production", "acme-site", runner);
  assert.equal(res.ok, false);
  const msg = res.failures.join("\n");
  assert.match(msg, /RESEND_API_KEY: exit 1/);
  assert.match(msg, /\[redacted\]/);
  for (const v of Object.values(values)) assert.ok(!msg.includes(v));
});

test("missing CLI fails clearly and runs nothing else", async () => {
  const { runner, calls } = fakeRunner(() => ({ code: 1, stdout: "", stderr: "" }));
  const res = await writeVercelEnv(values, "preview", "acme-site", runner);
  assert.equal(res.ok, false);
  assert.deepEqual(res.failures, ["Vercel CLI not found on PATH"]);
  assert.equal(calls.length, 1);
});
