import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import { StellarSubmitUncertainError, StellarTxError, TESTNET, createStellar, txHashHex } from "../src/index.js";

function signedTx(): Transaction {
  const kp = Keypair.random();
  const tx = new TransactionBuilder(new Account(kp.publicKey(), "1"), {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.payment({ destination: kp.publicKey(), asset: Asset.native(), amount: "1" }))
    .setTimeout(30)
    .build();
  tx.sign(kp);
  return tx;
}

const httpErr = (status: number, result_codes?: object) => ({
  response: { status, data: result_codes ? { extras: { result_codes } } : {} },
});

// minimal stand in for Horizon.Server
function fakeServer(submit: (tx: unknown) => Promise<unknown>, lookup: (hash: string) => Promise<unknown>) {
  return {
    submitTransaction: submit,
    transactions: () => ({ transaction: (hash: string) => ({ call: () => lookup(hash) }) }),
  } as never;
}

const notFound = () => Promise.reject(httpErr(404));
const fast = { sleep: async () => {}, retryDelayMs: 0 };

describe("txHashHex", () => {
  it("is 64 lowercase hex chars", () => {
    expect(txHashHex(signedTx())).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("submit", () => {
  it("returns hash and ledger on success", async () => {
    const tx = signedTx();
    const server = fakeServer(async () => ({ hash: "abc", ledger: 42 }), notFound);
    const s = createStellar({ ...TESTNET, server, ...fast });
    expect(await s.submit(tx)).toEqual({ hash: "abc", ledger: 42 });
  });

  it("retries a timeout and then succeeds", async () => {
    const tx = signedTx();
    const submit = vi
      .fn()
      .mockRejectedValueOnce(httpErr(504))
      .mockResolvedValueOnce({ hash: "h", ledger: 7 });
    const s = createStellar({ ...TESTNET, server: fakeServer(submit, notFound), ...fast });
    expect((await s.submit(tx)).ledger).toBe(7);
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it("stops retrying when a timed out tx turns out to have landed", async () => {
    const tx = signedTx();
    const submit = vi.fn().mockRejectedValue(httpErr(504));
    const lookup = async () => ({ ledger_attr: 99 });
    const s = createStellar({ ...TESTNET, server: fakeServer(submit, lookup), ...fast });
    const res = await s.submit(tx);
    expect(res.ledger).toBe(99);
    expect(res.hash).toBe(txHashHex(tx));
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("treats tx_bad_seq as success when the hash is already on chain", async () => {
    const tx = signedTx();
    const submit = vi.fn().mockRejectedValue(httpErr(400, { transaction: "tx_bad_seq" }));
    const s = createStellar({ ...TESTNET, server: fakeServer(submit, async () => ({ ledger_attr: 5 })), ...fast });
    expect((await s.submit(tx)).ledger).toBe(5);
  });

  it("fails fast on a definitive rejection with the result codes", async () => {
    const tx = signedTx();
    const submit = vi.fn().mockRejectedValue(httpErr(400, { transaction: "tx_failed", operations: ["op_underfunded"] }));
    const s = createStellar({ ...TESTNET, server: fakeServer(submit, notFound), ...fast });
    const err = await s.submit(tx).catch((e) => e);
    expect(err).toBeInstanceOf(StellarTxError);
    expect(err.resultCodes.operations).toEqual(["op_underfunded"]);
    expect(err.message).toContain("op_underfunded");
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("does not retry a plain 400", async () => {
    const tx = signedTx();
    const submit = vi.fn().mockRejectedValue(httpErr(400));
    const s = createStellar({ ...TESTNET, server: fakeServer(submit, notFound), ...fast });
    await expect(s.submit(tx)).rejects.toMatchObject({ response: { status: 400 } });
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("gives up as uncertain after max attempts", async () => {
    const tx = signedTx();
    const submit = vi.fn().mockRejectedValue(httpErr(503));
    const s = createStellar({ ...TESTNET, server: fakeServer(submit, notFound), maxAttempts: 3, ...fast });
    const err = await s.submit(tx).catch((e) => e);
    expect(err).toBeInstanceOf(StellarSubmitUncertainError);
    expect(err.attempts).toBe(3);
    expect(submit).toHaveBeenCalledTimes(3);
  });
});

describe("read", () => {
  const server = fakeServer(async () => ({}), notFound);

  it("retries a network failure then returns the value", async () => {
    const s = createStellar({ ...TESTNET, server, ...fast });
    const fn = vi.fn().mockRejectedValueOnce(new Error("socket hang up")).mockResolvedValueOnce("ok");
    expect(await s.read(fn)).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("retries a 503", async () => {
    const s = createStellar({ ...TESTNET, server, ...fast });
    const fn = vi.fn().mockRejectedValueOnce(httpErr(503)).mockResolvedValueOnce(1);
    expect(await s.read(fn)).toBe(1);
  });

  it("does not retry a 404", async () => {
    const s = createStellar({ ...TESTNET, server, ...fast });
    const fn = vi.fn().mockRejectedValue(httpErr(404));
    await expect(s.read(fn)).rejects.toMatchObject({ response: { status: 404 } });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("throws the last error after max attempts", async () => {
    const s = createStellar({ ...TESTNET, server, maxAttempts: 3, ...fast });
    const fn = vi.fn().mockRejectedValue(new Error("down"));
    await expect(s.read(fn)).rejects.toThrow("down");
    expect(fn).toHaveBeenCalledTimes(3);
  });
});
