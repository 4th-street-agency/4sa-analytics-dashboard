import { spawn } from "node:child_process";
import { VERCEL_ENV_NAMES, type EnvName } from "../env-names.js";
import type { VercelTarget } from "./config.js";

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  stdin?: string;
  cwd?: string;
}

/** Injection point: tests pass a fake so no process is spawned. */
export type Runner = (cmd: string, args: string[], opts?: RunOptions) => Promise<RunResult>;

export const defaultRunner: Runner = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"], cwd: opts.cwd });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.stdin.on("error", () => {}); // child may exit before reading stdin
    child.on("error", (err) => resolve({ code: 127, stdout, stderr: stderr + err.message }));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(opts.stdin ?? "");
  });

export interface VercelWriteResult {
  ok: boolean;
  written: EnvName[];
  failures: string[];
}

// Matched against the child's output only to classify the failure. The output itself is never shown.
const ALREADY_EXISTS_RE = /already (exists|been added)/i;

/**
 * Runs `vercel env add <NAME> <target> --project <project> --yes` per name, value via stdin only.
 * The project is always named explicitly, never taken from a linked directory.
 * Without `replace` an existing name is left untouched (no --force). With `replace`, --force overwrites it.
 * The child's stdout and stderr are never echoed: it may print the value it read from stdin.
 */
export async function writeVercelEnv(
  values: Record<EnvName, string>,
  target: VercelTarget,
  project: string,
  runner: Runner = defaultRunner,
  cwd?: string,
  replace = false,
): Promise<VercelWriteResult> {
  const probe = await runner("sh", ["-c", "command -v vercel"]);
  if (probe.code !== 0) {
    return { ok: false, written: [], failures: ["Vercel CLI not found on PATH"] };
  }
  const written: EnvName[] = [];
  const failures: string[] = [];
  for (const name of VERCEL_ENV_NAMES) {
    const value = values[name];
    const args = ["env", "add", name, target, "--project", project, "--yes"];
    if (replace) args.push("--force");
    const res = await runner("vercel", args, { stdin: `${value}\n`, cwd });
    if (res.code === 0) {
      written.push(name);
    } else if (!replace && ALREADY_EXISTS_RE.test(`${res.stdout}\n${res.stderr}`)) {
      failures.push(
        `${name}: exit ${res.code ?? "null"}, already exists in ${target} and was not changed. Pass --replace-vercel to overwrite it`,
      );
    } else {
      failures.push(`${name}: exit ${res.code ?? "null"}`);
    }
  }
  return { ok: failures.length === 0, written, failures };
}
