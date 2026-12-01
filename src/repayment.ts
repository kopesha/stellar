import { Asset, Keypair, Memo, Operation, StrKey, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { toStellarAmount } from "./payment.js";
import type { Stellar } from "./stellar.js";

export class NoPathError extends Error {
  constructor(from: Asset, to: Asset, amount: string) {
    super(`no path found to deliver ${amount} ${to.getCode()} by spending ${from.getCode()}`);
    this.name = "NoPathError";
  }
}

export interface RepaymentInput {
  source: Keypair;
  /** a loan's M... address, or a plain G address */
  destination: string;
  /** what the lender receives */
  asset: Asset;
  /** exactly this much arrives */
  amount: number | string;
  /** what the payer spends, defaults to the same asset as the lender receives */
  payWith?: Asset;
  /** extra the payer accepts to pay over the quote, in basis points, 100 is 1% */
  slippageBps?: number;
  memoText?: string;
  validForSeconds?: number;
}

export interface RepaymentQuote {
  sendAsset: Asset;
  /** the best price found right now */
  sendAmount: string;
  /** the most the payer can be charged, the network refuses the payment above this */
  sendMax: string;
  path: Asset[];
}

type Server = Pick<Stellar, "loadAccount" | "baseFee" | "passphrase" | "read" | "server">;

const toStroops = (amount: string) => BigInt(amount.replace(".", ""));
const fromStroops = (n: bigint) => `${n / 10_000_000n}.${(n % 10_000_000n).toString().padStart(7, "0")}`;

/** Adds the slippage allowance on top of a quote, rounding up so the allowance is never rounded away. */
export function withSlippage(amount: string, bps: number): string {
  if (!Number.isInteger(bps) || bps < 0) throw new RangeError("slippage must be a whole number of basis points");
  const s = toStroops(amount);
  return fromStroops((s * BigInt(10_000 + bps) + 9_999n) / 10_000n);
}

interface PathRecord {
  source_amount: string;
  path: { asset_type: string; asset_code?: string; asset_issuer?: string }[];
}

/** Finds what it costs to deliver an exact amount by spending another asset. Undefined if there is no route. */
export async function quoteRepayment(
  s: Pick<Stellar, "read" | "server">,
  input: { asset: Asset; amount: number | string; payWith: Asset; slippageBps?: number },
): Promise<RepaymentQuote | undefined> {
  const amount = toStellarAmount(input.amount);
  const res = await s.read(() => s.server.strictReceivePaths([input.payWith], input.asset, amount).call());
  const records = res.records as unknown as PathRecord[];
  if (records.length === 0) return undefined;

  // cheapest for the payer, compared as integers
  const best = records.reduce((a, b) => (toStroops(b.source_amount) < toStroops(a.source_amount) ? b : a));
  return {
    sendAsset: input.payWith,
    sendAmount: best.source_amount,
    sendMax: withSlippage(best.source_amount, input.slippageBps ?? 100),
    path: best.path.map((p) => (p.asset_type === "native" ? Asset.native() : new Asset(p.asset_code!, p.asset_issuer!))),
  };
}

/**
 * Builds a signed repayment. In the lender's asset it is a plain payment. In another asset it is a
 * path payment that spends the payer's asset and delivers an exact amount, so the loan is credited
 * the right sum whatever the exchange rate did in between.
 */
export async function buildRepayment(
  s: Server,
  input: RepaymentInput,
): Promise<{ tx: Transaction; quote?: RepaymentQuote }> {
  if (!StrKey.isValidEd25519PublicKey(input.destination) && !StrKey.isValidMed25519PublicKey(input.destination)) {
    throw new Error("destination is not a valid G or M address");
  }
  const amount = toStellarAmount(input.amount);
  if (input.memoText !== undefined && Buffer.byteLength(input.memoText) > 28) throw new RangeError("memo text is longer than 28 bytes");

  const payWith = input.payWith ?? input.asset;
  const direct = payWith.equals(input.asset);
  let quote: RepaymentQuote | undefined;
  if (!direct) {
    quote = await quoteRepayment(s, { asset: input.asset, amount, payWith, slippageBps: input.slippageBps });
    if (!quote) throw new NoPathError(payWith, input.asset, amount);
  }

  const builder = new TransactionBuilder(await s.loadAccount(input.source.publicKey()), {
    fee: s.baseFee,
    networkPassphrase: s.passphrase,
  })
    .addOperation(
      quote
        ? Operation.pathPaymentStrictReceive({
            sendAsset: quote.sendAsset,
            sendMax: quote.sendMax,
            destination: input.destination,
            destAsset: input.asset,
            destAmount: amount,
            path: quote.path,
          })
        : Operation.payment({ destination: input.destination, asset: input.asset, amount }),
    )
    .setTimeout(input.validForSeconds ?? 300);
  if (input.memoText) builder.addMemo(Memo.text(input.memoText));

  const tx = builder.build();
  tx.sign(input.source);
  return { tx, quote };
}
