import { existsSync } from "node:fs";
import { Asset, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  TESTNET,
  assetBalance,
  buildPayment,
  checkRecipient,
  createStellar,
  fetchInboundPayments,
  fundWithFriendbot,
  muxedAddressForLoan,
  quoteRepayment,
  readAllPayments,
  readEnvFile,
  testnetAssets,
  txHashHex,
} from "../src/index.js";

// hits the real testnet and friendbot: STELLAR_LIVE=1 npm test
describe.skipIf(!process.env.STELLAR_LIVE)("live testnet", () => {
  it("funds an account and submits a payment to itself", async () => {
    const kp = Keypair.random();
    await fundWithFriendbot("https://friendbot.stellar.org", kp.publicKey());

    const s = createStellar(TESTNET);
    const account = await s.loadAccount(kp.publicKey());
    const tx = new TransactionBuilder(account, { fee: s.baseFee, networkPassphrase: s.passphrase })
      .addOperation(Operation.payment({ destination: kp.publicKey(), asset: Asset.native(), amount: "1" }))
      .setTimeout(60)
      .build();
    tx.sign(kp);

    const res = await s.submit(tx);
    expect(res.hash).toBe(txHashHex(tx));
    expect(res.ledger).toBeGreaterThan(0);
  }, 60_000);

  it("shows a payment to a muxed address with its id and base account", async () => {
    const payer = Keypair.random();
    const treasury = Keypair.random();
    for (const kp of [payer, treasury]) {
      await fundWithFriendbot("https://friendbot.stellar.org", kp.publicKey());
    }

    const s = createStellar(TESTNET);
    const loanId = 777;
    const muxed = muxedAddressForLoan(treasury.publicKey(), loanId);
    const tx = new TransactionBuilder(await s.loadAccount(payer.publicKey()), {
      fee: s.baseFee,
      networkPassphrase: s.passphrase,
    })
      .addOperation(Operation.payment({ destination: muxed, asset: Asset.native(), amount: "2" }))
      .setTimeout(60)
      .build();
    tx.sign(payer);
    const res = await s.submit(tx);

    const ops = await s.server.payments().forTransaction(res.hash).call();
    const op = ops.records[0] as unknown as { to: string; to_muxed?: string; to_muxed_id?: string };
    expect(op.to).toBe(treasury.publicKey());
    expect(op.to_muxed).toBe(muxed);
    expect(op.to_muxed_id).toBe(String(loanId));
  }, 90_000);
});

// needs the accounts from `npm run bootstrap:testnet`, keys stay inside this process
const keyFile = process.env.TESTNET_ENV_FILE ?? ".env.testnet";
describe.skipIf(!process.env.STELLAR_LIVE || !existsSync(keyFile))("live payout", () => {
  it("pays USDC from the treasury and finds it by hash", async () => {
    const env = readEnvFile(keyFile);
    const treasury = Keypair.fromSecret(env.TREASURY_SECRET!);
    const borrower = Keypair.fromSecret(env.BORROWER_SECRET!);
    const { usdc } = testnetAssets(Keypair.fromSecret(env.ISSUER_SECRET!).publicKey());

    const s = createStellar(TESTNET);
    expect(await checkRecipient(s, borrower.publicKey(), usdc)).toEqual({ ok: true });
    expect(await checkRecipient(s, Keypair.random().publicKey(), usdc)).toEqual({ ok: false, reason: "account_missing" });

    const before = assetBalance(await s.loadAccount(borrower.publicKey()), usdc);
    const tx = await buildPayment(s, {
      source: treasury,
      destination: borrower.publicKey(),
      asset: usdc,
      amount: 1.25,
      memoText: "kopesha live test",
    });
    const res = await s.submit(tx);
    expect(res.hash).toBe(txHashHex(tx));

    expect(await s.lookupTransaction(res.hash)).toMatchObject({ hash: res.hash });
    const after = assetBalance(await s.loadAccount(borrower.publicKey()), usdc);
    expect(after - before).toBeCloseTo(1.25, 7);
  }, 90_000);
});

// the two repayments below were made on testnet and stay there, so this checks the parser against live Horizon
describe.skipIf(!process.env.STELLAR_LIVE)("live payment feed", () => {
  const treasury = "GADI6NKSRUO3IUGSD4UZM2A3DIACU3YDMMFV5K3RJIL6CNARJYXUPFMY";
  const directTx = "254e2353c37711c89184a11668bd598dd4f78eb9c73ec984a44907d795579505";
  const pathTx = "cbd23238f81da36462a3579319fef9fcf92046d47a638ba764e5432d27d2f2b4";

  it("finds the repayments in the treasury's real history", async () => {
    const s = createStellar(TESTNET);
    const page = await fetchInboundPayments(s, treasury, { cursor: "0", limit: 200 });
    const direct = page.payments.find((p) => p.txHash === directTx);
    const path = page.payments.find((p) => p.txHash === pathTx);
    expect(direct).toMatchObject({ muxedId: "7", amount: "5.0000000", kind: "payment" });
    expect(path).toMatchObject({ muxedId: "7", amount: "3.0000000", sent: { assetCode: "KESX", amount: "390.0000000" } });
  }, 60_000);
});

// reads the real order book the bootstrap set up: 130 KESX per USDC
describe.skipIf(!process.env.STELLAR_LIVE)("live repayment quote", () => {
  it("prices a USDC repayment in KESX from the real order book", async () => {
    const issuer = "GCDYQWHRGYAWE3YOAF4MZVV4K3IN7XRK7JOEDA7SIS6Q7YMEGM46IUHM";
    const { usdc, local } = testnetAssets(issuer);
    const q = await quoteRepayment(createStellar(TESTNET), { asset: usdc, amount: 3, payWith: local });
    expect(q?.sendAmount).toBe("390.0000000");
    expect(q?.sendMax).toBe("393.9000000");
    expect(q?.path).toEqual([]);
  }, 60_000);
});

// the treasury from the earlier demo run: its payout and repayments are permanent on testnet
describe.skipIf(!process.env.STELLAR_LIVE)("live two direction history", () => {
  it("sees both the payout and the repayments in the old treasury's history", async () => {
    const all = await readAllPayments(createStellar(TESTNET), "GADI6NKSRUO3IUGSD4UZM2A3DIACU3YDMMFV5K3RJIL6CNARJYXUPFMY");
    const payout = all.find((p) => p.txHash === "76ba84a18bb189788da389fde0cb2973e444ac8915b749c8acf0273fa5354f73");
    const repayment = all.find((p) => p.txHash === "254e2353c37711c89184a11668bd598dd4f78eb9c73ec984a44907d795579505");
    expect(payout).toMatchObject({ direction: "out", amount: "25.0000000", assetCode: "USDC" });
    expect(repayment).toMatchObject({ direction: "in", amount: "5.0000000", muxedId: "7" });
  }, 90_000);
});
