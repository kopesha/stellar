import { describe, expect, it } from "vitest";
import { LIBRARY } from "../src/index.js";

describe("package", () => {
  it("exports from the entry point", () => {
    expect(LIBRARY).toBe("@kopesha/stellar");
  });
});
