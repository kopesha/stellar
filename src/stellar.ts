import { Horizon, type FeeBumpTransaction, type Transaction } from "@stellar/stellar-sdk";
import { StellarSubmitUncertainError, StellarTxError, type ResultCodes } from "./errors.js";
import { txHashHex } from "./hash.js";
import type { NetworkConfig } from "./network.js";

export interface StellarOptions extends NetworkConfig {
  /** stroops per operation, a bit above the minimum so txs survive small surges */
  baseFee?: string;
  maxAttempts?: number;
  retryDelayMs?: number;
  /** swap in a fake in tests */
  server?: Horizon.Server;
  sleep?: (ms: number) => Promise<void>;
}

export interface SubmitResult {
  hash: string;
  ledger: number;
}

interface HorizonishError {
  response?: { status?: number; data?: { extras?: { result_codes?: ResultCodes } } };
}

function resultCodesOf(err: unknown): ResultCodes | undefined {
  return (err as HorizonishError)?.response?.data?.extras?.result_codes;
}

function statusOf(err: unknown): number | undefined {
  return (err as HorizonishError)?.response?.status;
}

export function createStellar(opts: StellarOptions) {
  const server = opts.server ?? new Horizon.Server(opts.horizonUrl);
  const maxAttempts = opts.maxAttempts ?? 4;
  const retryDelayMs = opts.retryDelayMs ?? 1000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  async function findTx(hash: string): Promise<SubmitResult | undefined> {
    try {
      const tx = await server.transactions().transaction(hash).call();
      return { hash, ledger: tx.ledger_attr };
    } catch (e) {
      if (statusOf(e) === 404) return undefined;
      return undefined;
    }
  }

  /**
   * Submits a signed tx. Resubmitting the same envelope is safe on Stellar, so
   * network errors and timeouts are retried, but first we check whether an
   * earlier attempt actually landed.
   */
  async function submit(tx: Transaction | FeeBumpTransaction): Promise<SubmitResult> {
    const hash = txHashHex(tx);
    let lastErr: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await server.submitTransaction(tx);
        return { hash: res.hash, ledger: res.ledger };
      } catch (e) {
        lastErr = e;
        const codes = resultCodesOf(e);
        const status = statusOf(e);

        if (codes) {
          // a bad sequence after a timeout usually means the first try went through
          if (codes.transaction === "tx_bad_seq") {
            const landed = await findTx(hash);
            if (landed) return landed;
          }
          const detail = [codes.transaction, ...(codes.operations ?? [])].filter(Boolean).join(", ");
          throw new StellarTxError(`tx ${hash} rejected: ${detail}`, codes, hash);
        }

        // 4xx without result codes is a malformed request, not worth retrying
        if (status !== undefined && status >= 400 && status < 500 && status !== 429) throw e;

        const landed = await findTx(hash);
        if (landed) return landed;
        if (attempt < maxAttempts) await sleep(retryDelayMs * attempt);
      }
    }
    throw new StellarSubmitUncertainError(hash, maxAttempts, lastErr);
  }

  /** Retries reads that fail on the network or with a 5xx, but not on a 404 or other client error. */
  async function read<T>(fn: () => Promise<T>): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await fn();
      } catch (e) {
        lastErr = e;
        const status = statusOf(e);
        if (status !== undefined && status >= 400 && status < 500 && status !== 429) throw e;
        if (attempt < maxAttempts) await sleep(retryDelayMs * attempt);
      }
    }
    throw lastErr;
  }

  return {
    server,
    passphrase: opts.passphrase,
    baseFee: opts.baseFee ?? "1000",
    read,
    /** Looks a transaction up by hash, undefined if the network has not recorded it. */
    lookupTransaction: findTx,
    loadAccount: (id: string) => read(() => server.loadAccount(id)),
    submit,
  };
}

export type Stellar = ReturnType<typeof createStellar>;
