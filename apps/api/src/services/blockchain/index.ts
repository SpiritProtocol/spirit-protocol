import { MockBlockchainService } from "./mock.js";
import type { BlockchainService } from "./types.js";

export type { BlockchainRecord, BlockchainService } from "./types.js";

let singleton: BlockchainService | undefined;

export function createBlockchainService(): BlockchainService {
  // This service only stamps provenance events with a ledger-like record and stays a mock
  // in every mode. Real on-chain passports (BLOCKCHAIN_MODE=real) go through
  // services/passport-chain.
  // Singleton so the mock block number keeps incrementing realistically across requests.
  singleton ??= new MockBlockchainService();
  return singleton;
}
