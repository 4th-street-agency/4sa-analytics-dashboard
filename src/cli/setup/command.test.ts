import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { registerSetupCommand } from "./command.js";

function setupCommand(): { program: Command; setup: Command } {
  const program = new Command();
  // Set before registering so the subcommand inherits them: throw instead of exiting, stay quiet.
  program.exitOverride().configureOutput({ writeErr: () => {}, writeOut: () => {} });
  registerSetupCommand(program);
  const setup = program.commands.find((c) => c.name() === "setup");
  assert.ok(setup);
  return { program, setup };
}

test("--force is rejected as an unknown option", async () => {
  const { program } = setupCommand();
  await assert.rejects(
    () => program.parseAsync(["node", "cli", "setup", "--force"]),
    (err: { code?: string }) => err.code === "commander.unknownOption",
  );
});

test("--overwrite is a known option and --force is not", () => {
  const { setup } = setupCommand();
  const flags = setup.options.map((o) => o.long);
  assert.ok(flags.includes("--overwrite"));
  assert.ok(!flags.includes("--force"));
  const parsed = setup.parseOptions(["--overwrite"]);
  assert.deepEqual(parsed.unknown, []);
  assert.equal(setup.opts<{ overwrite?: boolean }>().overwrite, true);
});

test("--skip-resend-check and --replace-vercel are known, off-by-default boolean options", () => {
  const { setup } = setupCommand();
  for (const long of ["--skip-resend-check", "--replace-vercel"]) {
    const opt = setup.options.find((o) => o.long === long);
    assert.ok(opt, long);
    assert.equal(opt.defaultValue, undefined);
    assert.equal(opt.required || opt.optional, false);
  }
  const parsed = setup.parseOptions(["--skip-resend-check", "--replace-vercel"]);
  assert.deepEqual(parsed.unknown, []);
  const opts = setup.opts<{ skipResendCheck?: boolean; replaceVercel?: boolean }>();
  assert.equal(opts.skipResendCheck, true);
  assert.equal(opts.replaceVercel, true);
});

test("non-interactive dry run succeeds with no secrets and no --vercel-project", () => {
  const cli = fileURLToPath(new URL("../index.js", import.meta.url));
  const home = mkdtempSync(path.join(os.tmpdir(), "setup-home-"));
  // Minimal env: neither secret is set and nothing real is inherited.
  const res = spawnSync(
    process.execPath,
    [
      cli,
      "setup",
      "--non-interactive",
      "--dry-run",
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
    ],
    { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "", HOME: home } },
  );
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  assert.match(res.stdout, /Dry run/);
  assert.doesNotMatch(res.stderr, /Missing required values/);
});

test("--posthog-host has no default value", () => {
  const { setup } = setupCommand();
  const opt = setup.options.find((o) => o.long === "--posthog-host");
  assert.ok(opt);
  assert.equal(opt.defaultValue, undefined);
});
