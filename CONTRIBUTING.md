# Contributing to @kopesha/stellar

Thanks for helping. This library builds and reads payments that move real money in the connector, so it is
careful rather than quick. Kopesha is a small set of repositories, see the
[demo README](https://github.com/kopesha/demo) for how they fit together. This one only knows about Stellar.

## Set up

You need Node 22 or newer.

```sh
npm ci
npm run typecheck && npm run lint && npm test
```

Those three must pass before you open a pull request. `npm run build` compiles to `dist`.

The default tests use no network. To also run the tests that hit Horizon and Friendbot on testnet:

```sh
npm run bootstrap:testnet     # creates the testnet accounts, keys go to .env.testnet
STELLAR_LIVE=1 npm test
```

Friendbot and Horizon testnet are sometimes slow or flaky, so a failed live test is worth one retry before you
suspect your change. The live payout test skips itself when there is no `.env.testnet`.

## What a change needs

- **Tests, including the unhappy paths.** Anything that builds or reads a payment needs a test for what
  happens when the network fails halfway, when the same payment is read twice, and when the data is not what
  you expected. Look at `test/payment.test.ts` and `test/submit.test.ts` for the style.
- **Exact amounts.** Amounts are strings with at most 7 decimals, never floats. Do arithmetic on strings or
  integers in stroops.
- **Real data where there is any.** The fixtures in `test/fixtures/horizon` are recorded from Horizon. If you
  meet a response shape that is not covered, capture it and add it.
- **Checked against testnet** when it changes how a transaction is built or read. Several behaviours here
  (muxed ids on payments, path payments, retries after a timeout) were only learned by trying them.
- **Small commits** with a short message that says what changed.
- **No secrets** in code, tests, logs, issues or pull requests. Secret keys come from the environment and are
  never printed. `.env.testnet` is git ignored, keep it that way.

## Sending a pull request

1. Pick an issue, or open one first for anything large, and say you are taking it.
2. Fork the repository, branch from `main`, and keep the change to what the issue asks for.
3. Open a pull request that links the issue. Two checks run on it: `test` and `pr-safety`.
4. One maintainer approval is needed to merge.

`pr-safety` reads your diff without running your code. It blocks a pull request that adds something shaped like
a secret, changes where a dependency comes from, changes install scripts, changes dependencies without the
lockfile, or widens workflow permissions. It warns on other risky patterns for a maintainer to look at. If it
blocks a change you think is fine, say so in the pull request.

## Where help is wanted

The open issues are the list, written with acceptance criteria and the commands to run. Start with the ones
labelled
[good first issue](https://github.com/kopesha/stellar/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
They are small and well bounded. The larger ones cover things like SEP clients, claimable balance payouts,
sponsored reserves, fee bumps and signers that keep keys outside the process.

## Security

Never put a secret key in an issue, a pull request, a log or a test. If you find a security problem, tell the
maintainers privately before posting it.
