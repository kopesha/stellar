import { Asset, Keypair, Operation, TransactionBuilder, type Horizon, type xdr } from "@stellar/stellar-sdk";
import type { Stellar } from "./stellar.js";

export const USDC_CODE = "USDC";
export const LOCAL_CODE = "KESX";
/** local stablecoin units per USDC on the demo order book */
export const LOCAL_PER_USDC = "130";

export interface TestnetKeys {
  issuer: Keypair;
  treasury: Keypair;
  borrower: Keypair;
  maker: Keypair;
}

export interface TestnetAssets {
  usdc: Asset;
  local: Asset;
}

export interface BootstrapOptions {
  friendbotUrl?: string;
  /** progress lines, only ever public keys and amounts */
  log?: (line: string) => void;
}

const TREASURY_USDC = 100_000;
const MAKER_USDC = 50_000;
const BORROWER_LOCAL = 20_000;

type Account = Horizon.AccountResponse;

function balanceOf(account: Account, asset: Asset): number {
  const b = account.balances.find(
    (x) => "asset_code" in x && x.asset_code === asset.getCode() && x.asset_issuer === asset.getIssuer(),
  );
  return b ? Number(b.balance) : 0;
}

function hasTrust(account: Account, asset: Asset): boolean {
  return account.balances.some(
    (x) => "asset_code" in x && x.asset_code === asset.getCode() && x.asset_issuer === asset.getIssuer(),
  );
}

// friendbot drops connections now and then, so retry before giving up
export async function fundWithFriendbot(baseUrl: string, address: string, attempts = 5) {
  let last: unknown;
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(`${baseUrl}/?addr=${encodeURIComponent(address)}`, {
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) return;
      last = new Error(`friendbot answered ${res.status}`);
      // 400 means the account already exists, which is fine
      if (res.status === 400) return;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 1500 * i));
  }
  throw new Error(`friendbot could not fund ${address}`, { cause: last });
}

export function testnetAssets(issuerPublic: string): TestnetAssets {
  return { usdc: new Asset(USDC_CODE, issuerPublic), local: new Asset(LOCAL_CODE, issuerPublic) };
}

export function generateTestnetKeys(): TestnetKeys {
  return {
    issuer: Keypair.random(),
    treasury: Keypair.random(),
    borrower: Keypair.random(),
    maker: Keypair.random(),
  };
}

/** Safe to run repeatedly: only creates or tops up what is missing. */
export async function bootstrapTestnet(
  s: Stellar,
  keys: TestnetKeys,
  opts: BootstrapOptions = {},
): Promise<TestnetAssets> {
  const log = opts.log ?? (() => {});
  const friendbot = opts.friendbotUrl ?? "https://friendbot.stellar.org";
  const assets = testnetAssets(keys.issuer.publicKey());

  async function load(kp: Keypair): Promise<Account> {
    try {
      return await s.loadAccount(kp.publicKey());
    } catch (e) {
      if ((e as { response?: { status?: number } }).response?.status !== 404) throw e;
    }
    await fundWithFriendbot(friendbot, kp.publicKey());
    log(`funded ${kp.publicKey()} through friendbot`);
    return s.loadAccount(kp.publicKey());
  }

  async function send(kp: Keypair, ops: xdr.Operation[]) {
    const b = new TransactionBuilder(await s.loadAccount(kp.publicKey()), {
      fee: s.baseFee,
      networkPassphrase: s.passphrase,
    });
    for (const op of ops) b.addOperation(op);
    const tx = b.setTimeout(60).build();
    tx.sign(kp);
    return s.submit(tx);
  }

  async function ensureTrust(kp: Keypair, wanted: Asset[]) {
    const acct = await load(kp);
    const missing = wanted.filter((a) => !hasTrust(acct, a));
    if (missing.length === 0) return;
    await send(kp, missing.map((asset) => Operation.changeTrust({ asset })));
    log(`${kp.publicKey()} trusts ${missing.map((a) => a.getCode()).join(", ")}`);
  }

  async function topUp(to: Keypair, asset: Asset, target: number) {
    const have = balanceOf(await s.loadAccount(to.publicKey()), asset);
    if (have >= target) return;
    const amount = (target - have).toFixed(7);
    await send(keys.issuer, [
      Operation.payment({ destination: to.publicKey(), asset, amount }),
    ]);
    log(`issued ${amount} ${asset.getCode()} to ${to.publicKey()}`);
  }

  await Promise.all([load(keys.issuer), load(keys.treasury), load(keys.borrower), load(keys.maker)]);

  await ensureTrust(keys.treasury, [assets.usdc]);
  await ensureTrust(keys.borrower, [assets.usdc, assets.local]);
  await ensureTrust(keys.maker, [assets.usdc, assets.local]);

  await topUp(keys.treasury, assets.usdc, TREASURY_USDC);
  await topUp(keys.maker, assets.usdc, MAKER_USDC);
  await topUp(keys.borrower, assets.local, BORROWER_LOCAL);

  // the maker sells USDC for the local stablecoin, which is what a repayment path crosses
  const offers = await s.read(() => s.server.offers().forAccount(keys.maker.publicKey()).call());
  const has = offers.records.some(
    (o) =>
      o.selling.asset_code === USDC_CODE &&
      o.selling.asset_issuer === assets.usdc.getIssuer() &&
      o.buying.asset_code === LOCAL_CODE,
  );
  if (!has) {
    await send(keys.maker, [
      Operation.manageSellOffer({
        selling: assets.usdc,
        buying: assets.local,
        amount: String(MAKER_USDC),
        price: LOCAL_PER_USDC,
        offerId: "0",
      }),
    ]);
    log(`maker ${keys.maker.publicKey()} offers USDC at ${LOCAL_PER_USDC} ${LOCAL_CODE} each`);
  }

  return assets;
}
