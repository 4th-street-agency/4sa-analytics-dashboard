import { chmod, mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";

/** Renders NAME=value lines; values with shell-special characters are double-quoted. */
export function renderSecretsFile(values: Record<string, string>): string {
  const lines = Object.entries(values).map(([name, value]) => {
    const safe = /^[A-Za-z0-9_.,:/@+-]*$/.test(value);
    const rendered = safe ? value : `"${value.replace(/[\\"$`]/g, "\\$&")}"`;
    return `${name}=${rendered}`;
  });
  return lines.join("\n") + "\n";
}

export interface WriteSecretsArgs {
  homeDir: string;
  client: string;
  values: Record<string, string>;
  overwrite?: boolean;
}

export async function writeSecretsFile(args: WriteSecretsArgs): Promise<string> {
  const dir = path.join(args.homeDir, ".secrets");
  const file = path.join(dir, `${args.client}.env`);
  const dirExists = await stat(dir).then(() => true, () => false);
  if (!dirExists) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
  }
  // "wx" fails if the file exists; without overwrite we refuse to replace it.
  try {
    await writeFile(file, renderSecretsFile(args.values), { mode: 0o600, flag: args.overwrite ? "w" : "wx" });
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "EEXIST") {
      throw new Error(`${file} already exists. Re-run with --overwrite to replace it.`);
    }
    throw err;
  }
  await chmod(file, 0o600);
  return file;
}
