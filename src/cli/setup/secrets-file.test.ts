import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { renderSecretsFile, writeSecretsFile } from "./secrets-file.js";

test("renderSecretsFile emits NAME=value lines and quotes unsafe values", () => {
  const out = renderSecretsFile({ A: "plain", B: "has space", C: 'q"$x' });
  assert.equal(out, 'A=plain\nB="has space"\nC="q\\"\\$x"\n');
});

test("write yields mode 600 and refuses overwrite without the overwrite option", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "secrets-test-"));
  try {
    const args = { homeDir: home, client: "acme", values: { A: "1" } };
    const file = await writeSecretsFile(args);
    assert.equal(file, path.join(home, ".secrets", "acme.env"));
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(path.dirname(file)).mode & 0o777, 0o700);
    await assert.rejects(() => writeSecretsFile(args), /--overwrite/);
    await writeSecretsFile({ ...args, values: { A: "2" }, overwrite: true });
    assert.equal(readFileSync(file, "utf8"), "A=2\n");
    assert.equal(statSync(file).mode & 0o777, 0o600);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
