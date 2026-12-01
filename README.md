# @kopesha/stellar

Stellar helpers for lending in USDC: one muxed repayment address per loan, USDC payouts that can be
retried without paying twice, repayments in a local stablecoin that arrive as an exact amount of USDC,
and a reader for the payments that reach an account. It is the Stellar half of
[Kopesha](https://github.com/kopesha/demo) and builds on `@stellar/stellar-sdk`.

It is not on npm yet. Install it from GitHub, which builds it on install:

```sh
npm install git+https://github.com/kopesha/stellar.git#v0.1.0
```

## One address per loan

A muxed address is a sub-address of one Stellar account. Using the loan id as the muxed id means every
borrower pays the same treasury account, and each payment says which loan it is for.

```ts
import { loanIdFromMuxed, muxedAddressForLoan } from "@kopesha/stellar";

const address = muxedAddressForLoan(treasury, 7); // M... pay here
loanIdFromMuxed(address, treasury); // 7n
```

Loan ids go from 1 to 2^64 - 1. Zero is refused, it means "no id".

## Paying out without paying twice

`buildPayment` signs a transaction that can be stored as XDR and sent again unchanged, and the network
applies it at most once. Store it before you send it. After a failure, look the hash up before building
a new one, and only build a new one when the old one has certainly expired.

```ts
import { TESTNET, buildPayment, createStellar, parseTransaction, txExpired, txHashHex } from "@kopesha/stellar";

const stellar = createStellar(TESTNET);

const tx = await buildPayment(stellar, {
  source: treasuryKey,
  destination: borrower, // a G address
  asset: usdc,
  amount: 25,
  memoText: "kopesha loan 7",
});
const xdr = tx.toXDR(); // save this first

try {
  await stellar.submit(tx); // retries timeouts, treats tx_bad_seq as success if the hash is on the ledger
} catch (e) {
  // later: has it landed, or did it expire?
  const landed = await stellar.lookupTransaction(txHashHex(tx));
  const expired = txExpired(parseTransaction(xdr, stellar.passphrase));
}
```

Amounts are strings or numbers, never floats you computed. `toStellarAmount` reads a string exactly and
refuses more than 7 decimals instead of rounding money.

## Repaying in another currency

`buildRepayment` pays a loan's muxed address. If the borrower pays in the lender's asset it is a plain
payment. In another asset it is a path payment that spends the borrower's asset and delivers an exact
amount, with a cap on what the borrower can be charged.

```ts
import { buildRepayment } from "@kopesha/stellar";

const { tx, quote } = await buildRepayment(stellar, {
  source: borrowerKey,
  destination: address,
  asset: usdc, // the lender receives exactly 3 USDC
  amount: 3,
  payWith: kesx, // and the borrower pays in KESX
  slippageBps: 100, // up to 1% over the quote
});
// quote.sendAmount is the price now, quote.sendMax the most it can cost
```

It throws `NoPathError` when nothing on the order book can deliver the amount.

## Reading what arrived

```ts
import { fetchInboundPayments, latestCursor, readAllPayments } from "@kopesha/stellar";

// poll with a saved cursor
let cursor = await latestCursor(stellar, treasury); // or "0" for the whole history
const page = await fetchInboundPayments(stellar, treasury, { cursor, limit: 200 });
for (const p of page.payments) console.log(p.operationId, p.muxedId, p.amount, p.assetCode);
cursor = page.nextCursor; // moves past operations that were not payments too

// both directions, whole history, for reconciling
const all = await readAllPayments(stellar, treasury);
```

Each payment has a `muxedId` when it was addressed to a muxed address, its amount as an exact string, and
for a path payment `sent`, what the payer actually spent. The Horizon operation id is unique per payment,
which makes it the thing to deduplicate on.

## Testnet

`bootstrapTestnet` creates an issuer, a treasury, a borrower and a market maker, a test USDC and a test
local stablecoin (KESX), and an order book offer so path payments have something to cross. It is safe to
run again. `npm run bootstrap:testnet` runs it and keeps the secret keys in `.env.testnet`, mode 600,
never printed.

## Tests

```sh
npm test                    # unit tests, no network
STELLAR_LIVE=1 npm test     # also hits Horizon and Friendbot on testnet
```

The live payout test needs the accounts from `npm run bootstrap:testnet` and skips itself without them.

## License

Apache-2.0, see [LICENSE](LICENSE).
