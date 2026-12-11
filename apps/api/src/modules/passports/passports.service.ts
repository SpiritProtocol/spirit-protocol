import type { Artwork, PrismaClient } from "@prisma/client";
import { AppError } from "../../lib/errors.js";
import type { PassportChainService } from "../../services/passport-chain/index.js";
import type { ProvenanceService } from "../provenance/provenance.service.js";
import { buildPassportMetadata, metadataPath, sha256Hex } from "./metadata.js";

export interface PassportsConfig {
  publicApiUrl: string;
  mintTimeoutMs: number;
}

const RETRYABLE: Artwork["chainStatus"][] = ["NOT_MINTED", "AWAITING_WALLET", "FAILED"];
const MINTABLE_ARTWORK_STATUSES: Artwork["status"][] = ["VERIFIED", "LISTED", "SOLD"];

/**
 * Lifecycle of the on-chain Digital Artwork Passport:
 * NOT_MINTED → AWAITING_WALLET → MINTING → MINTED, or FAILED (retry from the admin panel).
 *
 * Requests only change the database; the chain worker (`tick`) sends one mint at a
 * time from the single service wallet and confirms it through the registry get-methods.
 * Every step re-reads the state, so a restart or a repeated tick never mints twice
 * (the registry also rejects a second passport for the same chip).
 */
export class PassportsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly provenance: ProvenanceService,
    private readonly chain: PassportChainService,
    private readonly config: PassportsConfig,
  ) {}

  /** Queues the mint, or parks the passport in AWAITING_WALLET until both wallets are known. */
  async requestMint(artworkId: string): Promise<void> {
    const artwork = await this.prisma.artwork.findUnique({
      where: { id: artworkId },
      include: { currentOwner: true },
    });
    if (!artwork) throw AppError.notFound("Artwork not found");
    if (!RETRYABLE.includes(artwork.chainStatus)) return; // already queued, minting or minted
    if (!MINTABLE_ARTWORK_STATUSES.includes(artwork.status)) {
      throw AppError.conflict("Only verified artworks get an on-chain passport");
    }

    const ready = Boolean(artwork.currentOwner?.walletAddress && artwork.artistWalletAddress);
    await this.prisma.artwork.updateMany({
      where: { id: artworkId, chainStatus: { in: RETRYABLE } },
      data: ready
        ? { chainStatus: "MINTING", mintSentAt: null, mintError: null }
        : { chainStatus: "AWAITING_WALLET", mintError: null },
    });
  }

  /** Admin: retry a FAILED mint. */
  async retry(artworkId: string): Promise<void> {
    const artwork = await this.prisma.artwork.findUnique({ where: { id: artworkId } });
    if (!artwork) throw AppError.notFound("Artwork not found");
    if (artwork.chainStatus !== "FAILED") throw AppError.conflict("Only a failed mint can be retried");
    await this.requestMint(artworkId);
  }

  /** Re-checks passports that were waiting for a wallet of this user (owner side). */
  async onOwnerWalletLinked(userId: string): Promise<void> {
    const waiting = await this.prisma.artwork.findMany({
      where: { currentOwnerId: userId, chainStatus: "AWAITING_WALLET" },
      select: { id: true },
    });
    for (const { id } of waiting) await this.requestMint(id);
  }

  /** Re-checks a waiting passport after its artist wallet or its owner changed. */
  async onArtistWalletChanged(artworkId: string): Promise<void> {
    const artwork = await this.prisma.artwork.findUnique({ where: { id: artworkId } });
    if (artwork?.chainStatus === "AWAITING_WALLET") await this.requestMint(artworkId);
  }

  /** One worker step: confirm sent mints, then send the next queued one. */
  async tick(now = new Date()): Promise<void> {
    await this.confirmSentMints(now);
    await this.sendNextMint();
  }

  async confirmSentMints(now = new Date()): Promise<void> {
    const sent = await this.prisma.artwork.findMany({
      where: { chainStatus: "MINTING", mintSentAt: { not: null } },
      orderBy: { mintSentAt: "asc" },
    });
    for (const artwork of sent) {
      const confirmed = await this.tryConfirm(artwork);
      if (!confirmed && now.getTime() - artwork.mintSentAt!.getTime() > this.config.mintTimeoutMs) {
        await this.fail(artwork.id, "The mint was not confirmed on-chain in time");
      }
    }
  }

  async sendNextMint(): Promise<void> {
    const artwork = await this.prisma.artwork.findFirst({
      where: { chainStatus: "MINTING", mintSentAt: null },
      orderBy: { updatedAt: "asc" },
      include: { currentOwner: true, images: true },
    });
    if (!artwork) return;

    if (!artwork.chipId) return this.fail(artwork.id, "The artwork has no verified chip");
    const ownerAddress = artwork.currentOwner?.walletAddress;
    if (!ownerAddress || !artwork.artistWalletAddress) {
      // A wallet was unlinked after the mint was queued.
      await this.prisma.artwork.update({ where: { id: artwork.id }, data: { chainStatus: "AWAITING_WALLET" } });
      return;
    }

    // Already on-chain (e.g. the process stopped right after sending): just confirm.
    if (await this.tryConfirm(artwork)) return;

    // The snapshot is written once and never changes, so its hash stays valid.
    const metadataJson = artwork.metadataJson ?? buildPassportMetadata(artwork, this.config.publicApiUrl);
    const metadataHash = sha256Hex(metadataJson);
    await this.prisma.artwork.update({ where: { id: artwork.id }, data: { metadataJson, metadataHash } });

    try {
      await this.chain.sendMint({
        ownerAddress,
        artistAddress: artwork.artistWalletAddress,
        chipUidHash: sha256Hex(artwork.chipId),
        metadataHash,
        evidenceHash: await this.evidenceHash(artwork.id),
        contentPath: metadataPath(artwork.spiritId),
      });
    } catch (error) {
      return this.fail(artwork.id, `Sending the mint failed: ${errorMessage(error)}`);
    }
    await this.prisma.artwork.updateMany({
      where: { id: artwork.id, chainStatus: "MINTING" },
      data: { mintSentAt: new Date() },
    });
  }

  /** Admin chain-sync: confirm a pending mint or re-read the owner of a minted passport. */
  async chainSync(artworkId: string, actorId: string | null): Promise<void> {
    const artwork = await this.prisma.artwork.findUnique({ where: { id: artworkId } });
    if (!artwork) throw AppError.notFound("Artwork not found");
    if (artwork.chainStatus === "MINTING" && artwork.mintSentAt) {
      await this.tryConfirm(artwork);
    } else if (artwork.chainStatus === "MINTED") {
      await this.syncOwner(artwork, actorId);
    } else {
      throw AppError.conflict("This artwork has no passport on-chain yet");
    }
  }

  /** Periodic owner sync of every minted passport; one failing read does not stop the rest. */
  async syncAllOwners(): Promise<void> {
    const minted = await this.prisma.artwork.findMany({ where: { chainStatus: "MINTED" } });
    for (const artwork of minted) {
      try {
        await this.syncOwner(artwork, null);
      } catch {
        // Retried on the next round.
      }
    }
  }

  /**
   * The chain is the source of truth for the owner of a minted passport. A direct
   * transfer to a wallet linked to another user moves ownership in Spirit; a transfer
   * to an unknown wallet only marks the passport as held outside Spirit.
   */
  private async syncOwner(artwork: Artwork, actorId: string | null): Promise<void> {
    // While a contract sale is open the passport sits on (or is about to move to) the
    // sale contract; the sale sync owns the outcome, so the owner is not touched here.
    const openSale = await this.prisma.listing.count({
      where: { artworkId: artwork.id, status: { in: ["PENDING", "ACTIVE"] }, saleContractAddress: { not: null } },
    });
    if (openSale > 0) return;
    const ownerAddress = await this.chain.getPassportOwner(artwork.passportAddress!);
    const holder = await this.prisma.user.findUnique({ where: { walletAddress: ownerAddress } });

    await this.prisma.$transaction(async (tx) => {
      await tx.artwork.update({
        where: { id: artwork.id },
        data: { chainOwnerAddress: ownerAddress, chainSyncedAt: new Date() },
      });
      if (!holder || holder.id === artwork.currentOwnerId) return;
      const moved = await tx.artwork.updateMany({
        where: { id: artwork.id, currentOwnerId: artwork.currentOwnerId },
        data: { currentOwnerId: holder.id },
      });
      if (moved.count === 0) return; // changed concurrently; the next sync re-reads it
      await tx.provenanceEvent.create({
        data: {
          artworkId: artwork.id,
          type: "OWNERSHIP_TRANSFERRED",
          fromOwnerId: artwork.currentOwnerId,
          toOwnerId: holder.id,
          actorId,
          metadata: {
            source: "chain",
            network: this.chain.network,
            passportAddress: artwork.passportAddress,
            toAddress: ownerAddress,
          },
        },
      });
    });
  }

  private async tryConfirm(artwork: Artwork): Promise<boolean> {
    if (!artwork.chipId) return false;
    const passport = await this.chain.findPassportByChip(sha256Hex(artwork.chipId));
    if (!passport) return false;

    const updated = await this.prisma.artwork.updateMany({
      where: { id: artwork.id, chainStatus: "MINTING" },
      data: {
        chainStatus: "MINTED",
        passportAddress: passport.address,
        passportItemIndex: passport.itemIndex,
        mintTxHash: passport.deployTxHash,
        chainOwnerAddress: passport.ownerAddress,
        chainSyncedAt: new Date(),
        mintError: null,
      },
    });
    if (updated.count === 1) {
      await this.provenance.record({
        artworkId: artwork.id,
        type: "PASSPORT_MINTED",
        toOwnerId: artwork.currentOwnerId,
        metadata: {
          network: this.chain.network,
          passportAddress: passport.address,
          itemIndex: passport.itemIndex,
          txHash: passport.deployTxHash,
          metadataHash: artwork.metadataHash,
        },
      });
    }
    return true;
  }

  private async fail(artworkId: string, message: string): Promise<void> {
    await this.prisma.artwork.updateMany({
      where: { id: artworkId, chainStatus: "MINTING" },
      data: { chainStatus: "FAILED", mintError: message.slice(0, 500) },
    });
  }

  /** Hash of the approved verification that the passport certifies. */
  private async evidenceHash(artworkId: string): Promise<string> {
    const record = await this.prisma.verificationRecord.findFirst({
      where: { artworkId, status: "APPROVED" },
      orderBy: { updatedAt: "desc" },
    });
    if (!record) return "0".repeat(64);
    return sha256Hex(JSON.stringify({ id: record.id, result: record.resultPayload, notes: record.notes }));
  }

  /** Served at GET /metadata/:spiritId.json; only minted or minting passports have a snapshot. */
  async metadataFor(spiritId: string): Promise<string> {
    const artwork = await this.prisma.artwork.findUnique({ where: { spiritId } });
    if (!artwork?.metadataJson) throw AppError.notFound("Metadata not found");
    return artwork.metadataJson;
  }
}

/**
 * Error text for the admin panel. toncenter answers a rejected request with an HTTP
 * error whose useful part (e.g. "cannot apply external message") is in the response
 * body, not in the axios message, so that body is appended.
 */
export function errorMessage(error: unknown): string {
  const base = error instanceof Error ? error.message : String(error);
  const data = (error as { response?: { data?: unknown } } | null)?.response?.data;
  if (data === undefined || data === null || data === "") return base;
  const detail =
    typeof data === "string"
      ? data
      : typeof (data as { error?: unknown }).error === "string"
        ? (data as { error: string }).error
        : JSON.stringify(data);
  return `${base}: ${detail.slice(0, 300)}`;
}
