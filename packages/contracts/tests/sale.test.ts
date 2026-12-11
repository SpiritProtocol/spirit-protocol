// Contract tests C.1, items 11–17 (docs/release-v1.2.0.md, blocks C and D):
// the SpiritSale contract.

import { Address, beginCell, toNano } from "@ton/core";
import { SandboxContract, TreasuryContract } from "@ton/sandbox";
import { beforeEach, describe, expect, it } from "vitest";
import { loadCode } from "../wrappers/code.js";
import { ArtworkPassport } from "../wrappers/ArtworkPassport.js";
import { MIN_STORAGE_BALANCE, Op } from "../wrappers/constants.js";
import {
  BUY_GAS_RESERVE,
  SALE_NFT_FORWARD_AMOUNT,
  SALE_NFT_TRANSFER_VALUE,
  SaleErrors,
  SaleShares,
  SaleState,
  saleCode as embeddedSaleCode,
  SpiritSale,
  splitPrice,
} from "../wrappers/SpiritSale.js";
import { expectNoTx, expectTx, Fixture, setup } from "./fixture.js";

let f: Fixture;
let spirit: SandboxContract<TreasuryContract>;
const saleCode = loadCode("sale");
let saleCounter = 0n;

beforeEach(async () => {
  f = await setup();
  spirit = await f.blockchain.treasury("spirit");
});

type Shares = { spiritBps: number; artistBps: number };

/** Deploys a sale from the authority (the Spirit service wallet). */
async function deploySale(opts: {
  passport: SandboxContract<ArtworkPassport>;
  price: bigint;
  shares?: Shares;
  seller?: Address;
}) {
  const shares = opts.shares ?? SaleShares.PRIMARY;
  const sale = f.blockchain.openContract(
    SpiritSale.createFromConfig(
      {
        nft: opts.passport.address,
        registry: f.registry.address,
        seller: opts.seller ?? f.owner.address,
        price: opts.price,
        spirit: spirit.address,
        spiritBps: shares.spiritBps,
        artist: f.artist.address,
        artistBps: shares.artistBps,
        authority: f.authority.address,
        saleId: ++saleCounter,
      },
      saleCode,
    ),
  );
  const deploy = await sale.sendDeploy(f.authority.getSender());
  expectTx(deploy.transactions, { from: f.authority.address, to: sale.address, deploy: true, success: true });
  return sale;
}

/** The holder transfers the passport to the sale contract with a notification. */
async function putOnSale(
  passport: SandboxContract<ArtworkPassport>,
  sale: SandboxContract<SpiritSale>,
  from: SandboxContract<TreasuryContract> = f.owner,
) {
  return passport.sendTransfer(
    from.getSender(),
    { newOwner: sale.address, responseDestination: from.address, forwardAmount: SALE_NFT_FORWARD_AMOUNT },
    SALE_NFT_TRANSFER_VALUE,
  );
}

async function ownerOf(passport: SandboxContract<ArtworkPassport>) {
  return (await passport.getNftData()).owner!;
}

/** A minted passport listed by its owner, ready to buy. */
async function activeSale(price: bigint, shares?: Shares) {
  const { passport } = await f.mint();
  const sale = await deploySale({ passport, price, shares });
  await putOnSale(passport, sale);
  expect((await sale.getSaleData()).state).toBe(SaleState.ACTIVE);
  return { passport, sale };
}

describe("11. primary sale", () => {
  it("pays Spirit 12%, the artist 8%, the seller the rest and hands over the NFT in one transaction", async () => {
    const price = toNano("10");
    const { passport, sale } = await activeSale(price, SaleShares.PRIMARY);

    const result = await sale.sendBuy(f.buyer.getSender(), price + BUY_GAS_RESERVE);

    const buyTx = expectTx(result.transactions, { from: f.buyer.address, to: sale.address, success: true });
    expect(buyTx.outMessagesCount).toBe(5); // NFT, three payouts, change
    expectTx(result.transactions, { from: sale.address, to: spirit.address, value: toNano("1.2") });
    expectTx(result.transactions, { from: sale.address, to: f.artist.address, value: toNano("0.8") });
    expectTx(result.transactions, { from: sale.address, to: f.owner.address, value: toNano("8") });
    expectTx(result.transactions, { from: sale.address, to: passport.address, op: Op.transfer, success: true });

    expect((await ownerOf(passport)).equals(f.buyer.address)).toBe(true);
    const data = await sale.getSaleData();
    expect(data.state).toBe(SaleState.SOLD);
    expect(data.buyer!.equals(f.buyer.address)).toBe(true);
    expect(data.soldAt).toBe(f.blockchain.now);
  });
});

describe("12. resale", () => {
  it("pays 2% / 2% and the seller gets the rest", async () => {
    const price = toNano("10");
    const { sale } = await activeSale(price, SaleShares.RESALE);

    const result = await sale.sendBuy(f.buyer.getSender(), price + BUY_GAS_RESERVE);

    expectTx(result.transactions, { from: sale.address, to: spirit.address, value: toNano("0.2") });
    expectTx(result.transactions, { from: sale.address, to: f.artist.address, value: toNano("0.2") });
    expectTx(result.transactions, { from: sale.address, to: f.owner.address, value: toNano("9.6") });
  });
});

describe("13. rounding", () => {
  it("the three payouts add up to the price and the remainder goes to the seller", async () => {
    const price = 1_000_000_007n; // 1.000000007 TON, not divisible by 10000
    const expected = splitPrice(price, 1200, 800);
    expect(expected).toEqual({ spirit: 120_000_000n, artist: 80_000_000n, seller: 800_000_007n });
    expect(expected.spirit + expected.artist + expected.seller).toBe(price);

    const { sale } = await activeSale(price, SaleShares.PRIMARY);
    const result = await sale.sendBuy(f.buyer.getSender(), price + BUY_GAS_RESERVE);

    expectTx(result.transactions, { from: sale.address, to: spirit.address, value: expected.spirit });
    expectTx(result.transactions, { from: sale.address, to: f.artist.address, value: expected.artist });
    expectTx(result.transactions, { from: sale.address, to: f.owner.address, value: expected.seller });
  });
});

describe("14. payment amount", () => {
  it("rejects a payment below price + gas and returns it in full; the NFT stays on the contract", async () => {
    const price = toNano("10");
    const { passport, sale } = await activeSale(price);
    const before = await f.buyer.getBalance();

    const result = await sale.sendBuy(f.buyer.getSender(), price);

    const refund = expectTx(result.transactions, { from: sale.address, to: f.buyer.address });
    const refundValue = refund.inMessage!.info.type === "internal" ? refund.inMessage!.info.value.coins : 0n;
    expect(refundValue).toBeGreaterThan(price - toNano("0.01"));
    expectNoTx(result.transactions, { from: sale.address, to: spirit.address });
    expectNoTx(result.transactions, { from: sale.address, to: passport.address });
    expect(before - (await f.buyer.getBalance())).toBeLessThan(toNano("0.02"));
    expect((await sale.getSaleData()).state).toBe(SaleState.ACTIVE);
    expect((await ownerOf(passport)).equals(sale.address)).toBe(true);
  });

  it("returns an overpayment to the buyer", async () => {
    const price = toNano("10");
    const { sale } = await activeSale(price);
    const before = await f.buyer.getBalance();

    await sale.sendBuy(f.buyer.getSender(), price + toNano("5"));

    const spent = before - (await f.buyer.getBalance());
    // About the price: the 5 TON come back, gas is small, and the contract's
    // spare deploy value above its storage reserve goes to the buyer too.
    expect(spent).toBeGreaterThan(price - toNano("0.02"));
    expect(spent).toBeLessThan(price + toNano("0.05"));
    // The contract keeps only its storage reserve.
    expect((await f.blockchain.getContract(sale.address)).balance).toBeLessThanOrEqual(MIN_STORAGE_BALANCE);
  });

  it("treats a plain transfer without payload as a purchase", async () => {
    const price = toNano("10");
    const { passport, sale } = await activeSale(price);

    await f.buyer.send({ to: sale.address, value: price + BUY_GAS_RESERVE, bounce: true });

    expect((await ownerOf(passport)).equals(f.buyer.address)).toBe(true);
  });
});

describe("15. accepting the NFT", () => {
  it("cannot be bought before the NFT arrives", async () => {
    const { passport } = await f.mint();
    const price = toNano("10");
    const sale = await deploySale({ passport, price });

    const result = await sale.sendBuy(f.buyer.getSender(), price + BUY_GAS_RESERVE);

    expectTx(result.transactions, { from: sale.address, to: f.buyer.address });
    expectNoTx(result.transactions, { from: sale.address, to: f.owner.address });
    expect((await sale.getSaleData()).state).toBe(SaleState.AWAITING_NFT);
    expect((await ownerOf(passport)).equals(f.owner.address)).toBe(true);
  });

  it("rejects an ownership notification that does not come from its passport", async () => {
    const { passport } = await f.mint();
    const sale = await deploySale({ passport, price: toNano("10") });
    const fake = beginCell()
      .storeUint(Op.ownershipAssigned, 32)
      .storeUint(0, 64)
      .storeAddress(f.owner.address)
      .storeBit(0)
      .endCell();

    const result = await sale.sendRaw(f.stranger.getSender(), fake, toNano("0.1"));

    expectTx(result.transactions, { to: sale.address, success: false, exitCode: SaleErrors.wrongNft });
    expect((await sale.getSaleData()).state).toBe(SaleState.AWAITING_NFT);
  });

  it("rejects another passport sent to it", async () => {
    const { passport } = await f.mint();
    const { passport: other } = await f.mint();
    const sale = await deploySale({ passport, price: toNano("10") });

    const result = await putOnSale(other, sale);

    expectTx(result.transactions, { from: other.address, to: sale.address, success: false, exitCode: SaleErrors.wrongNft });
    expect((await sale.getSaleData()).state).toBe(SaleState.AWAITING_NFT);
  });

  it("returns its passport when it comes from someone other than the seller", async () => {
    const { passport } = await f.mint({ to: f.stranger.address });
    const sale = await deploySale({ passport, price: toNano("10"), seller: f.owner.address });

    const result = await putOnSale(passport, sale, f.stranger);

    expectTx(result.transactions, { from: sale.address, to: passport.address, op: Op.transfer, success: true });
    expect((await ownerOf(passport)).equals(f.stranger.address)).toBe(true);
    expect((await sale.getSaleData()).state).toBe(SaleState.AWAITING_NFT);
  });
});

describe("16. cancel", () => {
  it("the seller cancels and gets the NFT back", async () => {
    const { passport, sale } = await activeSale(toNano("10"));

    const result = await sale.sendCancel(f.owner.getSender());

    expectTx(result.transactions, { from: sale.address, to: passport.address, op: Op.transfer, success: true });
    expect((await ownerOf(passport)).equals(f.owner.address)).toBe(true);
    expect((await sale.getSaleData()).state).toBe(SaleState.CANCELLED);

    // A cancelled sale cannot be bought.
    const buy = await sale.sendBuy(f.buyer.getSender(), toNano("10") + BUY_GAS_RESERVE);
    expectNoTx(buy.transactions, { from: sale.address, to: f.owner.address });
  });

  it("the Spirit authority can cancel too", async () => {
    const { passport, sale } = await activeSale(toNano("10"));

    await sale.sendCancel(f.authority.getSender());

    expect((await ownerOf(passport)).equals(f.owner.address)).toBe(true);
    expect((await sale.getSaleData()).state).toBe(SaleState.CANCELLED);
  });

  it("a stranger cannot cancel", async () => {
    const { passport, sale } = await activeSale(toNano("10"));

    const result = await sale.sendCancel(f.stranger.getSender());

    expectTx(result.transactions, { to: sale.address, success: false, exitCode: SaleErrors.notSellerOrAuthority });
    expect((await sale.getSaleData()).state).toBe(SaleState.ACTIVE);
    expect((await ownerOf(passport)).equals(sale.address)).toBe(true);
  });

  it("after the sale neither cancel nor a second purchase is possible", async () => {
    const price = toNano("10");
    const { passport, sale } = await activeSale(price);
    await sale.sendBuy(f.buyer.getSender(), price + BUY_GAS_RESERVE);

    const cancel = await sale.sendCancel(f.owner.getSender());
    expectTx(cancel.transactions, { to: sale.address, success: false, exitCode: SaleErrors.invalidState });

    const second = await f.blockchain.treasury("second-buyer");
    const buyAgain = await sale.sendBuy(second.getSender(), price + BUY_GAS_RESERVE);
    expectTx(buyAgain.transactions, { from: sale.address, to: second.address });
    expectNoTx(buyAgain.transactions, { from: sale.address, to: f.owner.address });
    expect((await ownerOf(passport)).equals(f.buyer.address)).toBe(true);
  });

  it("cancelling before the NFT arrives closes the sale; the NFT sent later goes back", async () => {
    const { passport } = await f.mint();
    const sale = await deploySale({ passport, price: toNano("10") });

    await sale.sendCancel(f.owner.getSender());
    expect((await sale.getSaleData()).state).toBe(SaleState.CANCELLED);

    await putOnSale(passport, sale);
    expect((await ownerOf(passport)).equals(f.owner.address)).toBe(true);
  });
});

describe("17. fixed terms", () => {
  it("keeps the shares and recipients set at deployment", async () => {
    const { sale } = await activeSale(toNano("10"), SaleShares.RESALE);
    const before = await sale.getSaleData();

    const unknown = await sale.sendRaw(f.owner.getSender(), beginCell().storeUint(0x12345678, 32).storeUint(0, 64).endCell(), toNano("0.1"));
    expectTx(unknown.transactions, { to: sale.address, success: false, exitCode: SaleErrors.unknownOp });

    const after = await sale.getSaleData();
    expect(after.spiritBps).toBe(200);
    expect(after.artistBps).toBe(200);
    expect(after.spirit.equals(before.spirit)).toBe(true);
    expect(after.artist.equals(before.artist)).toBe(true);
    expect(after.seller.equals(before.seller)).toBe(true);
    expect(after.price).toBe(before.price);
  });

  it("a sale whose shares add up to more than 10000 never activates and never pays out", async () => {
    const { passport } = await f.mint();
    const price = toNano("10");
    const sale = await deploySale({ passport, price, shares: { spiritBps: 9000, artistBps: 2000 } });

    await putOnSale(passport, sale);
    expect((await ownerOf(passport)).equals(f.owner.address)).toBe(true);
    expect((await sale.getSaleData()).state).toBe(SaleState.AWAITING_NFT);

    const buy = await sale.sendBuy(f.buyer.getSender(), price + BUY_GAS_RESERVE);
    expectNoTx(buy.transactions, { from: sale.address, to: spirit.address });
  });

  it("the code embedded for the API is the compiled contract", () => {
    expect(embeddedSaleCode().hash().equals(saleCode.hash())).toBe(true);
  });

  it("the address depends on every term, so the backend can recognise its own contracts", () => {
    const base = {
      nft: f.owner.address,
      registry: f.registry.address,
      seller: f.owner.address,
      price: toNano("10"),
      spirit: spirit.address,
      spiritBps: 1200,
      artist: f.artist.address,
      artistBps: 800,
      authority: f.authority.address,
      saleId: 1n,
    };
    const address = SpiritSale.createFromConfig(base, saleCode).address;
    expect(SpiritSale.createFromConfig({ ...base }, saleCode).address.equals(address)).toBe(true);
    expect(SpiritSale.createFromConfig({ ...base, spiritBps: 0 }, saleCode).address.equals(address)).toBe(false);
    expect(SpiritSale.createFromConfig({ ...base, spirit: f.stranger.address }, saleCode).address.equals(address)).toBe(false);
    expect(SpiritSale.createFromConfig({ ...base, saleId: 2n }, saleCode).address.equals(address)).toBe(false);
  });
});
