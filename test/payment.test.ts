import { Account, Asset, Keypair, Operation, type Transaction } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  TESTNET,
  assetBalance,
  buildPayment,
  checkRecipient,
  createStellar,
  hasTrustline,
  muxedAddressForLoan,
  parseTransaction,
  toStellarAmount,
  txExpired,
  txHashHex,
} from "../src/index.js";

const issuer = Keypair.random().publicKey();
const USDC = new Asset("USDC", issuer);

const httpErr = (status: number) => ({ response: { status } });

function stubbed(server: Record<string, unknown>) {
  return createStellar({ ...TESTNET, server: server as never, sleep: async () => {}, retryDelayMs: 0, maxAttempts: 2 });
}

// what horizon returns for an account, trimmed to what the code reads
const accountWith = (id: string, balances: object[]) => ({ id, balances }) as never;
const usdcLine = (balance: string) => ({ asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: issuer, balance });
const xlm = { asset_type: "native", balance: "100.0000000" };

describe("toStellarAmount", () => {
  it.each([
    [12.5, "12.5000000"],
    ["12.50", "12.5000000"],
    [1.1, "1.1000000"],
    [100, "100.0000000"],
    [0.0000001, "0.0000001"],
    ["922337203685.4775807", "922337203685.4775807"],
    ["0001.5", "1.5000000"],
  ])("%s becomes %s", (input, out) => {
    expect(toStellarAmount(input)).toBe(out);
  });

  it("keeps a large exact string exact, where a float would not", () => {
    expect(toStellarAmount("922337203685.4775807")).toBe("922337203685.4775807");
    expect(toStellarAmount(922337203685.4775807)).not.toBe("922337203685.4775807");
  });

  it("refuses a string with more than 7 decimals instead of rounding it", () => {
    expect(() => toStellarAmount("1.12345678")).toThrow(RangeError);
  });

  it.each([0, -5, NaN, Infinity, "abc", "", "1e3", "-1", "0", "0.0000000", "922337203685.4775808", 1e-9, 1e13])("rejects %s", (bad) => {
    expect(() => toStellarAmount(bad)).toThrow(RangeError);
  });
});

describe("buildPayment", () => {
  const source = Keypair.random();
  const dest = Keypair.random().publicKey();
  const s = stubbed({ loadAccount: async (id: string) => new Account(id, "100") });

  it("builds one signed payment with the right fields", async () => {
    const tx = await buildPayment(s, { source, destination: dest, asset: USDC, amount: 40, memoText: "loan 7" });
    expect(tx.source).toBe(source.publicKey());
    expect(tx.sequence).toBe("101");
    expect(tx.fee).toBe(s.baseFee);
    expect(tx.operations).toHaveLength(1);
    const op = tx.operations[0] as Operation.Payment;
    expect(op.type).toBe("payment");
    expect(op.destination).toBe(dest);
    expect(op.amount).toBe("40.0000000");
    expect(op.asset.equals(USDC)).toBe(true);
    expect(Buffer.from(tx.memo.value as Uint8Array).toString()).toBe("loan 7");
  });

  it("signs it for real, so it can be stored and resubmitted", async () => {
    const tx = await buildPayment(s, { source, destination: dest, asset: USDC, amount: 1 });
    expect(tx.signatures).toHaveLength(1);
    expect(source.verify(Buffer.from(tx.hash()), Buffer.from(tx.signatures[0]!.signature.value))).toBe(true);
    expect(txHashHex(tx)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("expires after the requested time", async () => {
    const tx: Transaction = await buildPayment(s, { source, destination: dest, asset: USDC, amount: 1, validForSeconds: 120 });
    const left = Number(tx.timeBounds!.maxTime) - Math.floor(Date.now() / 1000);
    expect(left).toBeGreaterThan(100);
    expect(left).toBeLessThanOrEqual(121);
  });

  it("refuses a muxed or malformed destination, an oversize memo and a bad amount", async () => {
    const base = { source, asset: USDC, amount: 1 };
    await expect(buildPayment(s, { ...base, destination: "GNOPE" })).rejects.toThrow(/G address/);
    await expect(buildPayment(s, { ...base, destination: muxedAddressForLoan(dest, 3) })).rejects.toThrow(/G address/);
    await expect(buildPayment(s, { ...base, destination: dest, memoText: "x".repeat(29) })).rejects.toThrow(/28 bytes/);
    await expect(buildPayment(s, { ...base, destination: dest, amount: 0 })).rejects.toThrow(RangeError);
  });
});

describe("trustlines", () => {
  it("reads trustline and balance from an account", () => {
    const acct = accountWith("G1", [xlm, usdcLine("12.5000000")]);
    expect(hasTrustline(acct, USDC)).toBe(true);
    expect(assetBalance(acct, USDC)).toBe(12.5);
    expect(hasTrustline(acct, new Asset("USDC", Keypair.random().publicKey()))).toBe(false);
    expect(assetBalance(accountWith("G1", [xlm]), USDC)).toBe(0);
  });

  it("tells a ready borrower from one without a trustline or an account", async () => {
    const ready = stubbed({ loadAccount: async () => accountWith("G", [xlm, usdcLine("0.0000000")]) });
    const bare = stubbed({ loadAccount: async () => accountWith("G", [xlm]) });
    const missing = stubbed({ loadAccount: async () => Promise.reject(httpErr(404)) });
    expect(await checkRecipient(ready, "G", USDC)).toEqual({ ok: true });
    expect(await checkRecipient(bare, "G", USDC)).toEqual({ ok: false, reason: "no_trustline" });
    expect(await checkRecipient(missing, "G", USDC)).toEqual({ ok: false, reason: "account_missing" });
  });

  it("does not mistake a network failure for a missing account", async () => {
    const down = stubbed({ loadAccount: async () => Promise.reject(httpErr(503)) });
    await expect(checkRecipient(down, "G", USDC)).rejects.toMatchObject({ response: { status: 503 } });
  });
});

describe("lookupTransaction", () => {
  const server = (call: () => Promise<unknown>) => ({ transactions: () => ({ transaction: () => ({ call }) }) });

  it("finds a recorded transaction", async () => {
    const s = stubbed(server(async () => ({ ledger_attr: 321 })));
    expect(await s.lookupTransaction("ab".repeat(32))).toEqual({ hash: "ab".repeat(32), ledger: 321 });
  });

  it("returns undefined when the network has not seen it", async () => {
    const s = stubbed(server(async () => Promise.reject(httpErr(404))));
    expect(await s.lookupTransaction("cd".repeat(32))).toBeUndefined();
  });
});

describe("stored transactions", () => {
  const source = Keypair.random();
  const s = stubbed({ loadAccount: async (id: string) => new Account(id, "5") });
  const build = () => buildPayment(s, { source, destination: Keypair.random().publicKey(), asset: USDC, amount: 3, validForSeconds: 300 });

  it("comes back from xdr with the same hash and signature", async () => {
    const tx = await build();
    const back = parseTransaction(tx.toXDR(), TESTNET.passphrase);
    expect(txHashHex(back)).toBe(txHashHex(tx));
    expect(back.signatures).toHaveLength(1);
  });

  it("is not read back under the wrong network", async () => {
    const tx = await build();
    const other = parseTransaction(tx.toXDR(), "Some Other Network");
    expect(txHashHex(other)).not.toBe(txHashHex(tx));
  });

  it("is expired only after its time bound plus the grace period", async () => {
    const tx = await build();
    const max = Number(tx.timeBounds!.maxTime) * 1000;
    expect(txExpired(tx, 60, Date.now())).toBe(false);
    expect(txExpired(tx, 60, max + 30_000)).toBe(false);
    expect(txExpired(tx, 60, max + 61_000)).toBe(true);
  });

  it("never expires without an upper time bound", async () => {
    const tx = await build();
    const open = { timeBounds: { minTime: "0", maxTime: "0" } } as unknown as Transaction;
    expect(txExpired(open, 0, Date.now() + 1e12)).toBe(false);
    expect(tx).toBeDefined();
  });

  it("refuses to parse garbage", () => {
    expect(() => parseTransaction("not xdr", TESTNET.passphrase)).toThrow();
  });
});
