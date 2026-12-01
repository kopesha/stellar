import { Account, Asset, Keypair, type Operation } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  NoPathError,
  TESTNET,
  buildRepayment,
  createStellar,
  muxedAddressForLoan,
  quoteRepayment,
  txHashHex,
  withSlippage,
} from "../src/index.js";

const issuer = Keypair.random().publicKey();
const USDC = new Asset("USDC", issuer);
const KESX = new Asset("KESX", issuer);
const treasury = Keypair.random().publicKey();
const loanAddress = muxedAddressForLoan(treasury, 7);
const payer = Keypair.random();

const record = (amount: string, path: object[] = []) => ({ source_amount: amount, path });

function stubbed(records: object[]) {
  const asked: { source: Asset[]; dest: Asset; amount: string }[] = [];
  const server = {
    loadAccount: async (id: string) => new Account(id, "50"),
    strictReceivePaths: (source: Asset[], dest: Asset, amount: string) => {
      asked.push({ source, dest, amount });
      return { call: async () => ({ records }) };
    },
  };
  return { s: createStellar({ ...TESTNET, server: server as never, sleep: async () => {}, retryDelayMs: 0 }), asked };
}

describe("withSlippage", () => {
  it.each([
    ["390.0000000", 100, "393.9000000"],
    ["390.0000000", 0, "390.0000000"],
    ["1.0000000", 50, "1.0050000"],
    ["0.0000001", 100, "0.0000002"],
    ["12345.6789012", 250, "12654.3208738"],
  ])("%s plus %i bps is %s", (amount, bps, out) => {
    expect(withSlippage(amount, bps)).toBe(out);
  });

  it("always rounds the allowance up, never away", () => {
    expect(withSlippage("0.0000001", 1)).toBe("0.0000002");
  });

  it.each([-1, 1.5, NaN])("rejects %s", (bps) => {
    expect(() => withSlippage("1.0000000", bps)).toThrow(RangeError);
  });
});

describe("quoteRepayment", () => {
  it("asks for the exact amount to be delivered and takes the cheapest route", async () => {
    const { s, asked } = stubbed([record("400.0000000"), record("390.0000000"), record("395.5000000")]);
    const q = await quoteRepayment(s, { asset: USDC, amount: 3, payWith: KESX });
    expect(asked[0]!.amount).toBe("3.0000000");
    expect(asked[0]!.dest.equals(USDC)).toBe(true);
    expect(q).toMatchObject({ sendAmount: "390.0000000", sendMax: "393.9000000" });
    expect(q!.sendAsset.equals(KESX)).toBe(true);
  });

  it("compares costs as numbers, not text", async () => {
    const { s } = stubbed([record("90.0000000"), record("100.0000000")]);
    expect((await quoteRepayment(s, { asset: USDC, amount: 1, payWith: KESX }))!.sendAmount).toBe("90.0000000");
  });

  it("carries the intermediate assets of the route", async () => {
    const via = { asset_type: "credit_alphanum4", asset_code: "EURC", asset_issuer: issuer };
    const { s } = stubbed([record("100.0000000", [via, { asset_type: "native" }])]);
    const q = await quoteRepayment(s, { asset: USDC, amount: 1, payWith: KESX });
    expect(q!.path.map((a) => a.getCode())).toEqual(["EURC", "XLM"]);
  });

  it("applies a custom slippage", async () => {
    const { s } = stubbed([record("100.0000000")]);
    expect((await quoteRepayment(s, { asset: USDC, amount: 1, payWith: KESX, slippageBps: 300 }))!.sendMax).toBe("103.0000000");
  });

  it("is undefined when there is no route", async () => {
    const { s } = stubbed([]);
    expect(await quoteRepayment(s, { asset: USDC, amount: 1, payWith: KESX })).toBeUndefined();
  });
});

describe("buildRepayment", () => {
  it("pays the lender's asset straight to a loan's muxed address", async () => {
    const { s, asked } = stubbed([]);
    const { tx, quote } = await buildRepayment(s, { source: payer, destination: loanAddress, asset: USDC, amount: 5, memoText: "loan 7" });
    expect(quote).toBeUndefined();
    expect(asked).toEqual([]);
    const op = tx.operations[0] as Operation.Payment;
    expect(op).toMatchObject({ type: "payment", destination: loanAddress, amount: "5.0000000" });
    expect(op.asset.equals(USDC)).toBe(true);
    expect(tx.signatures).toHaveLength(1);
    expect(txHashHex(tx)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("pays in another asset with a path payment that delivers the exact amount", async () => {
    const { s } = stubbed([record("390.0000000")]);
    const { tx, quote } = await buildRepayment(s, { source: payer, destination: loanAddress, asset: USDC, amount: 3, payWith: KESX });
    const op = tx.operations[0] as Operation.PathPaymentStrictReceive;
    expect(op.type).toBe("pathPaymentStrictReceive");
    expect(op.destination).toBe(loanAddress);
    expect(op.destAmount).toBe("3.0000000");
    expect(op.destAsset.equals(USDC)).toBe(true);
    expect(op.sendAsset.equals(KESX)).toBe(true);
    expect(op.sendMax).toBe("393.9000000");
    expect(quote!.sendAmount).toBe("390.0000000");
    expect(tx.signatures).toHaveLength(1);
  });

  it("treats paying with the same asset as a plain payment, even through a different object", async () => {
    const { s, asked } = stubbed([]);
    const { tx } = await buildRepayment(s, { source: payer, destination: loanAddress, asset: USDC, amount: 1, payWith: new Asset("USDC", issuer) });
    expect(tx.operations[0]!.type).toBe("payment");
    expect(asked).toEqual([]);
  });

  it("stops with a clear error when nothing can deliver the amount", async () => {
    const { s } = stubbed([]);
    const err = await buildRepayment(s, { source: payer, destination: loanAddress, asset: USDC, amount: 3, payWith: KESX }).catch((e) => e);
    expect(err).toBeInstanceOf(NoPathError);
    expect(err.message).toContain("KESX");
  });

  it("accepts a plain G address and refuses nonsense, long memos and bad amounts", async () => {
    const { s } = stubbed([]);
    const base = { source: payer, asset: USDC, amount: 1 };
    await expect(buildRepayment(s, { ...base, destination: treasury })).resolves.toBeDefined();
    await expect(buildRepayment(s, { ...base, destination: "nope" })).rejects.toThrow(/G or M/);
    await expect(buildRepayment(s, { ...base, destination: loanAddress, memoText: "x".repeat(29) })).rejects.toThrow(/28 bytes/);
    await expect(buildRepayment(s, { ...base, destination: loanAddress, amount: 0 })).rejects.toThrow(RangeError);
  });
});
