import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatEnv, parseEnv, readEnvFile, writeSecretFile } from "../src/index.js";

describe("env files", () => {
  it("round trips values and skips comments and blanks", () => {
    const text = formatEnv({ A: "1", B: "two=2" }, "header line");
    expect(text.startsWith("# header line\n")).toBe(true);
    expect(parseEnv(text + "\n  # note\n\n")).toEqual({ A: "1", B: "two=2" });
  });

  it("writes secret files readable by the owner only", () => {
    const dir = mkdtempSync(join(tmpdir(), "kopesha-"));
    const file = join(dir, "env");
    writeSecretFile(file, { K: "v" });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).toContain("K=v");
    expect(readEnvFile(file)).toEqual({ K: "v" });
  });

  it("keeps the mode when rewriting an existing file", () => {
    const dir = mkdtempSync(join(tmpdir(), "kopesha-"));
    const file = join(dir, "env");
    writeSecretFile(file, { K: "1" });
    writeSecretFile(file, { K: "2" });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readEnvFile(file).K).toBe("2");
  });

  it("returns nothing for a missing file", () => {
    expect(readEnvFile("/nonexistent/kopesha.env")).toEqual({});
  });
});
