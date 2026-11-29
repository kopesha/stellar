import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";

export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

export function formatEnv(values: Record<string, string>, header?: string): string {
  const lines = Object.entries(values).map(([k, v]) => `${k}=${v}`);
  return (header ? header.split("\n").map((l) => `# ${l}`).join("\n") + "\n" : "") + lines.join("\n") + "\n";
}

export function readEnvFile(path: string): Record<string, string> {
  return existsSync(path) ? parseEnv(readFileSync(path, "utf8")) : {};
}

// owner only, the file holds secret keys
export function writeSecretFile(path: string, values: Record<string, string>, header?: string) {
  writeFileSync(path, formatEnv(values, header), { mode: 0o600 });
  chmodSync(path, 0o600);
}
