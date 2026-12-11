// On-chain passport lifecycle with the mock chain (release v1.2.0, step 4).
import { createHash } from "node:crypto";
import { Address } from "@ton/core";
import { beforeEach, describe, expect, it } from "vitest";
import { MockPassportChainService, mockAddress } from "../src/services/passport-chain/index.js";
import { api, createDraftArtwork, loginCollector, useTestApp } from "./helpers.js";

const ARTIST_WALLET = mockAddress("artist");

describe("on-chain passport", () => {
  const ctx = useTestApp();
  let chain: MockPassportChainService;

  beforeEach(() => {
    chain = ctx.app.services.passportChain as MockPassportChainService;
    chain.failNextSend = null;
    chain.dropMints = false;
  });

  /** Until ton_proof linking (step 5) the wallet is set directly. */
  async function linkWallet(userId: string, address: string) {
    await ctx.app.prisma.user.update({ where: { id: userId }, data: { walletAddress: address } });
    await ctx.app.domain.passports.onOwnerWalletLinked(userId);
  }

  async function approvedArtwork(opts: { telegramId: number; ownerWallet?: boolean; artistWallet?: boolean }) {
    const owner = await loginCollector(ctx.app, { id: opts.telegramId, first_name: "Private Name" });
    if (opts.ownerWallet ?? true) {
      await ctx.app.prisma.user.update({
        where: { id: owner.userId },
        data: { walletAddress: mockAddress(`owner-${opts.telegramId}`) },
      });
    }
    const artworkId = await createDraftArtwork(ctx.app, ctx.adminToken, owner.userId);
    if (opts.artistWallet ?? true) {
      await ctx.app.prisma.artwork.update({ where: { id: artworkId }, data: { artistWalletAddress: ARTIST_WALLET } });
    }
    const started = await api(ctx.app, "POST", "/verifications", owner.token, { artworkId });
    const approved = await api(ctx.app, "POST", `/verifications/${started.body.id}/approve`, ctx.adminToken, {});
    expect(approved.status).toBe(200);
    return { ...owner, artworkId };
  }

  async function artwork(id: string) {
    return ctx.app.prisma.artwork.findUniqueOrThrow({ where: { id } });
  }

  async function passportOf(id: string) {
    return (await api(ctx.app, "GET", `/artworks/${id}`, ctx.adminToken)).body.passport;
  }

  /** The worker confirms on the tick after it sends. */
  async function runWorker(ticks = 2, now?: Date) {
    for (let i = 0; i < ticks; i++) await ctx.app.domain.passports.tick(now);
  }

  async function mintedEvents(artworkId: string) {
    return ctx.app.prisma.provenanceEvent.count({ where: { artworkId, type: "PASSPORT_MINTED" } });
  }

  it("approval with both wallets mints the passport and records PASSPORT_MINTED", async () => {
    const { artworkId, userId } = await approvedArtwork({ telegramId: 7001 });
    expect((await artwork(artworkId)).chainStatus).toBe("MINTING");

    await runWorker();

    const minted = await artwork(artworkId);
    expect(minted.chainStatus).toBe("MINTED");
    expect(minted.passportAddress).toMatch(/^0:[0-9a-f]{64}$/);
    expect(minted.passportItemIndex).toBeTypeOf("number");
    expect(minted.mintTxHash).toBeTruthy();
    expect(await mintedEvents(artworkId)).toBe(1);

    const sent = chain.sent.at(-1)!;
    expect(sent.ownerAddress).toBe(mockAddress("owner-7001"));
    expect(sent.artistAddress).toBe(ARTIST_WALLET);
    expect(sent.chipUidHash).toBe(createHash("sha256").update(minted.chipId!).digest("hex"));
    expect(sent.contentPath).toBe(`${minted.spiritId}.json`);
    expect(sent.evidenceHash).not.toBe("0".repeat(64));

    const passport = await passportOf(artworkId);
    expect(passport).toMatchObject({ chainStatus: "MINTED", network: "testnet", ownerOutsideSpirit: false });
    expect(passport.explorerUrl).toContain("https://testnet.tonviewer.com/");
    expect(userId).toBeTruthy();
  });

  it("serves the exact metadata that was hashed, without personal data", async () => {
    const { artworkId } = await approvedArtwork({ telegramId: 7002 });
    await runWorker();
    const minted = await artwork(artworkId);

    const res = await ctx.app.inject({ method: "GET", url: `/metadata/${minted.spiritId}.json` });
    expect(res.statusCode).toBe(200);
    expect(createHash("sha256").update(res.body).digest("hex")).toBe(minted.metadataHash);
    expect(chain.sent.at(-1)!.metadataHash).toBe(minted.metadataHash);

    const json = JSON.parse(res.body);
    expect(json.name).toContain("Test Artwork");
    expect(json.image).toBe("https://example.com/a.jpg");
    expect(json.attributes).toContainEqual({ trait_type: "Spirit ID", value: minted.spiritId });
    expect(res.body).not.toContain("Private Name");
    expect(res.body).not.toContain("user7002");

    expect((await ctx.app.inject({ method: "GET", url: "/metadata/SP-NOPE.json" })).statusCode).toBe(404);
    expect((await ctx.app.inject({ method: "GET", url: "/metadata/collection.json" })).statusCode).toBe(200);
  });

  it("waits for the owner wallet, then mints once it is linked", async () => {
    const { artworkId, userId } = await approvedArtwork({ telegramId: 7003, ownerWallet: false });
    expect(await passportOf(artworkId)).toMatchObject({ chainStatus: "AWAITING_WALLET", waitingFor: "OWNER_WALLET" });

    await runWorker();
    expect((await artwork(artworkId)).chainStatus).toBe("AWAITING_WALLET");

    await linkWallet(userId, mockAddress("owner-7003"));
    expect((await artwork(artworkId)).chainStatus).toBe("MINTING");
    await runWorker();
    expect((await artwork(artworkId)).chainStatus).toBe("MINTED");
  });

  it("waits for the artist wallet; the admin adds it in any address format", async () => {
    const { artworkId } = await approvedArtwork({ telegramId: 7004, artistWallet: false });
    expect(await passportOf(artworkId)).toMatchObject({ chainStatus: "AWAITING_WALLET", waitingFor: "ARTIST_WALLET" });

    const friendly = Address.parseRaw(ARTIST_WALLET).toString({ testOnly: true });
    const res = await api(ctx.app, "PATCH", `/artworks/${artworkId}`, ctx.adminToken, { artistWalletAddress: friendly });
    expect(res.status).toBe(200);
    expect(res.body.artistWalletAddress).toBe(ARTIST_WALLET);
    expect(res.body.passport.chainStatus).toBe("MINTING");
  });

  it("rejects an invalid artist wallet", async () => {
    const owner = await loginCollector(ctx.app, { id: 7005 });
    const artworkId = await createDraftArtwork(ctx.app, ctx.adminToken, owner.userId);
    const res = await api(ctx.app, "PATCH", `/artworks/${artworkId}`, ctx.adminToken, { artistWalletAddress: "not-an-address" });
    expect(res.status).toBe(400);
  });

  it("starter collections and demo data do not mint", async () => {
    const sentBefore = chain.sent.length;
    const owner = await loginCollector(ctx.app, { id: 7006 });
    const starter = await ctx.app.prisma.artwork.findMany({ where: { currentOwnerId: owner.userId } });
    expect(starter.length).toBeGreaterThan(0);
    expect(starter.every((a) => a.chainStatus === "NOT_MINTED")).toBe(true);
    await runWorker();
    expect(chain.sent.length).toBe(sentBefore);
  });

  it("a failed send becomes FAILED; only an admin can retry, and the retry mints", async () => {
    chain.failNextSend = new Error("toncenter is down");
    const { artworkId, token } = await approvedArtwork({ telegramId: 7007 });
    await runWorker(1);

    expect(await passportOf(artworkId)).toMatchObject({ chainStatus: "FAILED" });
    expect((await passportOf(artworkId)).error).toContain("toncenter is down");

    expect((await api(ctx.app, "POST", `/artworks/${artworkId}/mint/retry`, token)).status).toBe(403);
    const retry = await api(ctx.app, "POST", `/artworks/${artworkId}/mint/retry`, ctx.adminToken);
    expect(retry.status).toBe(200);
    expect(retry.body.passport.chainStatus).toBe("MINTING");
    await runWorker();
    expect((await artwork(artworkId)).chainStatus).toBe("MINTED");

    expect((await api(ctx.app, "POST", `/artworks/${artworkId}/mint/retry`, ctx.adminToken)).status).toBe(409);
  });

  it("shows the toncenter error body, not only the HTTP status", async () => {
    const httpError = Object.assign(new Error("Request failed with status code 500"), {
      response: { data: { ok: false, error: "LITE_SERVER_UNKNOWN: cannot apply external message to current state" } },
    });
    chain.failNextSend = httpError;
    const { artworkId } = await approvedArtwork({ telegramId: 7008 });
    await runWorker(1);

    const { error } = await passportOf(artworkId);
    expect(error).toContain("status code 500");
    expect(error).toContain("cannot apply external message");
  });

  it("a sent mint that never lands times out as FAILED", async () => {
    chain.dropMints = true;
    const { artworkId } = await approvedArtwork({ telegramId: 7008 });
    await runWorker(2);
    expect((await artwork(artworkId)).chainStatus).toBe("MINTING");

    await runWorker(1, new Date(Date.now() + 10 * 60_000));
    const failed = await artwork(artworkId);
    expect(failed.chainStatus).toBe("FAILED");
    expect(failed.mintError).toContain("not confirmed");
  });

  it("repeated ticks never send or record the mint twice", async () => {
    const { artworkId } = await approvedArtwork({ telegramId: 7009 });
    const before = chain.sent.length;
    await runWorker(5);
    expect(chain.sent.length - before).toBe(1);
    expect(await mintedEvents(artworkId)).toBe(1);
  });

  it("a passport already on-chain (process stopped after sending) is confirmed without resending", async () => {
    const { artworkId } = await approvedArtwork({ telegramId: 7010 });
    const queued = await artwork(artworkId);
    await chain.sendMint({
      ownerAddress: mockAddress("owner-7010"),
      artistAddress: ARTIST_WALLET,
      chipUidHash: createHash("sha256").update(queued.chipId!).digest("hex"),
      metadataHash: "0".repeat(64),
      evidenceHash: "0".repeat(64),
      contentPath: `${queued.spiritId}.json`,
    });
    const sentBefore = chain.sent.length;

    await runWorker(1);
    expect((await artwork(artworkId)).chainStatus).toBe("MINTED");
    expect(chain.sent.length).toBe(sentBefore);
  });

  describe("owner sync", () => {
    async function mintedFor(telegramId: number) {
      const minted = await approvedArtwork({ telegramId });
      await runWorker();
      return { ...minted, passportAddress: (await artwork(minted.artworkId)).passportAddress! };
    }

    it("a transfer to a wallet of another user moves ownership and records it", async () => {
      const { artworkId, userId, passportAddress } = await mintedFor(7011);
      const buyer = await loginCollector(ctx.app, { id: 7012 });
      await linkWallet(buyer.userId, mockAddress("buyer-7012"));
      chain.transfer(passportAddress, mockAddress("buyer-7012"));

      const res = await api(ctx.app, "POST", `/artworks/${artworkId}/chain-sync`, ctx.adminToken);
      expect(res.status).toBe(200);
      expect(res.body.currentOwner.id).toBe(buyer.userId);
      expect(res.body.passport.ownerOutsideSpirit).toBe(false);

      const event = await ctx.app.prisma.provenanceEvent.findFirstOrThrow({
        where: { artworkId, type: "OWNERSHIP_TRANSFERRED" },
      });
      expect(event).toMatchObject({ fromOwnerId: userId, toOwnerId: buyer.userId });
      expect(event.metadata).toMatchObject({ source: "chain", toAddress: mockAddress("buyer-7012") });

      // Syncing again changes nothing.
      await ctx.app.domain.passports.syncAllOwners();
      expect(await ctx.app.prisma.provenanceEvent.count({ where: { artworkId, type: "OWNERSHIP_TRANSFERRED" } })).toBe(1);
    });

    it("a transfer to an unknown wallet keeps the owner and marks the passport as outside Spirit", async () => {
      const { artworkId, userId, passportAddress } = await mintedFor(7013);
      chain.transfer(passportAddress, mockAddress("stranger"));

      await ctx.app.domain.passports.syncAllOwners();

      const res = await api(ctx.app, "GET", `/artworks/${artworkId}`, ctx.adminToken);
      expect(res.body.currentOwner.id).toBe(userId);
      expect(res.body.passport.ownerOutsideSpirit).toBe(true);
    });

    it("chain-sync is admin-only and needs a passport", async () => {
      const { artworkId, token } = await approvedArtwork({ telegramId: 7014, ownerWallet: false });
      expect((await api(ctx.app, "POST", `/artworks/${artworkId}/chain-sync`, token)).status).toBe(403);
      expect((await api(ctx.app, "POST", `/artworks/${artworkId}/chain-sync`, ctx.adminToken)).status).toBe(409);
    });
  });

  it("assigning an owner with a wallet resumes a passport that waited for the owner's wallet", async () => {
    const { artworkId } = await approvedArtwork({ telegramId: 7090, ownerWallet: false });
    expect((await artwork(artworkId)).chainStatus).toBe("AWAITING_WALLET");
    const other = await loginCollector(ctx.app, { id: 7091, first_name: "Other" });
    await ctx.app.prisma.user.update({ where: { id: other.userId }, data: { walletAddress: mockAddress("owner-7091") } });

    const assigned = await api(ctx.app, "PATCH", `/artworks/${artworkId}/owner`, ctx.adminToken, { ownerId: other.userId });
    expect(assigned.status).toBe(200);
    expect((await artwork(artworkId)).chainStatus).toBe("MINTING");

    await runWorker();
    expect((await artwork(artworkId)).chainStatus).toBe("MINTED");
    expect(chain.sent.at(-1)!.ownerAddress).toBe(mockAddress("owner-7091"));
  });
});
