import { createHash } from "node:crypto";
import type { MintPassportRequest, OnChainPassport, PassportChainService } from "./types.js";

/**
 * In-memory registry. A sent mint is "confirmed" on the next lookup, like a block
 * that lands between two polls. Test hooks simulate transfers and failures.
 */
export class MockPassportChainService implements PassportChainService {
  readonly network = "mock" as const;
  private readonly passports = new Map<string, OnChainPassport>(); // by chip hash
  private nextIndex = 0;
  readonly sent: MintPassportRequest[] = [];
  /** Test hook: the next sendMint throws this error. */
  failNextSend: Error | null = null;
  /** Test hook: sent mints never land (simulates a lost or bounced message). */
  dropMints = false;

  async sendMint(request: MintPassportRequest): Promise<void> {
    if (this.failNextSend) {
      const error = this.failNextSend;
      this.failNextSend = null;
      throw error;
    }
    this.sent.push(request);
    if (this.dropMints || this.passports.has(request.chipUidHash)) return; // the contract rejects a bound chip
    const itemIndex = this.nextIndex++;
    this.passports.set(request.chipUidHash, {
      itemIndex,
      address: mockAddress(`passport:${itemIndex}`),
      ownerAddress: request.ownerAddress,
      deployTxHash: createHash("sha256").update(`deploy:${itemIndex}`).digest("hex"),
    });
  }

  async findPassportByChip(chipUidHash: string): Promise<OnChainPassport | null> {
    return this.passports.get(chipUidHash) ?? null;
  }

  async getPassportOwner(passportAddress: string): Promise<string> {
    for (const passport of this.passports.values()) {
      if (passport.address === passportAddress) return passport.ownerAddress;
    }
    throw new Error(`No passport at ${passportAddress}`);
  }

  /** Test hook: a direct NFT transfer made outside the app. */
  transfer(passportAddress: string, newOwnerAddress: string) {
    for (const passport of this.passports.values()) {
      if (passport.address === passportAddress) passport.ownerAddress = newOwnerAddress;
    }
  }
}

/** Deterministic raw address for tests and demos. */
export function mockAddress(seed: string): string {
  return `0:${createHash("sha256").update(seed).digest("hex")}`;
}
