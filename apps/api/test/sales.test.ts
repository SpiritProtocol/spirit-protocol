// Sale through the SpiritSale contract, with the mock chain (release v1.2.0, block D and C.2).
import { Address, Cell } from "@ton/core";
import { beforeEach, describe, expect, it } from "vitest";
import { tonToNano } from "../src/modules/sales/sales.service.js";
import { MockPassportChainService, mockAddress, saleContractFor } from "../src/services/passport-chain/index.js";
import { api, createDraftArtwork, loginCollector, useTestApp } from "./helpers.js";

const ARTIST_WALLET = mockAddress("artist");

describe("contract sale", () => {
  const ctx = useTestApp();
  let chain: MockPassportChainService;

  beforeEach(() => {
    chain = ctx.app.services.passportChain as MockPassportChainService;
    chain.failNextDeploy = null;
  });

  async function collector(telegramId: number, withWallet = true) {
    const user = await loginCollector(ctx.app, { id: telegramId, first_name: "Private Name" });
    const wallet = mockAddress(`wallet-${telegramId}`);
    if (withWallet) await ctx.app.prisma.user.update({ where: { id: user.userId }, data: { walletAddress: wallet } });
    return { ...user, wallet };
  }

  /** A verified artwork with a minted passport in the owner's wallet. */
  async function mintedArtwork(telegramId: number) {
    const owner = await collector(telegramId);
    const artworkId = await createDraftArtwork(ctx.app, ctx.adminToken, owner.userId);
    await ctx.app.prisma.artwork.update({ where: { id: artworkId }, data: { artistWalletAddress: ARTIST_WALLET } });
    const started = await api(ctx.app, "POST", "/verifications", owner.token, { artworkId });
    await api(ctx.app, "POST", `/verifications/${started.body.id}/approve`, ctx.adminToken, {});
    await ctx.app.domain.passports.tick();
    await ctx.app.domain.passports.tick();
    const artwork = await ctx.app.prisma.artwork.findUniqueOrThrow({ where: { id: artworkId } });
    expect(artwork.chainStatus).toBe("MINTED");
    return { owner, artworkId, passportAddress: artwork.passportAddress! };
  }

  async function list(token: string, artworkId: string, price = 12.5) {
    return api(ctx.app, "POST", "/listings", token, { artworkId, price, currency: "USD" });
  }

  async function listing(id: string) {
    return ctx.app.prisma.listing.findUniqueOrThrow({ where: { id } });
  }

  async function artwork(id: string) {
    return ctx.app.prisma.artwork.findUniqueOrThrow({ where: { id } });
  }

  async function events(artworkId: string, type: string) {
    return ctx.app.prisma.provenanceEvent.count({ where: { artworkId, type: type as never } });
  }

  const sync = () => ctx.app.domain.sales.syncAll();

  /** Listed, passport delivered and seen by the sync: ACTIVE. */
  async function activeListing(telegramId: number, price = 12.5) {
    const minted = await mintedArtwork(telegramId);
    const created = await list(minted.owner.token, minted.artworkId, price);
    expect(created.status).toBe(201);
    const saleAddress = (await listing(created.body.id)).saleContractAddress!;
    chain.deliverNft(saleAddress);
    await sync();
    return { ...minted, listingId: created.body.id as string, saleAddress };
  }

  it("lists a minted artwork through a sale contract: PENDING, primary shares, TON, transfer request", async () => {
    const { owner, artworkId, passportAddress } = await mintedArtwork(8001);

    const created = await list(owner.token, artworkId, 12.5);

    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      status: "PENDING",
      currency: "TON",
      price: 12.5,
      sale: { kind: "PRIMARY", spiritBps: 1200, artistBps: 800 },
    });
    const row = await listing(created.body.id);
    // The backend recognises only the contract it computed from the code and the terms.
    const expected = saleContractFor(
      {
        nftAddress: passportAddress,
        sellerAddress: owner.wallet,
        price: tonToNano(12.5),
        spiritAddress: await chain.authorityAddress(),
        spiritBps: 1200,
        artistAddress: ARTIST_WALLET,
        artistBps: 800,
        saleId: BigInt(`0x${row.id.replace(/-/g, "").slice(0, 16)}`),
      },
      chain.registryAddress(),
      await chain.authorityAddress(),
    );
    expect(row.saleContractAddress).toBe(expected.address.toRawString());

    // The seller signs the passport transfer to the contract.
    const [message] = created.body.tonConnect.messages;
    expect(Address.parse(message.address).toRawString()).toBe(passportAddress);
    const body = Cell.fromBase64(message.payload).beginParse();
    expect(body.loadUint(32)).toBe(0x5fcc3d14);
    body.loadUint(64);
    expect(body.loadAddress().toRawString()).toBe(row.saleContractAddress);

    // Not in the catalog and not LISTED until the passport is on the contract.
    expect((await artwork(artworkId)).status).toBe("VERIFIED");
    expect(await events(artworkId, "LISTED")).toBe(0);
  });

  it("goes ACTIVE only when the sync sees the passport on the contract", async () => {
    const { artworkId, listingId } = await activeListing(8002);

    expect((await listing(listingId)).status).toBe("ACTIVE");
    expect((await artwork(artworkId)).status).toBe("LISTED");
    expect(await events(artworkId, "LISTED")).toBe(1);

    await sync();
    expect(await events(artworkId, "LISTED")).toBe(1);
  });

  it("rejects a listing without the artist wallet or the seller wallet", async () => {
    const noArtist = await mintedArtwork(8003);
    await ctx.app.prisma.artwork.update({ where: { id: noArtist.artworkId }, data: { artistWalletAddress: null } });
    expect((await list(noArtist.owner.token, noArtist.artworkId)).status).toBe(409);

    const noWallet = await mintedArtwork(8004);
    await ctx.app.prisma.user.update({ where: { id: noWallet.owner.userId }, data: { walletAddress: null } });
    expect((await list(noWallet.owner.token, noWallet.artworkId)).status).toBe(409);
  });

  it("rejects a listing when the passport is not in the seller's wallet", async () => {
    const { owner, artworkId, passportAddress } = await mintedArtwork(8005);
    chain.transfer(passportAddress, mockAddress("somewhere-else"));

    expect((await list(owner.token, artworkId)).status).toBe(409);
  });

  it("cancels the listing when the contract cannot be deployed", async () => {
    const { owner, artworkId } = await mintedArtwork(8006);
    chain.failNextDeploy = new Error("toncenter down");

    expect((await list(owner.token, artworkId)).status).toBe(409);
    const rows = await ctx.app.prisma.listing.findMany({ where: { artworkId } });
    expect(rows.map((row) => row.status)).toEqual(["CANCELLED"]);
  });

  it("never applies the mock payment to a contract sale", async () => {
    const { listingId, artworkId, owner } = await activeListing(8007);
    const buyer = await collector(8008);

    const initiated = await api(ctx.app, "POST", "/purchases", buyer.token, { listingId });
    expect(initiated.status).toBe(201);
    expect(initiated.body.paymentRef).toBeNull();
    expect(initiated.body.currency).toBe("TON");
    const [message] = initiated.body.tonConnect.messages;
    expect(message.amount).toBe((tonToNano(12.5) + 100_000_000n).toString());

    // The frontend saying "paid" changes nothing.
    const confirmed = await api(ctx.app, "POST", "/purchases/confirm", buyer.token, { transactionId: initiated.body.id });
    expect(confirmed.body.status).toBe("PENDING");
    expect((await artwork(artworkId)).currentOwnerId).toBe(owner.userId);
    expect((await listing(listingId)).status).toBe("ACTIVE");
  });

  it("a buyer without a linked wallet cannot start a purchase; nor can a PENDING listing be bought", async () => {
    const { listingId } = await activeListing(8009);
    const noWallet = await collector(8010, false);
    expect((await api(ctx.app, "POST", "/purchases", noWallet.token, { listingId })).status).toBe(409);

    const minted = await mintedArtwork(8011);
    const pending = await list(minted.owner.token, minted.artworkId);
    const buyer = await collector(8012);
    expect((await api(ctx.app, "POST", "/purchases", buyer.token, { listingId: pending.body.id })).status).toBe(409);
  });

  it("completes the purchase only from the chain, exactly once", async () => {
    const { listingId, artworkId, saleAddress, owner } = await activeListing(8013);
    const buyer = await collector(8014);
    const initiated = await api(ctx.app, "POST", "/purchases", buyer.token, { listingId });

    chain.buy(saleAddress, buyer.wallet);
    await sync();
    await sync();

    const art = await artwork(artworkId);
    expect(art.currentOwnerId).toBe(buyer.userId);
    expect(art.status).toBe("VERIFIED");
    expect(art.chainOwnerAddress).toBe(buyer.wallet);
    expect((await listing(listingId)).status).toBe("SOLD");
    const tx = await ctx.app.prisma.transaction.findUniqueOrThrow({ where: { id: initiated.body.id } });
    expect(tx.status).toBe("COMPLETED");
    expect(tx.blockchainRef).toMatch(/^[0-9a-f]{64}$/);
    expect(await events(artworkId, "SOLD")).toBe(1);
    expect(await events(artworkId, "OWNERSHIP_TRANSFERRED")).toBe(1);

    const sold = await ctx.app.prisma.provenanceEvent.findFirstOrThrow({ where: { artworkId, type: "SOLD" } });
    expect(sold).toMatchObject({ fromOwnerId: owner.userId, toOwnerId: buyer.userId, transactionId: tx.id });
  });

  it("records the sale when the buyer paid without starting a purchase in the app", async () => {
    const { listingId, artworkId, saleAddress } = await activeListing(8015);
    const buyer = await collector(8016);

    chain.buy(saleAddress, buyer.wallet);
    await sync();

    expect((await artwork(artworkId)).currentOwnerId).toBe(buyer.userId);
    const txs = await ctx.app.prisma.transaction.findMany({ where: { listingId } });
    expect(txs).toHaveLength(1);
    expect(txs[0]).toMatchObject({ status: "COMPLETED", buyerId: buyer.userId, currency: "TON" });
  });

  it("a buyer outside Spirit gets the passport; the Spirit owner stays and the passport shows as outside", async () => {
    const { listingId, artworkId, saleAddress, owner } = await activeListing(8017);

    chain.buy(saleAddress, mockAddress("unknown-buyer"));
    await sync();

    expect((await listing(listingId)).status).toBe("SOLD");
    expect((await artwork(artworkId)).currentOwnerId).toBe(owner.userId);
    const detail = await api(ctx.app, "GET", `/artworks/${artworkId}`, ctx.adminToken);
    expect(detail.body.passport.ownerOutsideSpirit).toBe(true);
    expect(await events(artworkId, "SOLD")).toBe(1);
  });

  it("the next sale of the artwork is a resale with 2% / 2%", async () => {
    const { listingId, artworkId, saleAddress } = await activeListing(8018);
    const buyer = await collector(8019);
    chain.buy(saleAddress, buyer.wallet);
    await sync();
    expect((await listing(listingId)).status).toBe("SOLD");

    const relisted = await list(buyer.token, artworkId, 20);

    expect(relisted.status).toBe(201);
    expect(relisted.body.sale).toMatchObject({ kind: "RESALE", spiritBps: 200, artistBps: 200 });
  });

  it("the seller cancels by signing; the listing is CANCELLED only after the chain shows it", async () => {
    const { listingId, artworkId, saleAddress, owner } = await activeListing(8020);

    const cancel = await api(ctx.app, "PATCH", `/listings/${listingId}`, owner.token, { status: "CANCELLED" });
    expect(cancel.status).toBe(200);
    expect(cancel.body.status).toBe("ACTIVE");
    const [message] = cancel.body.tonConnect.messages;
    expect(Address.parse(message.address).toRawString()).toBe(saleAddress);

    chain.sellerCancels(saleAddress);
    await sync();

    expect((await listing(listingId)).status).toBe("CANCELLED");
    expect((await artwork(artworkId)).status).toBe("VERIFIED");
    expect(await events(artworkId, "LISTING_CANCELLED")).toBe(1);
  });

  it("a pending listing is cancelled by Spirit right away; the price of a contract sale cannot change", async () => {
    const { owner, artworkId } = await mintedArtwork(8021);
    const created = await list(owner.token, artworkId);

    const reprice = await api(ctx.app, "PATCH", `/listings/${created.body.id}`, owner.token, { price: 99 });
    expect(reprice.status).toBe(409);

    const cancel = await api(ctx.app, "PATCH", `/listings/${created.body.id}`, owner.token, { status: "CANCELLED" });
    expect(cancel.body.status).toBe("CANCELLED");
    expect(await events(artworkId, "LISTING_CANCELLED")).toBe(0);
  });

  it("an artwork cannot have two open listings", async () => {
    const { owner, artworkId } = await mintedArtwork(8022);
    expect((await list(owner.token, artworkId)).status).toBe(201);
    expect((await list(owner.token, artworkId)).status).toBe(409);
  });

  it("owner sync leaves the owner alone while the passport is on the sale contract", async () => {
    const { artworkId, owner } = await activeListing(8023);

    await ctx.app.domain.passports.syncAllOwners();

    const art = await artwork(artworkId);
    expect(art.currentOwnerId).toBe(owner.userId);
    expect(art.chainOwnerAddress).toBe(owner.wallet);
    const detail = await api(ctx.app, "GET", `/artworks/${artworkId}`, ctx.adminToken);
    expect(detail.body.passport.ownerOutsideSpirit).toBe(false);
  });

  it("only the seller gets the request to sign when reading the listing", async () => {
    const { owner, artworkId } = await mintedArtwork(8024);
    const created = await list(owner.token, artworkId);
    const stranger = await collector(8025);

    expect((await api(ctx.app, "GET", `/listings/${created.body.id}`, owner.token)).body.tonConnect).not.toBeNull();
    expect((await api(ctx.app, "GET", `/listings/${created.body.id}`, stranger.token)).body.tonConnect).toBeNull();
  });
});
