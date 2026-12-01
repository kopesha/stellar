import { Asset, Keypair, Memo, Operation, StrKey, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import type { Stellar } from "./stellar.js";

const MAX_STROOPS = 9_223_372_036_854_775_807n;

/**
 * Turns 12.5, "12.50" or 12.5000001 into a Stellar amount string, 7 decimals at most.
 * Strings are read exactly, never through a float. A string with more than 7 decimals is
 * refused rather than rounded, because rounding money should be a decision, not an accident.
 */
export function toStellarAmount(value: number | string): string {
  let whole: string;
  let frac: string;

  if (typeof value === "string") {
    const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(value.trim());
    if (!m) throw new RangeError(`amount must be a positive decimal with at most 7 places: ${value}`);
    whole = m[1]!;
    frac = (m[2] ?? "").padEnd(7, "0");
  } else {
    if (!Number.isFinite(value) || value <= 0) throw new RangeError(`amount must be positive: ${value}`);
    [whole, frac] = value.toFixed(7).split(".") as [string, string];
  }

  const stroops = BigInt(whole + frac);
  if (stroops < 1n) throw new RangeError(`amount is below one stroop: ${value}`);
  if (stroops > MAX_STROOPS) throw new RangeError(`amount is too large: ${value}`);
  return `${BigInt(whole)}.${frac}`;
}

export interface PaymentInput {
  source: Keypair;
  destination: string;
  asset: Asset;
  amount: number | string;
  /** shows up on explorers, 28 bytes at most */
  memoText?: string;
  /** seconds the signed tx stays valid for submission */
  validForSeconds?: number;
}

/**
 * Builds and signs one payment. The result can be stored as XDR and resubmitted
 * unchanged, the network will apply it at most once.
 */
export async function buildPayment(
  s: Pick<Stellar, "loadAccount" | "baseFee" | "passphrase">,
  input: PaymentInput,
): Promise<Transaction> {
  if (!StrKey.isValidEd25519PublicKey(input.destination)) throw new Error("destination is not a valid G address");
  const amount = toStellarAmount(input.amount);
  if (input.memoText !== undefined && Buffer.byteLength(input.memoText) > 28) {
    throw new RangeError("memo text is longer than 28 bytes");
  }

  const account = await s.loadAccount(input.source.publicKey());
  const builder = new TransactionBuilder(account, { fee: s.baseFee, networkPassphrase: s.passphrase })
    .addOperation(Operation.payment({ destination: input.destination, asset: input.asset, amount }))
    .setTimeout(input.validForSeconds ?? 300);
  if (input.memoText) builder.addMemo(Memo.text(input.memoText));

  const tx = builder.build();
  tx.sign(input.source);
  return tx;
}

/** Reads a stored envelope back, for resubmitting it unchanged. */
export function parseTransaction(xdr: string, passphrase: string): Transaction {
  const tx = TransactionBuilder.fromXDR(xdr, passphrase);
  if ("innerTransaction" in tx) throw new Error("expected a plain transaction, got a fee bump");
  return tx;
}

/**
 * True once the transaction can no longer land in a ledger. The grace period covers ledger close
 * and Horizon catching up, so a payment that landed at the last second is not mistaken for a
 * missing one and sent a second time.
 */
export function txExpired(tx: Transaction, graceSeconds = 60, nowMs = Date.now()): boolean {
  const max = Number(tx.timeBounds?.maxTime ?? 0);
  if (!max) return false;
  return nowMs / 1000 > max + graceSeconds;
}
