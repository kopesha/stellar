import type { Asset, Horizon } from "@stellar/stellar-sdk";
import type { Stellar } from "./stellar.js";

type Account = Horizon.AccountResponse;

const isThisAsset = (b: Account["balances"][number], asset: Asset) =>
  "asset_code" in b && b.asset_code === asset.getCode() && b.asset_issuer === asset.getIssuer();

export function hasTrustline(account: Account, asset: Asset): boolean {
  return account.balances.some((b) => isThisAsset(b, asset));
}

export function assetBalance(account: Account, asset: Asset): number {
  const b = account.balances.find((x) => isThisAsset(x, asset));
  return b ? Number(b.balance) : 0;
}

export type RecipientCheck =
  | { ok: true }
  | { ok: false; reason: "account_missing" | "no_trustline" };

/** Whether a payout of this asset can land at the address right now. */
export async function checkRecipient(s: Pick<Stellar, "loadAccount">, address: string, asset: Asset): Promise<RecipientCheck> {
  let account: Account;
  try {
    account = await s.loadAccount(address);
  } catch (e) {
    if ((e as { response?: { status?: number } }).response?.status === 404) {
      return { ok: false, reason: "account_missing" };
    }
    throw e;
  }
  return hasTrustline(account, asset) ? { ok: true } : { ok: false, reason: "no_trustline" };
}
