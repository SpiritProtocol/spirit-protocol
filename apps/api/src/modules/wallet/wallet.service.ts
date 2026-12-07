import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { WalletDto } from "@spirit/shared";
import { AppError } from "../../lib/errors.js";
import { testnetExplorerUrl, toFriendlyTestnetAddress, toRawTonAddress } from "../../lib/ton-address.js";
import type { PassportsService } from "../passports/passports.service.js";
import { verifyTonProof, type TonProof, type TonProofFailure } from "./ton-proof.js";

export const TESTNET_CHAIN_ID = "-3";

export interface WalletConfig {
  allowedDomains: string[];
  payloadTtlMs: number;
  proofMaxAgeSeconds: number;
}

export interface LinkWalletInput {
  address: string;
  network: string;
  stateInit: string;
  proof: TonProof;
}

const FAILURE_MESSAGES: Record<TonProofFailure, string> = {
  STATE_INIT_MISMATCH: "The wallet data does not match the address",
  UNSUPPORTED_WALLET: "This wallet type is not supported; use Tonkeeper or another standard wallet",
  DOMAIN_NOT_ALLOWED: "The proof was signed for another site",
  PROOF_EXPIRED: "The proof has expired; connect the wallet again",
  BAD_SIGNATURE: "The wallet signature is invalid",
};

/**
 * Links a TON wallet to a user through TON Connect ton_proof: the backend issues a
 * one-time payload, the wallet signs it, and the backend checks the signature
 * before trusting the address. The frontend's word about the address is never enough.
 */
export class WalletService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly passports: PassportsService,
    private readonly config: WalletConfig,
  ) {}

  async issuePayload(userId: string): Promise<{ payload: string; expiresAt: string }> {
    const payload = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + this.config.payloadTtlMs);
    await this.prisma.walletProofPayload.create({ data: { payload, userId, expiresAt } });
    return { payload, expiresAt: expiresAt.toISOString() };
  }

  async link(userId: string, input: LinkWalletInput): Promise<WalletDto> {
    if (input.network !== TESTNET_CHAIN_ID) {
      throw AppError.badRequest("Switch the wallet to testnet: this release works on TON testnet only");
    }

    // Consume the payload first and atomically: it is single-use even under concurrent requests.
    const consumed = await this.prisma.walletProofPayload.updateMany({
      where: { payload: input.proof.payload, userId, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (consumed.count === 0) {
      throw AppError.badRequest("The connection request is unknown, expired or already used; try again");
    }

    const address = toRawTonAddress(input.address);
    const result = verifyTonProof({
      address,
      stateInit: input.stateInit,
      proof: input.proof,
      allowedDomains: this.config.allowedDomains,
      maxAgeSeconds: this.config.proofMaxAgeSeconds,
    });
    if (!result.ok) throw AppError.badRequest(FAILURE_MESSAGES[result.reason]);

    const holder = await this.prisma.user.findUnique({ where: { walletAddress: address } });
    if (holder && holder.id !== userId) {
      throw AppError.conflict("This wallet is already linked to another Spirit account");
    }
    try {
      await this.prisma.user.update({ where: { id: userId }, data: { walletAddress: address } });
    } catch (error) {
      if ((error as { code?: string }).code === "P2002") {
        throw AppError.conflict("This wallet is already linked to another Spirit account");
      }
      throw error;
    }

    await this.passports.onOwnerWalletLinked(userId);
    return this.get(userId);
  }

  /** Already minted passports stay in the wallet; queued mints go back to waiting. */
  async unlink(userId: string): Promise<WalletDto> {
    await this.prisma.user.update({ where: { id: userId }, data: { walletAddress: null } });
    await this.prisma.artwork.updateMany({
      where: { currentOwnerId: userId, chainStatus: "MINTING", mintSentAt: null },
      data: { chainStatus: "AWAITING_WALLET" },
    });
    return this.get(userId);
  }

  async get(userId: string): Promise<WalletDto> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.walletAddress) return { address: null, friendlyAddress: null, network: "testnet", passports: [] };

    const artworks = await this.prisma.artwork.findMany({
      where: { currentOwnerId: userId, passportAddress: { not: null } },
      orderBy: { passportItemIndex: "asc" },
    });
    return {
      address: user.walletAddress,
      friendlyAddress: toFriendlyTestnetAddress(user.walletAddress, false),
      network: "testnet",
      passports: artworks.map((artwork) => ({
        artworkId: artwork.id,
        spiritId: artwork.spiritId,
        title: artwork.title,
        passportAddress: artwork.passportAddress!,
        explorerUrl: testnetExplorerUrl(artwork.passportAddress!),
        heldByThisWallet: artwork.chainOwnerAddress === user.walletAddress,
      })),
    };
  }
}
