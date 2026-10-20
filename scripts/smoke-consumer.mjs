// Smoke test: pack the package, install it in a throwaway consumer, and
// check the exports map (types and runtime). Assumes `npm run build` ran.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

let failed = 0;
function report(ok, name, detail) {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
  if (!ok) {
    failed += 1;
    if (detail) console.log(detail.trimEnd());
  }
}

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? String(r.error) : ""}`;
  return { status: r.status, out };
}

const tmpDir = fs.mkdtempSync(os.tmpdir() + "/4sa-smoke-");

try {
  // 2. Pack into the tmp dir only.
  const packOut = execFileSync(
    npm,
    ["pack", "--pack-destination", tmpDir, "--ignore-scripts"],
    { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  const tarballName = packOut.trim().split(/\r?\n/).filter(Boolean).pop();
  const tarball = path.join(tmpDir, tarballName);
  report(fs.existsSync(tarball), "npm pack produces tarball", `got: ${tarballName}`);

  // 3. Consumer project and install.
  const consumer = path.join(tmpDir, "consumer");
  fs.mkdirSync(path.join(consumer, "src"), { recursive: true });
  fs.mkdirSync(path.join(consumer, "bad"), { recursive: true });
  fs.writeFileSync(
    path.join(consumer, "package.json"),
    JSON.stringify({ name: "smoke-consumer", version: "0.0.0", private: true, type: "module" }),
  );
  const install = run(
    npm,
    ["install", "--no-audit", "--no-fund", "--no-package-lock", tarball],
    consumer,
  );
  report(install.status === 0, "npm install tarball", install.out);
  if (install.status !== 0) throw new Error("install failed, cannot continue");

  // 4. Use the repo's TypeScript compiler.
  const require = createRequire(path.join(repoRoot, "package.json"));
  const tsc = path.join(path.dirname(require.resolve("typescript/package.json")), "lib", "tsc.js");
  const compilerOptions = {
    module: "NodeNext",
    moduleResolution: "NodeNext",
    target: "ES2022",
    strict: true,
    noEmit: true,
    skipLibCheck: false,
    types: [],
  };
  fs.writeFileSync(
    path.join(consumer, "tsconfig.json"),
    JSON.stringify({ compilerOptions, include: ["src/**/*.ts"] }),
  );
  fs.writeFileSync(
    path.join(consumer, "tsconfig.bad.json"),
    JSON.stringify({ compilerOptions, include: ["bad/bad-root.ts"] }),
  );

  // 5. PASS case: types resolve through the exports map.
  fs.writeFileSync(
    path.join(consumer, "src", "good.ts"),
    [
      'import { isAllowed } from "@4sa/analytics/core";',
      'import { defineTheme } from "@4sa/analytics/theme";',
      "export const a = typeof isAllowed;",
      "export const b = typeof defineTheme;",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(consumer, "src", "good-cli.ts"),
    [
      'import { ENV } from "@4sa/analytics/cli";',
      "export const c = typeof ENV;",
      "",
    ].join("\n"),
  );
  const good = run(process.execPath, [tsc, "-p", "tsconfig.json"], consumer);
  report(good.status === 0, "tsc compiles core, theme and cli imports", good.out);

  // 6. FAIL case: bare root import must not resolve.
  // Named import: a bare side-effect import is not checked by tsc without noUncheckedSideEffectImports.
  fs.writeFileSync(
    path.join(consumer, "bad", "bad-root.ts"),
    'import { isAllowed } from "@4sa/analytics";\nexport const x = isAllowed;\n',
  );
  const bad = run(process.execPath, [tsc, "-p", "tsconfig.bad.json"], consumer);
  report(
    bad.status !== 0 && bad.status !== null,
    "tsc rejects bare root import",
    `tsc exited ${bad.status}\n${bad.out}`,
  );

  const rootImport = run(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'import("@4sa/analytics").then(() => { console.log("RESOLVED"); }, (e) => { console.log("CODE=" + e.code); })',
    ],
    consumer,
  );
  report(
    rootImport.out.includes("CODE=ERR_PACKAGE_PATH_NOT_EXPORTED"),
    "runtime bare root import fails with ERR_PACKAGE_PATH_NOT_EXPORTED",
    rootImport.out,
  );

  // 7. RUNTIME PASS.
  fs.writeFileSync(
    path.join(consumer, "runtime.mjs"),
    [
      'const core = await import("@4sa/analytics/core");',
      'const theme = await import("@4sa/analytics/theme");',
      'const cli = await import("@4sa/analytics/cli");',
      'console.log("core.isAllowed=" + typeof core.isAllowed);',
      'console.log("theme.defineTheme=" + typeof theme.defineTheme);',
      'console.log("cli.ENV=" + typeof cli.ENV);',
      "",
    ].join("\n"),
  );
  const rt = run(process.execPath, ["runtime.mjs"], consumer);
  report(
    rt.status === 0 && rt.out.includes("core.isAllowed=function"),
    "runtime import @4sa/analytics/core",
    rt.out,
  );
  report(
    rt.status === 0 && rt.out.includes("theme.defineTheme=function"),
    "runtime import @4sa/analytics/theme",
    rt.out,
  );
  report(
    rt.status === 0 && /cli\.ENV=(object|function)/.test(rt.out),
    "runtime import @4sa/analytics/cli",
    rt.out,
  );
} catch (err) {
  report(false, "uncaught error", err instanceof Error ? err.message : String(err));
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

if (failed === 0) {
  console.log("SMOKE: PASS");
} else {
  console.log(`SMOKE: FAIL (${failed} failed)`);
  process.exitCode = 1;
}
