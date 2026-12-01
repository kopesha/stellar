import { existsSync } from "node:fs";
import { Asset, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  TESTNET,
  assetBalance,
  buildPayment,
  checkRecipient,
  createStellar,
  fundWithFriendbot,
  muxedAddressForLoan,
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
