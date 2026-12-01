import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  TESTNET,
  createStellar,
  fetchInboundPayments,
  fetchPayments,
  latestCursor,
  parseIncoming,
  parsePayment,
  readAllPayments,
} from "../src/index.js";

// the treasury's real payment history on testnet
const treasury = "GADI6NKSRUO3IUGSD4UZM2A3DIACU3YDMMFV5K3RJIL6CNARJYXUPFMY";
const history = JSON.parse(readFileSync(new URL("./fixtures/horizon/treasury-payments.json", import.meta.url), "utf8"));
const byType = (i: number) => history[i];

// history order: create_account, issuer funding, payout 1.25, payout 25, direct repayment, path repayment
const [createAccount, funding, payout1, payout2, direct, path] = [0, 1, 2, 3, 4, 5].map(byType);

function stubbed(pages: unknown[][]) {
  const calls: { cursor?: string; order?: string; limit?: number }[] = [];
  const server = {
    payments: () => {
      const q: { cursor?: string; order?: string; limit?: number } = {};
      calls.push(q);
      const b = {
        forAccount: () => b,
        cursor: (c: string) => ((q.cursor = c), b),
        order: (o: string) => ((q.order = o), b),
        limit: (n: number) => ((q.limit = n), b),
        call: async () => ({ records: pages.shift() ?? [] }),
      };
      return b;
    },
  };
  return { s: createStellar({ ...TESTNET, server: server as never, sleep: async () => {}, retryDelayMs: 0 }), calls };
}

describe("parseIncoming", () => {
  it("reads a direct repayment to a loan's muxed address", () => {
    expect(parseIncoming(direct, treasury)).toEqual({
      operationId: direct.id,
      txHash: "254e2353c37711c89184a11668bd598dd4f78eb9c73ec984a44907d795579505",
      cursor: direct.paging_token,
      kind: "payment",
      from: "GBAIFNSW63Z4V2WISV4APPI4NXKATNOU3WN7UHGP6O5EC6DF427B4CJ4",
      to: treasury,
      muxedId: "7",
      toMuxed: "MADI6NKSRUO3IUGSD4UZM2A3DIACU3YDMMFV5K3RJIL6CNARJYXUOAAAAAAAAAAAA7VIS",
      assetCode: "USDC",
      assetIssuer: "GCDYQWHRGYAWE3YOAF4MZVV4K3IN7XRK7JOEDA7SIS6Q7YMEGM46IUHM",
      amount: "5.0000000",
      paidAt: new Date("2026-12-01T00:41:06Z"),
    });
  });

  it("reads a path repayment, keeping what the borrower really paid", () => {
    const p = parseIncoming(path, treasury)!;
    expect(p.kind).toBe("path_payment_strict_receive");
    expect(p.muxedId).toBe("7");
    expect(p.amount).toBe("3.0000000");
    expect(p.assetCode).toBe("USDC");
    expect(p.sent).toEqual({
      assetCode: "KESX",
      assetIssuer: "GCDYQWHRGYAWE3YOAF4MZVV4K3IN7XRK7JOEDA7SIS6Q7YMEGM46IUHM",
      amount: "390.0000000",
    });
  });

  it("reads a plain payment with no muxed id as such", () => {
    const p = parseIncoming(funding, treasury)!;
    expect(p.amount).toBe("100000.0000000");
    expect(p.muxedId).toBeUndefined();
    expect(p).not.toHaveProperty("toMuxed");
  });

  it("ignores what the account sent, and operations that are not payments", () => {
    expect(parseIncoming(payout1, treasury)).toBeUndefined();
    expect(parseIncoming(payout2, treasury)).toBeUndefined();
    expect(parseIncoming(createAccount, treasury)).toBeUndefined();
  });

  it("ignores a payment addressed to some other account", () => {
    expect(parseIncoming(direct, "GBAIFNSW63Z4V2WISV4APPI4NXKATNOU3WN7UHGP6O5EC6DF427B4CJ4")).toBeUndefined();
  });

  it("ignores a failed transaction", () => {
    expect(parseIncoming({ ...direct, transaction_successful: false }, treasury)).toBeUndefined();
  });

  it("names native lumens XLM with no issuer", () => {
    const xlm = { ...direct, asset_type: "native", asset_code: undefined, asset_issuer: undefined };
    expect(parseIncoming(xlm, treasury)).toMatchObject({ assetCode: "XLM", assetIssuer: null });
  });

  it("keeps amounts as the exact strings Horizon gave", () => {
    expect(parseIncoming({ ...direct, amount: "0.0000001" }, treasury)!.amount).toBe("0.0000001");
  });
});

describe("fetchInboundPayments", () => {
  it("returns only inbound payments from a mixed page and a cursor past all of it", async () => {
    const { s, calls } = stubbed([history]);
    const page = await fetchInboundPayments(s, treasury, { cursor: "0" });
    expect(page.scanned).toBe(6);
    expect(page.payments.map((p) => p.operationId)).toEqual([funding.id, direct.id, path.id]);
    expect(page.nextCursor).toBe(path.paging_token);
    expect(calls[0]).toEqual({ cursor: "0", order: "asc", limit: 200 });
  });

  it("moves the cursor past records it skipped, so it does not read them forever", async () => {
    const { s } = stubbed([[payout1, payout2]]);
    const page = await fetchInboundPayments(s, treasury, { cursor: "5" });
    expect(page.payments).toEqual([]);
    expect(page.nextCursor).toBe(payout2.paging_token);
  });

  it("keeps the cursor where it was when nothing is new", async () => {
    const { s } = stubbed([[]]);
    expect(await fetchInboundPayments(s, treasury, { cursor: "777" })).toEqual({ payments: [], nextCursor: "777", scanned: 0 });
  });

  it("passes the page size through", async () => {
    const { s, calls } = stubbed([[]]);
    await fetchInboundPayments(s, treasury, { cursor: "1", limit: 25 });
    expect(calls[0]?.limit).toBe(25);
  });

  it("reads on from a cursor without repeating anything", async () => {
    const { s } = stubbed([history.slice(0, 3), history.slice(3)]);
    const a = await fetchInboundPayments(s, treasury, { cursor: "0" });
    const b = await fetchInboundPayments(s, treasury, { cursor: a.nextCursor });
    const ids = [...a.payments, ...b.payments].map((p) => p.operationId);
    expect(ids).toEqual([funding.id, direct.id, path.id]);
  });
});

describe("latestCursor", () => {
  it("is the newest operation's token, read newest first", async () => {
    const { s, calls } = stubbed([[path]]);
    expect(await latestCursor(s, treasury)).toBe(path.paging_token);
    expect(calls[0]).toMatchObject({ order: "desc", limit: 1 });
  });

  it("starts at zero for an account with no history", async () => {
    const { s } = stubbed([[]]);
    expect(await latestCursor(s, treasury)).toBe("0");
  });
});

describe("parsePayment", () => {
  it("reads what the account paid out, with who was paid", () => {
    const out = parsePayment(payout2, treasury)!;
    expect(out).toMatchObject({
      direction: "out",
      from: treasury,
      to: "GBAIFNSW63Z4V2WISV4APPI4NXKATNOU3WN7UHGP6O5EC6DF427B4CJ4",
      amount: "25.0000000",
      assetCode: "USDC",
      operationId: payout2.id,
      txHash: payout2.transaction_hash,
    });
  });

  it("reads inbound payments the same as before, marked as inbound", () => {
    expect(parsePayment(direct, treasury)).toEqual({ ...parseIncoming(direct, treasury), direction: "in" });
    expect(parsePayment(path, treasury)!.sent?.amount).toBe("390.0000000");
  });

  it("skips what is neither a payment nor involves the account", () => {
    expect(parsePayment(createAccount, treasury)).toBeUndefined();
    expect(parsePayment(direct, "GBAIFNSW63Z4V2WISV4APPI4NXKATNOU3WN7UHGP6O5EC6DF427B4CJ4")!.direction).toBe("out");
    expect(parsePayment(direct, "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")).toBeUndefined();
  });

  it("skips a failed transaction and a payment to oneself", () => {
    expect(parsePayment({ ...payout1, transaction_successful: false }, treasury)).toBeUndefined();
    expect(parsePayment({ ...payout1, to: treasury }, treasury)).toBeUndefined();
  });
});

describe("fetchPayments and readAllPayments", () => {
  it("returns both directions from a mixed page", async () => {
    const { s } = stubbed([history]);
    const page = await fetchPayments(s, treasury, { cursor: "0" });
    expect(page.payments.map((p) => [p.direction, p.amount])).toEqual([
      ["in", "100000.0000000"],
      ["out", "1.2500000"],
      ["out", "25.0000000"],
      ["in", "5.0000000"],
      ["in", "3.0000000"],
    ]);
    expect(page.nextCursor).toBe(path.paging_token);
  });

  it("reads the whole history across pages", async () => {
    const { s, calls } = stubbed([history.slice(0, 2), history.slice(2, 4), history.slice(4, 6), []]);
    const all = await readAllPayments(s, treasury, { pageSize: 2 });
    expect(all.map((p) => p.operationId)).toEqual([funding.id, payout1.id, payout2.id, direct.id, path.id]);
    expect(calls.map((c) => c.cursor)).toEqual(["0", history[1].paging_token, history[3].paging_token, path.paging_token]);
  });

  it("stops after a short page and returns nothing for an empty account", async () => {
    const one = stubbed([history]);
    expect((await readAllPayments(one.s, treasury)).length).toBe(5);
    expect(one.calls).toHaveLength(1);
    const none = stubbed([[]]);
    expect(await readAllPayments(none.s, treasury)).toEqual([]);
  });
});
