// Sets up the testnet accounts and assets the demo uses.
// Secret keys are kept in .env.testnet (owner read only) and never printed.
import { Keypair } from "@stellar/stellar-sdk";
import {
  LOCAL_PER_USDC,
  TESTNET,
  bootstrapTestnet,
  createStellar,
  readEnvFile,
  writeSecretFile,
} from "../src/index.js";

const FILE = process.env.TESTNET_ENV_FILE ?? ".env.testnet";
const NAMES = ["ISSUER", "TREASURY", "BORROWER", "MAKER"] as const;

const saved = readEnvFile(FILE);
const keys = Object.fromEntries(
  NAMES.map((n) => {
    const existing = saved[`${n}_SECRET`];
    return [n.toLowerCase(), existing ? Keypair.fromSecret(existing) : Keypair.random()];
  }),
) as Record<Lowercase<(typeof NAMES)[number]>, Keypair>;

// write before touching the network so a failed run never loses a generated key
writeSecretFile(
  FILE,
  Object.fromEntries(NAMES.map((n) => [`${n}_SECRET`, keys[n.toLowerCase() as keyof typeof keys].secret()])),
  "Testnet keys for the Kopesha demo. Do not commit, do not reuse on mainnet.",
);

const assets = await bootstrapTestnet(createStellar(TESTNET), keys, { log: (l) => console.log(l) });

console.log("\nPublic keys");
for (const n of NAMES) console.log(`  ${n.toLowerCase().padEnd(9)} ${keys[n.toLowerCase() as keyof typeof keys].publicKey()}`);
console.log(`\nUSDC  ${assets.usdc.getCode()}:${assets.usdc.getIssuer()}`);
console.log(`local ${assets.local.getCode()}:${assets.local.getIssuer()}  (${LOCAL_PER_USDC} per USDC)`);
console.log(`\nSecrets are in ${FILE}`);
