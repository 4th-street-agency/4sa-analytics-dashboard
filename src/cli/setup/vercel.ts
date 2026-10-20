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

function scrub(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s) out = out.split(s).join("[redacted]");
  return out.trim().split("\n").filter(Boolean).pop()?.slice(0, 200) ?? "";
}

/**
 * Runs `vercel env add <NAME> <target> --project <project> --yes` per name, value via stdin only.
 * The project is always named explicitly, never taken from a linked directory.
 */
export async function writeVercelEnv(
  values: Record<EnvName, string>,
  target: VercelTarget,
  project: string,
  runner: Runner = defaultRunner,
  cwd?: string,
): Promise<VercelWriteResult> {
  const probe = await runner("sh", ["-c", "command -v vercel"]);
  if (probe.code !== 0) {
    return { ok: false, written: [], failures: ["Vercel CLI not found on PATH"] };
  }
  const written: EnvName[] = [];
  const failures: string[] = [];
  for (const name of VERCEL_ENV_NAMES) {
    const value = values[name];
    const res = await runner("vercel", ["env", "add", name, target, "--project", project, "--yes"], { stdin: `${value}\n`, cwd });
    if (res.code === 0) {
      written.push(name);
    } else {
      const line = scrub(res.stderr || res.stdout, Object.values(values));
      failures.push(`${name}: exit ${res.code ?? "null"}${line ? ` (${line})` : ""}`);
    }
  }
  return { ok: failures.length === 0, written, failures };
}
