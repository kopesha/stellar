import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { decodeMuxed, loanIdFromMuxed, muxedAddressForLoan, toMuxedId } from "../src/index.js";

const treasury = Keypair.random().publicKey();

describe("muxedAddressForLoan", () => {
  it("makes a 69 char M address", () => {
    const m = muxedAddressForLoan(treasury, 42);
    expect(m).toMatch(/^M[A-Z2-7]{68}$/);
  });

  it("encodes the account key then the id big endian, checked by hand", () => {
    const m = muxedAddressForLoan(treasury, 258);
    const raw = StrKey.decodeMed25519PublicKey(m);
    expect(raw.length).toBe(40);
    expect(Buffer.from(raw.subarray(0, 32))).toEqual(Buffer.from(StrKey.decodeEd25519PublicKey(treasury)));
    // 258 = 0x0102
    expect([...raw.subarray(32)]).toEqual([0, 0, 0, 0, 0, 0, 1, 2]);
  });

  it("gives each loan its own address on the same account", () => {
    expect(muxedAddressForLoan(treasury, 1)).not.toBe(muxedAddressForLoan(treasury, 2));
  });

  it("round trips ids including the largest uint64", () => {
    for (const id of [1n, 7n, 2n ** 53n + 1n, 18446744073709551615n]) {
      const d = decodeMuxed(muxedAddressForLoan(treasury, id));
      expect(d.baseAccount).toBe(treasury);
      expect(d.id).toBe(id);
    }
  });

  it("accepts numbers, bigints and digit strings alike", () => {
    const a = muxedAddressForLoan(treasury, 99);
    expect(muxedAddressForLoan(treasury, 99n)).toBe(a);
    expect(muxedAddressForLoan(treasury, "99")).toBe(a);
  });

  it("rejects a bad treasury address", () => {
    expect(() => muxedAddressForLoan("GNOPE", 1)).toThrow();
    expect(() => muxedAddressForLoan(muxedAddressForLoan(treasury, 1), 1)).toThrow();
  });
});

describe("toMuxedId", () => {
  it.each([0, -1, 1.5, NaN, 2 ** 53, "12a", "-3", "", 18446744073709551616n, 0n])("rejects %s", (bad) => {
    expect(() => toMuxedId(bad as never)).toThrow(RangeError);
  });
});

describe("loanIdFromMuxed", () => {
  it("returns the loan id for the treasury", () => {
    expect(loanIdFromMuxed(muxedAddressForLoan(treasury, 31), treasury)).toBe(31n);
  });

  it("ignores addresses on some other account", () => {
    const other = Keypair.random().publicKey();
    expect(loanIdFromMuxed(muxedAddressForLoan(other, 31), treasury)).toBeUndefined();
  });

  it("throws on a plain G address", () => {
    expect(() => loanIdFromMuxed(treasury, treasury)).toThrow();
  });
});
