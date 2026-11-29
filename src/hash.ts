import type { FeeBumpTransaction, Transaction } from "@stellar/stellar-sdk";

// tx.hash() is a Uint8Array, its own toString would not give hex
export function txHashHex(tx: Transaction | FeeBumpTransaction): string {
  return Buffer.from(tx.hash()).toString("hex");
}
