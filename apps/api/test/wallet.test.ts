// Wallet linking through TON Connect ton_proof (release v1.2.0, step 5).
import { beginCell, storeStateInit } from "@ton/core";
import { keyPairFromSeed, sign, type KeyPair } from "@ton/crypto";
import { WalletContractV4, WalletContractV5R1 } from "@ton/ton";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { tonProofMessage } from "../src/modules/wallet/ton-proof.js";
import { mockAddress } from "../src/services/passport-chain/index.js";
import { api, createDraftArtwork, loginCollector, useTestApp } from "./helpers.js";

// WEB_APP_URL defaults to http://localhost:5173 in tests.
const DOMAIN = "localhost:5173";

function testWallet(version: "v4" | "v5" = "v5") {
  const keys: KeyPair = keyPairFromSeed(randomBytes(32));
  const wallet =
    version === "v4"
      ? WalletContractV4.create({ workchain: 0, publicKey: keys.publicKey })
      : WalletContractV5R1.create({ publicKey: keys.publicKey, walletId: { networkGlobalId: -3 } });
  const stateInit = beginCell().store(storeStateInit(wallet.init)).endCell().toBoc().toString("base64");
  return { keys, address: wallet.address, stateInit };
}

type TestWallet = ReturnType<typeof testWallet>;

function signedProof(
  wallet: TestWallet,
  payload: string,
  opts: { domain?: string; timestamp?: number; signer?: KeyPair } = {},
) {
  const domain = opts.domain ?? DOMAIN;
  const proof = {
    timestamp: opts.timestamp ?? Math.floor(Date.now() / 1000),
    domain: { lengthBytes: Buffer.byteLength(domain), value: domain },
    payload,
    signature: "",
  };
  proof.signature = sign(tonProofMessage(wallet.address, proof), (opts.signer ?? wallet.keys).secretKey).toString("base64");
  return proof;
}

describe("wallet linking (ton_proof)", () => {
  const ctx = useTestApp();

  async function payloadFor(token: string): Promise<string> {
    const res = await api(ctx.app, "POST", "/wallet/proof-payload", token);
    expect(res.status).toBe(200);
    return res.body.payload;
  }

  async function link(token: string, wallet: TestWallet, proof: ReturnType<typeof signedProof>, overrides: object = {}) {
    return api(ctx.app, "POST", "/wallet/link", token, {
      address: wallet.address.toRawString(),
      network: "-3",
      stateInit: wallet.stateInit,
      proof,
      ...overrides,
    });
  }

  it("links a W5 wallet with a valid proof and shows it on the profile", async () => {
    const user = await loginCollector(ctx.app, { id: 8001 });
    const wallet = testWallet("v5");
    const res = await link(user.token, wallet, signedProof(wallet, await payloadFor(user.token)));

    expect(res.status).toBe(200);
    expect(res.body.address).toBe(wallet.address.toRawString());
    expect(res.body.friendlyAddress).toBe(wallet.address.toString({ testOnly: true, bounceable: false }));
    expect(res.body.friendlyAddress.startsWith("0Q")).toBe(true);

    const me = await ctx.app.prisma.user.findUniqueOrThrow({ where: { id: user.userId } });
    expect(me.walletAddress).toBe(wallet.address.toRawString());
  });

  it("links a v4 wallet too", async () => {
    const user = await loginCollector(ctx.app, { id: 8002 });
    const wallet = testWallet("v4");
    expect((await link(user.token, wallet, signedProof(wallet, await payloadFor(user.token)))).status).toBe(200);
  });

  it("rejects a signature by another key", async () => {
    const user = await loginCollector(ctx.app, { id: 8003 });
    const wallet = testWallet();
    const proof = signedProof(wallet, await payloadFor(user.token), { signer: keyPairFromSeed(randomBytes(32)) });
    const res = await link(user.token, wallet, proof);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain("signature");
  });

  it("rejects a StateInit that does not belong to the address", async () => {
    const user = await loginCollector(ctx.app, { id: 8004 });
    const wallet = testWallet();
    const other = testWallet();
    const res = await link(user.token, wallet, signedProof(wallet, await payloadFor(user.token)), {
      stateInit: other.stateInit,
    });
    expect(res.status).toBe(400);
  });

  it("rejects a proof signed for another domain", async () => {
    const user = await loginCollector(ctx.app, { id: 8005 });
    const wallet = testWallet();
    const res = await link(user.token, wallet, signedProof(wallet, await payloadFor(user.token), { domain: "evil.example" }));
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain("another site");
  });

  it("rejects an old proof", async () => {
    const user = await loginCollector(ctx.app, { id: 8006 });
    const wallet = testWallet();
    const proof = signedProof(wallet, await payloadFor(user.token), { timestamp: Math.floor(Date.now() / 1000) - 3600 });
    expect((await link(user.token, wallet, proof)).status).toBe(400);
  });

  it("a payload is single-use", async () => {
    const user = await loginCollector(ctx.app, { id: 8007 });
    const wallet = testWallet();
    const proof = signedProof(wallet, await payloadFor(user.token));
    expect((await link(user.token, wallet, proof)).status).toBe(200);
    const again = await link(user.token, wallet, proof);
    expect(again.status).toBe(400);
    expect(again.body.error.message).toContain("already used");
  });

  it("rejects a payload issued to another user, an unknown payload and an expired one", async () => {
    const alice = await loginCollector(ctx.app, { id: 8008 });
    const bob = await loginCollector(ctx.app, { id: 8009 });
    const wallet = testWallet();

    const alicePayload = await payloadFor(alice.token);
    expect((await link(bob.token, wallet, signedProof(wallet, alicePayload))).status).toBe(400);
    expect((await link(bob.token, wallet, signedProof(wallet, "f".repeat(64)))).status).toBe(400);

    const bobPayload = await payloadFor(bob.token);
    await ctx.app.prisma.walletProofPayload.update({
      where: { payload: bobPayload },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await link(bob.token, wallet, signedProof(wallet, bobPayload))).status).toBe(400);
  });

  it("rejects mainnet: this release is testnet only", async () => {
    const user = await loginCollector(ctx.app, { id: 8010 });
    const wallet = testWallet();
    const res = await link(user.token, wallet, signedProof(wallet, await payloadFor(user.token)), { network: "-239" });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain("testnet");
  });

  it("one wallet cannot be linked to two users", async () => {
    const alice = await loginCollector(ctx.app, { id: 8011 });
    const bob = await loginCollector(ctx.app, { id: 8012 });
    const wallet = testWallet();
    expect((await link(alice.token, wallet, signedProof(wallet, await payloadFor(alice.token)))).status).toBe(200);
    expect((await link(bob.token, wallet, signedProof(wallet, await payloadFor(bob.token)))).status).toBe(409);
  });

  it("requires authentication", async () => {
    expect((await api(ctx.app, "POST", "/wallet/proof-payload")).status).toBe(401);
    expect((await api(ctx.app, "GET", "/wallet")).status).toBe(401);
  });

  it("linking starts the waiting passports; the wallet lists them once minted", async () => {
    const user = await loginCollector(ctx.app, { id: 8013 });
    const artworkId = await createDraftArtwork(ctx.app, ctx.adminToken, user.userId);
    await ctx.app.prisma.artwork.update({ where: { id: artworkId }, data: { artistWalletAddress: mockAddress("artist") } });
    const started = await api(ctx.app, "POST", "/verifications", user.token, { artworkId });
    await api(ctx.app, "POST", `/verifications/${started.body.id}/approve`, ctx.adminToken, {});
    expect((await ctx.app.prisma.artwork.findUniqueOrThrow({ where: { id: artworkId } })).chainStatus).toBe("AWAITING_WALLET");

    const wallet = testWallet();
    await link(user.token, wallet, signedProof(wallet, await payloadFor(user.token)));
    expect((await ctx.app.prisma.artwork.findUniqueOrThrow({ where: { id: artworkId } })).chainStatus).toBe("MINTING");

    await ctx.app.domain.passports.tick();
    await ctx.app.domain.passports.tick();
    const res = await api(ctx.app, "GET", "/wallet", user.token);
    expect(res.body.passports).toHaveLength(1);
    expect(res.body.passports[0]).toMatchObject({ artworkId, heldByThisWallet: true });
  });

  it("unlinking keeps minted passports and puts queued mints back to waiting", async () => {
    const user = await loginCollector(ctx.app, { id: 8014 });
    const wallet = testWallet();
    await link(user.token, wallet, signedProof(wallet, await payloadFor(user.token)));
    const artworkId = await createDraftArtwork(ctx.app, ctx.adminToken, user.userId);
    await ctx.app.prisma.artwork.update({ where: { id: artworkId }, data: { artistWalletAddress: mockAddress("artist") } });
    const started = await api(ctx.app, "POST", "/verifications", user.token, { artworkId });
    await api(ctx.app, "POST", `/verifications/${started.body.id}/approve`, ctx.adminToken, {});
    expect((await ctx.app.prisma.artwork.findUniqueOrThrow({ where: { id: artworkId } })).chainStatus).toBe("MINTING");

    const res = await api(ctx.app, "DELETE", "/wallet/link", user.token);
    expect(res.status).toBe(200);
    expect(res.body.address).toBeNull();
    expect((await ctx.app.prisma.artwork.findUniqueOrThrow({ where: { id: artworkId } })).chainStatus).toBe("AWAITING_WALLET");
  });

  it("serves the TON Connect manifest and icon", async () => {
    const manifest = await api(ctx.app, "GET", "/tonconnect-manifest.json");
    expect(manifest.body).toMatchObject({ url: "http://localhost:5173", name: "Spirit Protocol" });
    const icon = await ctx.app.inject({ method: "GET", url: "/tonconnect-icon.png" });
    expect(icon.statusCode).toBe(200);
    expect(icon.headers["content-type"]).toBe("image/png");
  });
});
