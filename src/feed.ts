import type { Stellar } from "./stellar.js";

export type PaymentKind = "payment" | "path_payment_strict_receive" | "path_payment_strict_send";

/** A payment that arrived on the watched account. Amounts stay strings, they are money. */
export interface IncomingPayment {
  /** Horizon's operation id, unique per payment, the thing to deduplicate on */
  operationId: string;
  txHash: string;
  /** resume point: pass it back to read what came after this payment */
  cursor: string;
  kind: PaymentKind;
  from: string;
  /** the account itself, even when the payment was addressed to a muxed id on it */
  to: string;
  /** the id half of a muxed address (a uint64 as a decimal string), absent for a plain payment */
  muxedId?: string;
  toMuxed?: string;
  assetCode: string;
  /** null for XLM */
  assetIssuer: string | null;
  /** what the account received */
  amount: string;
  paidAt: Date;
  /** path payments only: what the payer actually spent to deliver that amount */
  sent?: { assetCode: string; assetIssuer: string | null; amount: string };
}

const KINDS = new Set<string>(["payment", "path_payment_strict_receive", "path_payment_strict_send"]);

// the fields of Horizon's operation records that we read, they differ by operation type
interface HorizonOp {
  id: string;
  paging_token: string;
  type: string;
  transaction_successful?: boolean;
  transaction_hash: string;
  created_at: string;
  from?: string;
  to?: string;
  to_muxed?: string;
  to_muxed_id?: string;
  asset_type?: string;
  asset_code?: string;
  asset_issuer?: string;
  amount?: string;
  source_amount?: string;
  source_asset_type?: string;
  source_asset_code?: string;
  source_asset_issuer?: string;
}

/** Turns one Horizon operation into an incoming payment, or undefined if it is not one for this account. */
export function parseIncoming(op: HorizonOp, account: string): IncomingPayment | undefined {
  if (!KINDS.has(op.type) || op.transaction_successful === false) return undefined;
  if (op.to !== account || op.from === account || op.amount === undefined || !op.from) return undefined;

  const native = op.asset_type === "native";
  const sent =
    op.source_amount === undefined
      ? undefined
      : {
          assetCode: op.source_asset_type === "native" ? "XLM" : (op.source_asset_code ?? ""),
          assetIssuer: op.source_asset_type === "native" ? null : (op.source_asset_issuer ?? null),
          amount: op.source_amount,
        };

  return {
    operationId: op.id,
    txHash: op.transaction_hash,
    cursor: op.paging_token,
    kind: op.type as PaymentKind,
    from: op.from,
    to: op.to,
    ...(op.to_muxed_id !== undefined ? { muxedId: op.to_muxed_id, toMuxed: op.to_muxed } : {}),
    assetCode: native ? "XLM" : (op.asset_code ?? ""),
    assetIssuer: native ? null : (op.asset_issuer ?? null),
    amount: op.amount,
    paidAt: new Date(op.created_at),
    ...(sent ? { sent } : {}),
  };
}

export interface FeedPage {
  payments: IncomingPayment[];
  /** where to continue, moves past every record it looked at, not only the payments */
  nextCursor: string;
  scanned: number;
}

type Reader = Pick<Stellar, "read" | "server">;

/** One page of the account's operations after a cursor, oldest first, keeping only inbound payments. */
export async function fetchInboundPayments(
  s: Reader,
  account: string,
  opts: { cursor: string; limit?: number },
): Promise<FeedPage> {
  const page = await s.read(() =>
    s.server.payments().forAccount(account).cursor(opts.cursor).order("asc").limit(opts.limit ?? 200).call(),
  );
  const records = page.records as unknown as HorizonOp[];
  const payments = records.flatMap((r) => parseIncoming(r, account) ?? []);
  return { payments, nextCursor: records.at(-1)?.paging_token ?? opts.cursor, scanned: records.length };
}

/** The cursor of the newest operation on the account, to start watching from now without replaying history. */
export async function latestCursor(s: Reader, account: string): Promise<string> {
  const page = await s.read(() => s.server.payments().forAccount(account).order("desc").limit(1).call());
  const newest = page.records[0] as unknown as HorizonOp | undefined;
  return newest?.paging_token ?? "0";
}
