// Contract tests C.1, items 1–10 (docs/release-v1.2.0.md, block C).
// Every rule has at least one positive and one negative case.

import { Address, beginCell, Cell, toNano } from "@ton/core";
import { beforeEach, describe, expect, it } from "vitest";
import { ArtworkPassport } from "../wrappers/ArtworkPassport.js";
import { Errors, EventOp, MIN_STORAGE_BALANCE, Op, VerificationStatus } from "../wrappers/constants.js";
import {
  COLLECTION_URL,
  COMMON_CONTENT_URL,
  eventsOf,
  expectNoTx,
  expectTx,
  Fixture,
  nextEventHash,
  setup,
  sha256,
  snakeToString,
} from "./fixture.js";

let f: Fixture;

beforeEach(async () => {
  f = await setup();
});

describe("1. verifier mints a passport", () => {
  it("deploys the passport at get_nft_address_by_index with correct fields", async () => {
    const { result, index, passport, chipUidHash } = await f.mint({ chip: "chip-A" });

    expect(index).toBe(0n);
    expectTx(result.transactions, { from: f.verifier.address, to: f.registry.address, success: true });
    expectTx(result.transactions, {
      from: f.registry.address,
      to: passport.address,
      op: Op.initPassport,
      deploy: true,
      success: true,
    });

    const nft = await passport.getNftData();
    expect(nft.initialized).toBe(true);
    expect(nft.index).toBe(0n);
    expect(nft.collection.equals(f.registry.address)).toBe(true);
    expect(nft.owner?.equals(f.owner.address)).toBe(true);
    expect(snakeToString(nft.content!)).toBe("SP-0.json");

    const data = await passport.getPassportData();
    expect(data.verificationStatus).toBe(VerificationStatus.APPROVED);
    expect(data.verifierAddress.equals(f.verifier.address)).toBe(true);
    expect(data.verifiedAt).toBe(f.blockchain.now);
    expect(data.chipUidHash).toBe(chipUidHash);
    expect(data.metadataHash).toBe(sha256("metadata-chip-A"));
    expect(data.evidenceHash).toBe(sha256("evidence-chip-A"));
    expect(data.artistAddress.equals(f.artist.address)).toBe(true);
    expect(data.eventCount).toBe(1);

    expect((await f.registry.getCollectionData()).nextItemIndex).toBe(1n);
    expect(await f.registry.getItemByChip(chipUidHash)).toBe(0n);
  });

  it("numbers passports sequentially at distinct addresses", async () => {
    const first = await f.mint();
    const second = await f.mint();
    expect(second.index).toBe(1n);
    expect(second.passport.address.equals(first.passport.address)).toBe(false);
    expect((await second.passport.getNftData()).index).toBe(1n);
  });

  it("rejects a mint without enough TON for the passport", async () => {
    const result = await f.registry.sendMintPassport(
      f.verifier.getSender(),
      {
        owner: f.owner.address,
        artist: f.artist.address,
        chipUidHash: sha256("cheap"),
        metadataHash: 1n,
        contentPath: "SP-0.json",
      },
      toNano("0.05"),
    );
    expectTx(result.transactions, { to: f.registry.address, success: false, exitCode: Errors.notEnoughValue });
    expect((await f.registry.getCollectionData()).nextItemIndex).toBe(0n);
  });
});

describe("2. only a verifier mints and changes verification", () => {
  it("rejects a mint from a stranger and from the authority", async () => {
    for (const sender of [f.stranger, f.authority]) {
      const { result } = await f.mint({ by: sender });
      expectTx(result.transactions, { from: sender.address, to: f.registry.address, success: false, exitCode: Errors.notVerifier });
    }
    expect((await f.registry.getCollectionData()).nextItemIndex).toBe(0n);
  });

  it("lets a verifier change the status and evidence", async () => {
    const { passport } = await f.mint();
    f.blockchain.now! += 100;
    const result = await f.registry.sendSetVerification(f.verifier.getSender(), {
      itemIndex: 0n,
      status: VerificationStatus.REVOKED,
      evidenceHash: 42n,
    });
    expectTx(result.transactions, { from: f.registry.address, to: passport.address, op: Op.applyVerification, success: true });

    const data = await passport.getPassportData();
    expect(data.verificationStatus).toBe(VerificationStatus.REVOKED);
    expect(data.evidenceHash).toBe(42n);
    expect(data.verifiedAt).toBe(f.blockchain.now);
  });

  it("rejects set_verification from a stranger, PENDING as a target status, and unknown items", async () => {
    const { passport } = await f.mint();

    const fromStranger = await f.registry.sendSetVerification(f.stranger.getSender(), {
      itemIndex: 0n,
      status: VerificationStatus.REJECTED,
    });
    expectTx(fromStranger.transactions, { to: f.registry.address, success: false, exitCode: Errors.notVerifier });

    const toPending = await f.registry.sendSetVerification(f.verifier.getSender(), {
      itemIndex: 0n,
      status: VerificationStatus.PENDING,
    });
    expectTx(toPending.transactions, { to: f.registry.address, success: false, exitCode: Errors.invalidStatus });

    const unknownItem = await f.registry.sendSetVerification(f.verifier.getSender(), {
      itemIndex: 5n,
      status: VerificationStatus.REJECTED,
    });
    expectTx(unknownItem.transactions, { to: f.registry.address, success: false, exitCode: Errors.invalidItemIndex });

    expect((await passport.getPassportData()).verificationStatus).toBe(VerificationStatus.APPROVED);
  });
});

describe("3. one chip, one passport", () => {
  it("rejects a second passport with the same chip_uid_hash", async () => {
    await f.mint({ chip: "same-chip" });
    const { result } = await f.mint({ chip: "same-chip" });
    expectTx(result.transactions, { to: f.registry.address, success: false, exitCode: Errors.chipAlreadyBound });
    expect((await f.registry.getCollectionData()).nextItemIndex).toBe(1n);
  });

  it("reports free chips as -1", async () => {
    expect(await f.registry.getItemByChip(sha256("never-used"))).toBe(-1n);
  });
});

describe("4. the passport accepts service messages only from the registry", () => {
  const serviceBodies = (owner: Address): Cell[] => [
    beginCell()
      .storeUint(Op.applyVerification, 32)
      .storeUint(0, 64)
      .storeUint(VerificationStatus.REVOKED, 8)
      .storeAddress(owner)
      .storeUint(0, 256)
      .storeAddress(owner)
      .endCell(),
    beginCell()
      .storeUint(Op.applyMetadata, 32)
      .storeUint(0, 64)
      .storeUint(1, 256)
      .storeRef(beginCell().endCell())
      .storeAddress(owner)
      .storeAddress(owner)
      .endCell(),
    beginCell()
      .storeUint(Op.applyChip, 32)
      .storeUint(0, 64)
      .storeUint(1, 256)
      .storeAddress(owner)
      .storeAddress(owner)
      .endCell(),
  ];

  it("rejects service operations from the owner and from a stranger", async () => {
    const { passport } = await f.mint();
    const before = await passport.getPassportData();

    for (const sender of [f.owner, f.stranger]) {
      for (const body of serviceBodies(sender.address)) {
        const result = await passport.sendRaw(sender.getSender(), body, toNano("0.1"));
        expectTx(result.transactions, { from: sender.address, to: passport.address, success: false, exitCode: Errors.notFromRegistry });
      }
    }
    const after = await passport.getPassportData();
    expect(after.verificationStatus).toBe(before.verificationStatus);
    expect(after.metadataHash).toBe(before.metadataHash);
    expect(after.chipUidHash).toBe(before.chipUidHash);
    expect(after.eventCount).toBe(before.eventCount);
    expect(after.lastEventHash).toBe(before.lastEventHash);
  });

  it("rejects InitPassport on an initialized passport", async () => {
    const { passport } = await f.mint();
    const body = beginCell().storeUint(Op.initPassport, 32).storeUint(0, 64).endCell();
    const result = await passport.sendRaw(f.stranger.getSender(), body, toNano("0.1"));
    expectTx(result.transactions, { to: passport.address, success: false, exitCode: Errors.alreadyInitialized });
    expect((await passport.getNftData()).owner?.equals(f.owner.address)).toBe(true);
  });
});

describe("5. update_metadata and rebind_chip reset APPROVED to PENDING", () => {
  it("update_metadata by the authority sets new metadata and PENDING", async () => {
    const { passport } = await f.mint();
    const result = await f.registry.sendUpdateMetadata(f.authority.getSender(), {
      itemIndex: 0n,
      metadataHash: 777n,
      contentPath: "SP-0-v2.json",
    });
    expectTx(result.transactions, { from: f.registry.address, to: passport.address, op: Op.applyMetadata, success: true });

    const data = await passport.getPassportData();
    expect(data.verificationStatus).toBe(VerificationStatus.PENDING);
    expect(data.metadataHash).toBe(777n);
    expect(data.evidenceHash).toBe(0n);
    expect(snakeToString((await passport.getNftData()).content!)).toBe("SP-0-v2.json");
  });

  it("update_metadata from a verifier is rejected (authority only)", async () => {
    await f.mint();
    const result = await f.registry.sendUpdateMetadata(f.verifier.getSender(), {
      itemIndex: 0n,
      metadataHash: 777n,
      contentPath: "x.json",
    });
    expectTx(result.transactions, { to: f.registry.address, success: false, exitCode: Errors.notAuthority });
  });

  it("rebind_chip by a verifier moves the binding and sets PENDING", async () => {
    const { passport, chipUidHash } = await f.mint();
    const newChip = sha256("replacement-chip");
    const result = await f.registry.sendRebindChip(f.verifier.getSender(), {
      itemIndex: 0n,
      oldChipUidHash: chipUidHash,
      newChipUidHash: newChip,
    });
    expectTx(result.transactions, { from: f.registry.address, to: passport.address, op: Op.applyChip, success: true });

    const data = await passport.getPassportData();
    expect(data.verificationStatus).toBe(VerificationStatus.PENDING);
    expect(data.chipUidHash).toBe(newChip);
    expect(await f.registry.getItemByChip(newChip)).toBe(0n);
    expect(await f.registry.getItemByChip(chipUidHash)).toBe(-1n);
  });

  it("rebind_chip rejects strangers, a wrong old chip and a chip bound elsewhere", async () => {
    const first = await f.mint();
    const second = await f.mint();

    const byStranger = await f.registry.sendRebindChip(f.stranger.getSender(), {
      itemIndex: 0n,
      oldChipUidHash: first.chipUidHash,
      newChipUidHash: sha256("x"),
    });
    expectTx(byStranger.transactions, { to: f.registry.address, success: false, exitCode: Errors.notVerifier });

    const wrongOld = await f.registry.sendRebindChip(f.verifier.getSender(), {
      itemIndex: 0n,
      oldChipUidHash: second.chipUidHash,
      newChipUidHash: sha256("x"),
    });
    expectTx(wrongOld.transactions, { to: f.registry.address, success: false, exitCode: Errors.chipNotBoundToItem });

    const taken = await f.registry.sendRebindChip(f.verifier.getSender(), {
      itemIndex: 0n,
      oldChipUidHash: first.chipUidHash,
      newChipUidHash: second.chipUidHash,
    });
    expectTx(taken.transactions, { to: f.registry.address, success: false, exitCode: Errors.chipAlreadyBound });

    expect((await first.passport.getPassportData()).verificationStatus).toBe(VerificationStatus.APPROVED);
    expect(await f.registry.getItemByChip(first.chipUidHash)).toBe(0n);
  });
});

describe("6. direct transfer", () => {
  it("lets the owner transfer, notifies the new owner and returns excess", async () => {
    const { passport } = await f.mint();
    const result = await passport.sendTransfer(
      f.owner.getSender(),
      {
        newOwner: f.buyer.address,
        responseDestination: f.owner.address,
        forwardAmount: toNano("0.01"),
        forwardPayload: beginCell().storeUint(7, 32).endCell(),
      },
      toNano("0.1"),
    );
    expectTx(result.transactions, { from: f.owner.address, to: passport.address, success: true });
    expectTx(result.transactions, { from: passport.address, to: f.buyer.address, op: Op.ownershipAssigned, value: toNano("0.01") });
    expectTx(result.transactions, { from: passport.address, to: f.owner.address, op: Op.excesses });
    expect((await passport.getNftData()).owner?.equals(f.buyer.address)).toBe(true);
  });

  it("transfers without a notification or excess when none are requested", async () => {
    const { passport } = await f.mint();
    const result = await passport.sendTransfer(f.owner.getSender(), { newOwner: f.buyer.address }, toNano("0.05"));
    expectTx(result.transactions, { to: passport.address, success: true });
    expect((await passport.getNftData()).owner?.equals(f.buyer.address)).toBe(true);
  });

  it("rejects a transfer from anyone but the owner, including the registry authority and verifier", async () => {
    const { passport } = await f.mint();
    for (const sender of [f.stranger, f.authority, f.verifier]) {
      const result = await passport.sendTransfer(sender.getSender(), { newOwner: sender.address }, toNano("0.1"));
      expectTx(result.transactions, { to: passport.address, success: false, exitCode: Errors.notOwner });
    }
    expect((await passport.getNftData()).owner?.equals(f.owner.address)).toBe(true);
  });

  it("the old owner cannot transfer after the transfer", async () => {
    const { passport } = await f.mint();
    await passport.sendTransfer(f.owner.getSender(), { newOwner: f.buyer.address }, toNano("0.05"));
    const result = await passport.sendTransfer(f.owner.getSender(), { newOwner: f.owner.address }, toNano("0.05"));
    expectTx(result.transactions, { to: passport.address, success: false, exitCode: Errors.notOwner });
  });

  it("rejects a transfer whose value does not cover the forward amount", async () => {
    const { passport } = await f.mint();
    const result = await passport.sendTransfer(
      f.owner.getSender(),
      { newOwner: f.buyer.address, forwardAmount: toNano("1") },
      toNano("0.5"),
    );
    expectTx(result.transactions, { to: passport.address, success: false, exitCode: Errors.notEnoughValue });
  });
});

describe("7. event chain", () => {
  it("every change emits an event, increments event_count and extends last_event_hash", async () => {
    const { result: mintResult, passport, chipUidHash } = await f.mint();
    const steps = [
      mintResult,
      await f.registry.sendSetVerification(f.verifier.getSender(), { itemIndex: 0n, status: VerificationStatus.REJECTED }),
      await f.registry.sendUpdateMetadata(f.authority.getSender(), { itemIndex: 0n, metadataHash: 5n, contentPath: "v2.json" }),
      await f.registry.sendRebindChip(f.verifier.getSender(), {
        itemIndex: 0n,
        oldChipUidHash: chipUidHash,
        newChipUidHash: sha256("new"),
      }),
      await passport.sendTransfer(f.owner.getSender(), { newOwner: f.buyer.address }, toNano("0.05")),
    ];
    const expectedOps = [
      EventOp.minted,
      EventOp.verificationChanged,
      EventOp.metadataUpdated,
      EventOp.chipRebound,
      EventOp.transferred,
    ];

    let hash = 0n;
    for (const [i, step] of steps.entries()) {
      const events = eventsOf(step.transactions, passport.address);
      expect(events).toHaveLength(1);
      const event = events[0]!.beginParse();
      expect(event.loadUint(32)).toBe(expectedOps[i]);
      expect(event.loadUint(32)).toBe(i + 1); // eventIndex
      hash = nextEventHash(hash, events[0]!);

    }
    const data = await passport.getPassportData();
    expect(data.eventCount).toBe(steps.length);
    expect(data.lastEventHash).toBe(hash);
  });

  it("a rejected operation emits no event and leaves the chain unchanged", async () => {
    const { passport } = await f.mint();
    const before = await passport.getPassportData();
    const result = await passport.sendTransfer(f.stranger.getSender(), { newOwner: f.stranger.address }, toNano("0.05"));
    expect(eventsOf(result.transactions, passport.address)).toHaveLength(0);
    const after = await passport.getPassportData();
    expect(after.eventCount).toBe(before.eventCount);
    expect(after.lastEventHash).toBe(before.lastEventHash);
  });
});

describe("8. authority manages verifiers and its own role", () => {
  it("adds a verifier who can then mint", async () => {
    expect(await f.registry.getIsVerifier(f.stranger.address)).toBe(false);
    const result = await f.registry.sendAddVerifier(f.authority.getSender(), f.stranger.address);
    expectTx(result.transactions, { to: f.registry.address, success: true });
    expect(await f.registry.getIsVerifier(f.stranger.address)).toBe(true);

    const { result: mint } = await f.mint({ by: f.stranger });
    expectTx(mint.transactions, { from: f.registry.address, op: Op.initPassport, success: true });
  });

  it("a removed verifier can no longer mint, verify or rebind", async () => {
    const { chipUidHash } = await f.mint();
    await f.registry.sendRemoveVerifier(f.authority.getSender(), f.verifier.address);
    expect(await f.registry.getIsVerifier(f.verifier.address)).toBe(false);

    const { result: mint } = await f.mint();
    expectTx(mint.transactions, { to: f.registry.address, success: false, exitCode: Errors.notVerifier });
    const verify = await f.registry.sendSetVerification(f.verifier.getSender(), { itemIndex: 0n, status: VerificationStatus.REVOKED });
    expectTx(verify.transactions, { to: f.registry.address, success: false, exitCode: Errors.notVerifier });
    const rebind = await f.registry.sendRebindChip(f.verifier.getSender(), {
      itemIndex: 0n,
      oldChipUidHash: chipUidHash,
      newChipUidHash: 1n,
    });
    expectTx(rebind.transactions, { to: f.registry.address, success: false, exitCode: Errors.notVerifier });
  });

  it("only the authority manages verifiers", async () => {
    for (const sender of [f.stranger, f.verifier]) {
      const add = await f.registry.sendAddVerifier(sender.getSender(), sender.address);
      expectTx(add.transactions, { to: f.registry.address, success: false, exitCode: Errors.notAuthority });
      const remove = await f.registry.sendRemoveVerifier(sender.getSender(), f.verifier.address);
      expectTx(remove.transactions, { to: f.registry.address, success: false, exitCode: Errors.notAuthority });
    }
    expect(await f.registry.getIsVerifier(f.stranger.address)).toBe(false);
    expect(await f.registry.getIsVerifier(f.verifier.address)).toBe(true);
  });

  it("change_authority hands the role over; the old authority loses it", async () => {
    const byStranger = await f.registry.sendChangeAuthority(f.stranger.getSender(), f.stranger.address);
    expectTx(byStranger.transactions, { to: f.registry.address, success: false, exitCode: Errors.notAuthority });

    await f.registry.sendChangeAuthority(f.authority.getSender(), f.buyer.address);
    expect((await f.registry.getAuthority()).equals(f.buyer.address)).toBe(true);
    expect((await f.registry.getCollectionData()).owner.equals(f.buyer.address)).toBe(true);

    const oldAuthority = await f.registry.sendAddVerifier(f.authority.getSender(), f.stranger.address);
    expectTx(oldAuthority.transactions, { to: f.registry.address, success: false, exitCode: Errors.notAuthority });
    const newAuthority = await f.registry.sendAddVerifier(f.buyer.getSender(), f.stranger.address);
    expectTx(newAuthority.transactions, { to: f.registry.address, success: true });
  });
});

describe("9. standard get methods and messages", () => {
  it("get_collection_data returns the count, TEP-64 content and the authority", async () => {
    await f.mint();
    const data = await f.registry.getCollectionData();
    expect(data.nextItemIndex).toBe(1n);
    expect(data.owner.equals(f.authority.address)).toBe(true);
    const content = data.collectionContent.beginParse();
    expect(content.loadUint(8)).toBe(0x01);
    expect(content.loadStringTail()).toBe(COLLECTION_URL);
  });

  it("get_nft_content joins the common prefix and the individual content", async () => {
    const { passport } = await f.mint();
    const nft = await passport.getNftData();
    const full = await f.registry.getNftContent(nft.index, nft.content!);
    const slice = full.beginParse();
    expect(slice.loadUint(8)).toBe(0x01);
    expect(slice.loadStringTail()).toBe(COMMON_CONTENT_URL + "SP-0.json");
  });

  it("royalty_params returns 0% and the royalty address; the TEP-66 message is answered", async () => {
    const params = await f.registry.getRoyaltyParams();
    expect(params.numerator).toBe(0);
    expect(params.denominator).toBe(1000);
    expect(params.royaltyAddress.equals(f.authority.address)).toBe(true);

    const result = await f.registry.sendGetRoyaltyParams(f.stranger.getSender());
    expectTx(result.transactions, { from: f.registry.address, to: f.stranger.address, op: Op.reportRoyaltyParams });
  });

  it("get_static_data is answered with the index and the collection", async () => {
    const { passport } = await f.mint();
    const result = await passport.sendGetStaticData(f.stranger.getSender(), toNano("0.05"), 9n);
    const reply = expectTx(result.transactions, { from: passport.address, to: f.stranger.address, op: Op.reportStaticData });
    const body = reply.inMessage!.body.beginParse();
    body.skip(32);
    expect(body.loadUintBig(64)).toBe(9n);
    expect(body.loadUintBig(256)).toBe(0n);
    expect(body.loadAddress().equals(f.registry.address)).toBe(true);
  });

  it("an empty passport address reports itself as not initialized", async () => {
    const address = await f.registry.getNftAddressByIndex(3n);
    const passport = f.blockchain.openContract(ArtworkPassport.createFromAddress(address));
    // Not deployed: get methods are unavailable, which is how wallets see a missing NFT.
    await expect(passport.getNftData()).rejects.toThrow();
  });

  it("unknown operations are rejected and plain top-ups accepted", async () => {
    const unknown = beginCell().storeUint(0xdeadbeef, 32).storeUint(0, 64).endCell();
    const toRegistry = await f.stranger.send({ to: f.registry.address, value: toNano("0.05"), body: unknown });
    expectTx(toRegistry.transactions, { to: f.registry.address, success: false, exitCode: Errors.unknownOp });

    const topUp = await f.stranger.send({ to: f.registry.address, value: toNano("0.05") });
    expectTx(topUp.transactions, { to: f.registry.address, success: true });
  });
});

describe("10. storage balance and excess TON", () => {
  it("the minted passport keeps the storage reserve and the minter gets the excess back", async () => {
    const { result, passport } = await f.mint();
    const excess = expectTx(result.transactions, { from: passport.address, to: f.verifier.address, op: Op.excesses });
    expect(excess.inMessage!.info.type === "internal" && excess.inMessage!.info.value.coins).toBeGreaterThan(0n);

    const balance = (await f.blockchain.getContract(passport.address)).balance;
    expect(balance).toBeGreaterThanOrEqual(MIN_STORAGE_BALANCE);
    expect(balance).toBeLessThan(MIN_STORAGE_BALANCE + toNano("0.001"));
  });

  it("the registry balance does not drain over many operations", async () => {
    const before = (await f.blockchain.getContract(f.registry.address)).balance;
    const { chipUidHash } = await f.mint();
    await f.registry.sendSetVerification(f.verifier.getSender(), { itemIndex: 0n, status: VerificationStatus.REVOKED });
    await f.registry.sendRebindChip(f.verifier.getSender(), { itemIndex: 0n, oldChipUidHash: chipUidHash, newChipUidHash: 9n });
    await f.registry.sendUpdateMetadata(f.authority.getSender(), { itemIndex: 0n, metadataHash: 1n, contentPath: "a.json" });
    await f.registry.sendAddVerifier(f.authority.getSender(), f.stranger.address);
    const after = (await f.blockchain.getContract(f.registry.address)).balance;
    // Only storage rent may be charged; operations are paid by their senders.
    expect(before - after).toBeLessThan(toNano("0.001"));
  });

  it("passport operations return the excess to the sender and keep the reserve", async () => {
    const { passport } = await f.mint();
    const result = await f.registry.sendSetVerification(
      f.verifier.getSender(),
      { itemIndex: 0n, status: VerificationStatus.REVOKED },
      toNano("1"),
    );
    const excess = expectTx(result.transactions, { from: passport.address, to: f.verifier.address, op: Op.excesses });
    const value = excess.inMessage!.info.type === "internal" ? excess.inMessage!.info.value.coins : 0n;
    expect(value).toBeGreaterThan(toNano("0.95"));
    const balance = (await f.blockchain.getContract(passport.address)).balance;
    expect(balance).toBeLessThan(MIN_STORAGE_BALANCE + toNano("0.001"));
  });

  it("authority operations on the registry return the excess", async () => {
    const result = await f.registry.sendAddVerifier(f.authority.getSender(), f.stranger.address, toNano("1"));
    const excess = expectTx(result.transactions, { from: f.registry.address, to: f.authority.address, op: Op.excesses });
    const value = excess.inMessage!.info.type === "internal" ? excess.inMessage!.info.value.coins : 0n;
    expect(value).toBeGreaterThan(toNano("0.99"));
    expectNoTx(result.transactions, { from: f.registry.address, to: f.authority.address, success: false });
  });
});
