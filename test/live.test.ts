import { Asset, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { TESTNET, createStellar, txHashHex } from "../src/index.js";

// hits the real testnet and friendbot: STELLAR_LIVE=1 npm test
describe.skipIf(!process.env.STELLAR_LIVE)("live testnet", () => {
  it("funds an account and submits a payment to itself", async () => {
    const kp = Keypair.random();
    const fb = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
    expect(fb.ok).toBe(true);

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
});
