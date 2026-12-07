/**
 * Creates a new testnet service wallet locally: prints 24 words and the address.
 *
 *   pnpm --filter @spirit/contracts wallet:new
 *
 * Nothing is sent or saved. Keep the words in a password manager and put them
 * into the TON_SERVICE_WALLET_MNEMONIC secret; send the address to the testnet faucet.
 */
import { mnemonicNew } from "@ton/crypto";
import { serviceWalletFromMnemonic } from "./service-wallet.js";

const mnemonic = await mnemonicNew(24);
const { wallet } = await serviceWalletFromMnemonic(mnemonic, "v5");
const address = wallet.address.toString({ testOnly: true, bounceable: false });

console.log("New testnet service wallet (W5)\n");
console.log("Mnemonic (24 words, keep secret, never commit):");
console.log(mnemonic.join(" "));
console.log("\nAddress for the faucet @testgiver_ton_bot:");
console.log(address);
console.log(`\nExplorer: https://testnet.tonviewer.com/${address}`);
