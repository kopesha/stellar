import { Account, MuxedAccount, StrKey } from "@stellar/stellar-sdk";

const MAX_UINT64 = 18446744073709551615n;

export type LoanId = number | bigint | string;

/** Loan ids become the 64 bit id of a muxed address. Zero is reserved, it means "no id". */
export function toMuxedId(loanId: LoanId): bigint {
  let id: bigint;
  if (typeof loanId === "bigint") {
    id = loanId;
  } else if (typeof loanId === "number") {
    if (!Number.isSafeInteger(loanId)) throw new RangeError(`loan id is not a safe integer: ${loanId}`);
    id = BigInt(loanId);
  } else {
    if (!/^[0-9]+$/.test(loanId)) throw new RangeError(`loan id is not a whole number: ${loanId}`);
    id = BigInt(loanId);
  }
  if (id < 1n || id > MAX_UINT64) throw new RangeError(`loan id out of range: ${id}`);
  return id;
}

/** The M... address a borrower pays to for one loan, all of them landing on the treasury account. */
export function muxedAddressForLoan(treasury: string, loanId: LoanId): string {
  if (!StrKey.isValidEd25519PublicKey(treasury)) throw new Error("treasury is not a valid G address");
  const id = toMuxedId(loanId);
  return new MuxedAccount(new Account(treasury, "0"), id.toString()).accountId();
}

export interface DecodedMuxed {
  baseAccount: string;
  id: bigint;
}

export function decodeMuxed(address: string): DecodedMuxed {
  if (!StrKey.isValidMed25519PublicKey(address)) throw new Error("not a valid muxed (M...) address");
  const m = MuxedAccount.fromAddress(address, "0");
  return { baseAccount: m.baseAccount().accountId(), id: BigInt(m.id()) };
}

/** Which loan a payment to this address is for. Returns undefined if it belongs to a different account. */
export function loanIdFromMuxed(address: string, treasury: string): bigint | undefined {
  const { baseAccount, id } = decodeMuxed(address);
  if (baseAccount !== treasury) return undefined;
  return id;
}
