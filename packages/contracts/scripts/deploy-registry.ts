/**
 * Deploys SpiritRegistry to TON testnet from the Spirit service wallet.
 *
 *   TON_SERVICE_WALLET_MNEMONIC="word1 ... word24" \
 *   SPIRIT_METADATA_BASE_URL="https://<api-host>/metadata/" \
 *   pnpm --filter @spirit/contracts deploy:testnet
 *
 * The service wallet becomes the authority and the first verifier. The script is
 * idempotent: the registry address depends only on the code and the initial
 * config, so a second run reports the existing contract instead of redeploying.
 * The mnemonic is read from the environment only and never written anywhere.
 */
import { internal, SendMode, toNano } from "@ton/core";
import { mnemonicToPrivateKey } from "@ton/crypto";
import { TonClient, WalletContractV4, WalletContractV5R1 } from "@ton/ton";
import { loadCode } from "../wrappers/code.js";
import { SpiritRegistry } from "../wrappers/SpiritRegistry.js";

const TESTNET_ENDPOINT = "https://testnet.toncenter.com/api/v2/jsonRPC";
const TESTNET_GLOBAL_ID = -3;
const DEPLOY_VALUE = toNano("0.5");

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  if ((process.env.TON_NETWORK ?? "testnet") !== "testnet") {
    throw new Error("Release v1.2.0 deploys to testnet only (TON_NETWORK must be testnet).");
  }
  const endpoint = process.env.TON_API_ENDPOINT ?? TESTNET_ENDPOINT;
  if (!endpoint.includes("testnet")) {
    throw new Error(`TON_API_ENDPOINT does not look like a testnet endpoint: ${endpoint}`);
  }
  const metadataBaseUrl = requireEnv("SPIRIT_METADATA_BASE_URL").replace(/\/?$/, "/");
  const mnemonic = requireEnv("TON_SERVICE_WALLET_MNEMONIC").split(/\s+/);
  const keys = await mnemonicToPrivateKey(mnemonic);

  // Tonkeeper creates W5 (v5r1) wallets by default; set TON_WALLET_VERSION=v4 for older ones.
  const wallet =
    process.env.TON_WALLET_VERSION === "v4"
      ? WalletContractV4.create({ workchain: 0, publicKey: keys.publicKey })
      : WalletContractV5R1.create({
          publicKey: keys.publicKey,
          walletId: { networkGlobalId: TESTNET_GLOBAL_ID },
        });

  const client = new TonClient({ endpoint, apiKey: process.env.TON_API_KEY });
  const walletContract = client.open(wallet);
  const serviceAddress = wallet.address;

  const registry = SpiritRegistry.createFromConfig(
    {
      authority: serviceAddress,
      verifiers: [serviceAddress],
      collectionMetadataUrl: `${metadataBaseUrl}collection.json`,
      commonContentUrl: metadataBaseUrl,
      itemCode: loadCode("passport"),
      // Royalty for external marketplaces is 0% in this release (open question in the spec).
      royalty: { numerator: 0, denominator: 1000, royaltyAddress: serviceAddress },
    },
    loadCode("registry"),
  );

  const registryUrl = `https://testnet.tonviewer.com/${registry.address.toString({ testOnly: true })}`;
  console.log(`Service wallet: ${serviceAddress.toString({ testOnly: true, bounceable: false })}`);
  console.log(`Registry:       ${registry.address.toString({ testOnly: true })}`);

  if (await client.isContractDeployed(registry.address)) {
    console.log(`Already deployed: ${registryUrl}`);
    return;
  }

  const balance = await walletContract.getBalance();
  if (balance < DEPLOY_VALUE + toNano("0.05")) {
    throw new Error("The service wallet needs at least 0.55 test TON: get them from the testnet faucet bot.");
  }

  const seqno = await walletContract.getSeqno();
  await walletContract.sendTransfer({
    seqno,
    secretKey: keys.secretKey,
    sendMode: SendMode.PAY_GAS_SEPARATELY | SendMode.IGNORE_ERRORS,
    messages: [
      internal({
        to: registry.address,
        value: DEPLOY_VALUE,
        bounce: false,
        init: registry.init,
      }),
    ],
  });

  console.log("Deploy sent, waiting for the registry to appear...");
  for (let attempt = 0; attempt < 30; attempt++) {
    await sleep(3000);
    if (await client.isContractDeployed(registry.address)) {
      console.log(`Deployed: ${registryUrl}`);
      console.log(`Set SPIRIT_REGISTRY_ADDRESS=${registry.address.toString({ testOnly: true })} in the API secrets.`);
      return;
    }
  }
  throw new Error(`The registry did not appear in 90 s; check ${registryUrl}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
