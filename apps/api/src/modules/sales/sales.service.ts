import type { Artwork, Listing, PrismaClient, User } from "@prisma/client";
import { Address, Cell } from "@ton/core";
import {
  ArtworkPassport,
  BUY_GAS_RESERVE,
  MIN_CANCEL_VALUE,
  SALE_NFT_FORWARD_AMOUNT,
  SALE_NFT_TRANSFER_VALUE,
  SaleShares,
  SpiritSale,
} from "@spirit/contracts/wrappers";
import type { ListingDto, TonConnectRequestDto, TransactionDto, UserRole } from "@spirit/shared";
import { AppError } from "../../lib/errors.js";
import { toFriendlyTestnetAddress, toRawTonAddress } from "../../lib/ton-address.js";
import { toListingDto, toTransactionDto } from "../../mappers.js";
import type { PassportChainService, SaleSnapshot, SaleTerms } from "../../services/passport-chain/index.js";
import type { ProvenanceService } from "../provenance/provenance.service.js";

export interface SalesConfig {
  /** Raw or friendly address that receives Spirit's commission; the service wallet when unset. */
  spiritFeeWallet?: string;
  /** How long a TON Connect request stays valid. */
  requestTtlSeconds?: number;
}

type ListingWithSeller = Listing & { seller: User };
type Actor = { id: string; role: UserRole };

const OPEN_STATUSES = ["PENDING", "ACTIVE"] as const;

/** TON with up to 2 decimals (the listing price column) to nanoTON. */
export function tonToNano(price: number | string): bigint {
  const cents = BigInt(Math.round(Number(price) * 100));
  return cents * 10_000_000n;
}

/** 64-bit sale nonce from the listing id: every listing gets its own contract address. */
export function saleIdFor(listingId: string): bigint {
  return BigInt(`0x${listingId.replace(/-/g, "").slice(0, 16)}`);
}

/**
 * Sales of artworks with a minted on-chain passport (release v1.2.0, block D).
 * Every listing gets its own SpiritSale contract, deployed by the Spirit service
 * wallet. The seller moves the passport to it and the buyer pays it, both through
 * TON Connect. Listing, purchase and cancel outcomes are decided only by
 * `sync()`, from the contract state on chain, never by what the frontend reports.
 */
export class SalesService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly provenance: ProvenanceService,
    private readonly chain: PassportChainService,
    private readonly config: SalesConfig = {},
  ) {}

  /** An artwork with a minted passport can be sold only through a sale contract. */
  static isContractSale(artwork: Pick<Artwork, "chainStatus">): boolean {
    return artwork.chainStatus === "MINTED";
  }

  // ---------------------------------------------------------------------------
  // Listing
  // ---------------------------------------------------------------------------

  async createListing(artwork: Artwork, price: number): Promise<ListingDto> {
    const seller = await this.prisma.user.findUnique({ where: { id: artwork.currentOwnerId! } });
    if (!seller) throw AppError.conflict("This artwork has no owner to sell on its behalf");
    if (!seller.walletAddress) {
      throw AppError.conflict("Link a TON wallet before listing an artwork with an on-chain passport");
    }
    if (!artwork.artistWalletAddress) {
      throw AppError.conflict("The artist wallet is not set, so the artist's commission has nowhere to go");
    }
    const open = await this.prisma.listing.count({ where: { artworkId: artwork.id, status: { in: [...OPEN_STATUSES] } } });
    if (open > 0) throw AppError.conflict("This artwork is already listed");

    const onChainOwner = await this.chain.getPassportOwner(artwork.passportAddress!);
    if (onChainOwner !== seller.walletAddress) {
      throw AppError.conflict("The passport is not in the seller's linked wallet");
    }

    // Primary sale: the artwork has never been sold, neither by mock payment nor by contract.
    const completedSales = await this.prisma.transaction.count({
      where: { artworkId: artwork.id, status: "COMPLETED" },
    });
    const saleKind = completedSales === 0 ? "PRIMARY" : "RESALE";
    const shares = SaleShares[saleKind];

    const listing = await this.prisma.listing.create({
      data: {
        artworkId: artwork.id,
        sellerId: seller.id,
        price,
        currency: "TON",
        status: "PENDING",
        saleKind,
        spiritBps: shares.spiritBps,
        artistBps: shares.artistBps,
        sellerWalletAddress: seller.walletAddress,
        artistWalletAddress: artwork.artistWalletAddress,
      },
      include: { seller: true },
    });

    let saleAddress: string;
    try {
      saleAddress = await this.chain.deploySale(await this.termsFor(listing, artwork));
    } catch (error) {
      await this.prisma.listing.update({ where: { id: listing.id }, data: { status: "CANCELLED" } });
      throw AppError.conflict(
        `Could not deploy the sale contract, try again later (${error instanceof Error ? error.message : String(error)})`,
      );
    }

    const deployed = await this.prisma.listing.update({
      where: { id: listing.id },
      data: { saleContractAddress: saleAddress },
      include: { seller: true },
    });
    return toListingDto(deployed, this.sellerRequest(deployed, artwork));
  }

  /** The listing as its seller sees it: with the next thing to sign, if any. */
  async forViewer(listing: ListingWithSeller, viewerId: string | null): Promise<ListingDto> {
    if (!listing.saleContractAddress || viewerId !== listing.sellerId) return toListingDto(listing);
    const artwork = await this.prisma.artwork.findUnique({ where: { id: listing.artworkId } });
    return toListingDto(listing, artwork ? this.sellerRequest(listing, artwork) : null);
  }

  /**
   * Cancel. Before the passport arrives, Spirit cancels the contract itself.
   * Once it is on the contract, the seller signs `cancel` and gets it back; an admin
   * cancels as the contract authority. Either way the listing becomes CANCELLED
   * only when `sync()` sees it on chain.
   */
  async cancel(listing: ListingWithSeller, actor: Actor): Promise<ListingDto> {
    if (!OPEN_STATUSES.includes(listing.status as (typeof OPEN_STATUSES)[number])) {
      throw AppError.conflict("This listing is no longer active");
    }
    const isSeller = listing.sellerId === actor.id;
    if (listing.status === "PENDING" || !isSeller) {
      await this.chain.cancelSale(listing.saleContractAddress!);
      await this.syncListing(listing.id);
      const fresh = await this.prisma.listing.findUniqueOrThrow({ where: { id: listing.id }, include: { seller: true } });
      return toListingDto(fresh);
    }
    return toListingDto(listing, this.request([this.message(listing.saleContractAddress!, MIN_CANCEL_VALUE, SpiritSale.cancelBody())]));
  }

  // ---------------------------------------------------------------------------
  // Purchase
  // ---------------------------------------------------------------------------

  async initiatePurchase(listing: Listing, buyerId: string): Promise<TransactionDto> {
    if (listing.status !== "ACTIVE") throw AppError.conflict("This listing is no longer available");
    if (listing.sellerId === buyerId) throw AppError.conflict("You cannot purchase your own listing");
    const buyer = await this.prisma.user.findUnique({ where: { id: buyerId } });
    if (!buyer?.walletAddress) throw AppError.conflict("Link a TON wallet before buying");

    const tx = await this.prisma.transaction.create({
      data: {
        listingId: listing.id,
        artworkId: listing.artworkId,
        buyerId,
        sellerId: listing.sellerId,
        amount: listing.price,
        currency: "TON",
        status: "PENDING",
      },
      include: { buyer: true, seller: true },
    });
    return toTransactionDto(tx, this.buyRequest(listing));
  }

  /** The buyer's payment request again, for a transaction that is still pending. */
  buyRequestFor(listing: Listing): TonConnectRequestDto | null {
    return listing.status === "ACTIVE" ? this.buyRequest(listing) : null;
  }

  // ---------------------------------------------------------------------------
  // Chain sync
  // ---------------------------------------------------------------------------

  /** Reads every open sale contract and applies what happened on chain. */
  async syncAll(): Promise<void> {
    const open = await this.prisma.listing.findMany({
      where: { status: { in: [...OPEN_STATUSES] }, saleContractAddress: { not: null } },
      select: { id: true },
    });
    for (const { id } of open) {
      try {
        await this.syncListing(id);
      } catch {
        // Retried on the next round.
      }
    }
  }

  async syncListing(listingId: string): Promise<void> {
    const listing = await this.prisma.listing.findUnique({ where: { id: listingId } });
    if (!listing?.saleContractAddress) return;
    const snapshot = await this.chain.getSale(listing.saleContractAddress);
    if (!snapshot) return;

    switch (snapshot.state) {
      case "AWAITING_NFT":
        break;
      case "ACTIVE":
        await this.activate(listing);
        break;
      case "SOLD":
        await this.complete(listing, snapshot);
        break;
      case "CANCELLED":
        await this.markCancelled(listing);
        break;
    }
    await this.prisma.listing.update({ where: { id: listing.id }, data: { saleSyncedAt: new Date() } });
  }

  private async activate(listing: Listing) {
    const activated = await this.prisma.$transaction(async (db) => {
      const claim = await db.listing.updateMany({ where: { id: listing.id, status: "PENDING" }, data: { status: "ACTIVE" } });
      if (claim.count === 0) return false;
      await db.artwork.update({ where: { id: listing.artworkId }, data: { status: "LISTED" } });
      return true;
    });
    if (!activated) return;
    await this.provenance.record({
      artworkId: listing.artworkId,
      type: "LISTED",
      actorId: listing.sellerId,
      listingId: listing.id,
      metadata: {
        price: Number(listing.price),
        currency: listing.currency,
        saleKind: listing.saleKind,
        saleContractAddress: listing.saleContractAddress,
        network: this.chain.network,
      },
    });
  }

  private async complete(listing: Listing, snapshot: SaleSnapshot) {
    const buyerAddress = snapshot.buyerAddress!;
    const buyer = await this.prisma.user.findUnique({ where: { walletAddress: buyerAddress } });

    const result = await this.prisma.$transaction(async (db) => {
      const claim = await db.listing.updateMany({
        where: { id: listing.id, status: { in: [...OPEN_STATUSES] } },
        data: { status: "SOLD" },
      });
      if (claim.count === 0) return null; // already processed

      await db.artwork.update({
        where: { id: listing.artworkId },
        data: {
          status: "VERIFIED",
          chainOwnerAddress: buyerAddress,
          chainSyncedAt: new Date(),
          // A buyer without a Spirit account holds the passport outside Spirit.
          ...(buyer ? { currentOwnerId: buyer.id } : {}),
        },
      });

      let transactionId: string | null = null;
      if (buyer) {
        const pending = await db.transaction.findFirst({
          where: { listingId: listing.id, buyerId: buyer.id, status: "PENDING" },
          orderBy: { createdAt: "desc" },
        });
        const data = { status: "COMPLETED" as const, blockchainRef: snapshot.buyTxHash, completedAt: new Date() };
        const tx = pending
          ? await db.transaction.update({ where: { id: pending.id }, data })
          : await db.transaction.create({
              data: {
                ...data,
                listingId: listing.id,
                artworkId: listing.artworkId,
                buyerId: buyer.id,
                sellerId: listing.sellerId,
                amount: listing.price,
                currency: listing.currency,
              },
            });
        transactionId = tx.id;
      }
      await db.transaction.updateMany({
        where: { listingId: listing.id, status: "PENDING" },
        data: { status: "CANCELLED" },
      });
      return { transactionId };
    });
    if (!result) return;

    const metadata = {
      amount: Number(listing.price),
      currency: listing.currency,
      saleKind: listing.saleKind,
      saleContractAddress: listing.saleContractAddress,
      buyerAddress,
      blockchainRef: snapshot.buyTxHash,
      network: this.chain.network,
    };
    await this.provenance.record({
      artworkId: listing.artworkId,
      type: "SOLD",
      fromOwnerId: listing.sellerId,
      toOwnerId: buyer?.id ?? null,
      actorId: buyer?.id ?? null,
      listingId: listing.id,
      transactionId: result.transactionId,
      metadata,
    });
    await this.provenance.record({
      artworkId: listing.artworkId,
      type: "OWNERSHIP_TRANSFERRED",
      fromOwnerId: listing.sellerId,
      toOwnerId: buyer?.id ?? null,
      actorId: buyer?.id ?? null,
      listingId: listing.id,
      transactionId: result.transactionId,
      metadata: { ...metadata, source: "sale-contract" },
    });
  }

  private async markCancelled(listing: Listing) {
    const wasActive = listing.status === "ACTIVE";
    const cancelled = await this.prisma.$transaction(async (db) => {
      const claim = await db.listing.updateMany({
        where: { id: listing.id, status: { in: [...OPEN_STATUSES] } },
        data: { status: "CANCELLED" },
      });
      if (claim.count === 0) return false;
      if (wasActive) await db.artwork.update({ where: { id: listing.artworkId }, data: { status: "VERIFIED" } });
      await db.transaction.updateMany({ where: { listingId: listing.id, status: "PENDING" }, data: { status: "CANCELLED" } });
      return true;
    });
    // A listing that never went live was never LISTED in provenance either.
    if (cancelled && wasActive) {
      await this.provenance.record({
        artworkId: listing.artworkId,
        type: "LISTING_CANCELLED",
        actorId: listing.sellerId,
        listingId: listing.id,
        metadata: { saleContractAddress: listing.saleContractAddress, network: this.chain.network },
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Contract terms and TON Connect requests
  // ---------------------------------------------------------------------------

  private async termsFor(listing: Listing, artwork: Artwork): Promise<SaleTerms> {
    const spiritAddress = this.config.spiritFeeWallet
      ? toRawTonAddress(this.config.spiritFeeWallet)
      : await this.chain.authorityAddress();
    return {
      nftAddress: artwork.passportAddress!,
      sellerAddress: listing.sellerWalletAddress!,
      price: tonToNano(listing.price.toString()),
      spiritAddress,
      spiritBps: listing.spiritBps!,
      artistAddress: listing.artistWalletAddress!,
      artistBps: listing.artistBps!,
      saleId: saleIdFor(listing.id),
    };
  }

  private sellerRequest(listing: Listing, artwork: Artwork): TonConnectRequestDto | null {
    if (listing.status === "PENDING") {
      const body = ArtworkPassport.transferBody({
        newOwner: Address.parseRaw(listing.saleContractAddress!),
        responseDestination: Address.parseRaw(listing.sellerWalletAddress!),
        forwardAmount: SALE_NFT_FORWARD_AMOUNT,
        queryId: BigInt(Date.now()),
      });
      return this.request([this.message(artwork.passportAddress!, SALE_NFT_TRANSFER_VALUE, body)]);
    }
    if (listing.status === "ACTIVE") {
      return this.request([this.message(listing.saleContractAddress!, MIN_CANCEL_VALUE, SpiritSale.cancelBody())]);
    }
    return null;
  }

  private buyRequest(listing: Listing): TonConnectRequestDto {
    const amount = tonToNano(listing.price.toString()) + BUY_GAS_RESERVE;
    return this.request([this.message(listing.saleContractAddress!, amount, SpiritSale.buyBody(BigInt(Date.now())))]);
  }

  private message(rawAddress: string, amount: bigint, body: Cell) {
    return {
      address: toFriendlyTestnetAddress(rawAddress, true),
      amount: amount.toString(),
      payload: body.toBoc().toString("base64"),
    };
  }

  private request(messages: TonConnectRequestDto["messages"]): TonConnectRequestDto {
    return {
      validUntil: Math.floor(Date.now() / 1000) + (this.config.requestTtlSeconds ?? 600),
      messages,
    };
  }
}
