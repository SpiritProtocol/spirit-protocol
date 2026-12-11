import { env } from "../../env.js";
import { MockPassportChainService } from "./mock.js";
import { TonPassportChainService } from "./ton.js";
import type { PassportChainService } from "./types.js";

export type { MintPassportRequest, OnChainPassport, PassportChainService } from "./types.js";
export { MockPassportChainService, mockAddress } from "./mock.js";

export function createPassportChainService(): PassportChainService {
  if (env.BLOCKCHAIN_MODE !== "real") return new MockPassportChainService();
  const missing = (["SPIRIT_REGISTRY_ADDRESS", "TON_SERVICE_WALLET_MNEMONIC"] as const).filter((key) => !env[key]);
  if (missing.length > 0) {
    throw new Error(`BLOCKCHAIN_MODE=real needs ${missing.join(", ")}`);
  }
  // A common mistake is pasting the wallet address here; it would silently derive another, empty wallet.
  const words = env.TON_SERVICE_WALLET_MNEMONIC!.trim().split(/\s+/);
  if (words.length !== 24) {
    throw new Error(
      `TON_SERVICE_WALLET_MNEMONIC must be the 24 secret words of the service wallet separated by spaces, got ${words.length} word(s). Do not put the wallet address there.`,
    );
  }
  return new TonPassportChainService({
    endpoint: env.TON_API_ENDPOINT,
    apiKey: env.TON_API_KEY,
    registryAddress: env.SPIRIT_REGISTRY_ADDRESS!,
    mnemonic: env.TON_SERVICE_WALLET_MNEMONIC!,
    walletVersion: env.TON_WALLET_VERSION,
  });
}
