import { mnemonicToPrivateKey } from "@ton/crypto";
import { WalletContractV4, WalletContractV5R1 } from "@ton/ton";

export const TESTNET_GLOBAL_ID = -3;

/**
 * The Spirit service wallet for testnet. W5 (v5r1) by default, as Tonkeeper and
 * `wallet:new` create; TON_WALLET_VERSION=v4 for an older v4 wallet.
 */
export async function serviceWalletFromMnemonic(mnemonic: string[], version = process.env.TON_WALLET_VERSION) {
  const keys = await mnemonicToPrivateKey(mnemonic);
  const wallet =
    version === "v4"
      ? WalletContractV4.create({ workchain: 0, publicKey: keys.publicKey })
      : WalletContractV5R1.create({ publicKey: keys.publicKey, walletId: { networkGlobalId: TESTNET_GLOBAL_ID } });
  return { keys, wallet };
}
