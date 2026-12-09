import { Address, beginCell, Cell, Contract, contractAddress, ContractProvider, Sender, SendMode, toNano } from "@ton/core";
import { SALE_CODE_BOC64 } from "./saleCode.js";

/** SpiritSale code, embedded so the API can compute sale addresses without build/. */
export function saleCode(): Cell {
  return Cell.fromBase64(SALE_CODE_BOC64);
}

/** Must match contracts/sale.tolk. */
export const SaleOp = {
  deploy: 0x53505300,
  buy: 0x53505301,
  cancel: 0x53505302,
} as const;

export const SaleState = {
  AWAITING_NFT: 0,
  ACTIVE: 1,
  SOLD: 2,
  CANCELLED: 3,
} as const;
export type SaleStateValue = (typeof SaleState)[keyof typeof SaleState];

export const SaleErrors = {
  notSellerOrAuthority: 401,
  wrongNft: 405,
  invalidState: 411,
  notEnoughValue: 414,
  unknownOp: 0xffff,
} as const;

export const BPS_DENOMINATOR = 10000n;
/** The buyer sends price + this; the unspent part comes back as change. */
export const BUY_GAS_RESERVE = toNano("0.1");
/** Minimum value of a cancel message once the passport is on the contract. */
export const MIN_CANCEL_VALUE = toNano("0.1");
/** forward_ton_amount the seller attaches to the passport transfer, so the sale contract is notified. */
export const SALE_NFT_FORWARD_AMOUNT = toNano("0.05");
/** Value the seller sends with the transfer: forward amount + passport gas. */
export const SALE_NFT_TRANSFER_VALUE = toNano("0.1");
/** Value the service wallet sends with the deployment (storage reserve). */
export const SALE_DEPLOY_VALUE = toNano("0.06");

/** Commission shares in basis points, from the release spec (block D). */
export const SaleShares = {
  PRIMARY: { spiritBps: 1200, artistBps: 800 },
  RESALE: { spiritBps: 200, artistBps: 200 },
} as const;

export type SpiritSaleConfig = {
  nft: Address;
  registry: Address;
  seller: Address;
  price: bigint;
  spirit: Address;
  spiritBps: number;
  artist: Address;
  artistBps: number;
  authority: Address;
  /** Backend listing nonce: makes every listing's address unique. */
  saleId: bigint;
};

export type SaleData = {
  state: SaleStateValue;
  nft: Address;
  registry: Address;
  seller: Address;
  price: bigint;
  spirit: Address;
  spiritBps: number;
  artist: Address;
  artistBps: number;
  authority: Address;
  buyer: Address | null;
  soldAt: number;
  saleId: bigint;
};

export function saleConfigToCell(config: SpiritSaleConfig): Cell {
  const fees = beginCell()
    .storeAddress(config.spirit)
    .storeUint(config.spiritBps, 16)
    .storeAddress(config.artist)
    .storeUint(config.artistBps, 16)
    .endCell();
  const parties = beginCell()
    .storeAddress(config.registry)
    .storeAddress(config.authority)
    .storeUint(config.saleId, 64)
    .endCell();
  return beginCell()
    .storeUint(SaleState.AWAITING_NFT, 8)
    .storeCoins(config.price)
    .storeAddress(config.nft)
    .storeAddress(config.seller)
    .storeAddress(null) // buyer
    .storeUint(0, 32) // sold_at
    .storeRef(fees)
    .storeRef(parties)
    .endCell();
}

/** Payouts for a price: the seller gets the rest, including the rounding remainder. */
export function splitPrice(price: bigint, spiritBps: number, artistBps: number) {
  const spirit = (price * BigInt(spiritBps)) / BPS_DENOMINATOR;
  const artist = (price * BigInt(artistBps)) / BPS_DENOMINATOR;
  return { spirit, artist, seller: price - spirit - artist };
}

export class SpiritSale implements Contract {
  constructor(
    readonly address: Address,
    readonly init?: { code: Cell; data: Cell },
  ) {}

  static createFromAddress(address: Address) {
    return new SpiritSale(address);
  }

  static createFromConfig(config: SpiritSaleConfig, code: Cell, workchain = 0) {
    const data = saleConfigToCell(config);
    const init = { code, data };
    return new SpiritSale(contractAddress(workchain, init), init);
  }

  static deployBody(queryId = 0n): Cell {
    return beginCell().storeUint(SaleOp.deploy, 32).storeUint(queryId, 64).endCell();
  }

  static buyBody(queryId = 0n): Cell {
    return beginCell().storeUint(SaleOp.buy, 32).storeUint(queryId, 64).endCell();
  }

  static cancelBody(queryId = 0n): Cell {
    return beginCell().storeUint(SaleOp.cancel, 32).storeUint(queryId, 64).endCell();
  }

  async sendDeploy(provider: ContractProvider, via: Sender, value = SALE_DEPLOY_VALUE) {
    await provider.internal(via, { value, sendMode: SendMode.PAY_GAS_SEPARATELY, body: SpiritSale.deployBody() });
  }

  async sendBuy(provider: ContractProvider, via: Sender, value: bigint) {
    await provider.internal(via, { value, sendMode: SendMode.PAY_GAS_SEPARATELY, body: SpiritSale.buyBody() });
  }

  async sendCancel(provider: ContractProvider, via: Sender, value = MIN_CANCEL_VALUE) {
    await provider.internal(via, { value, sendMode: SendMode.PAY_GAS_SEPARATELY, body: SpiritSale.cancelBody() });
  }

  async sendRaw(provider: ContractProvider, via: Sender, body: Cell, value: bigint) {
    await provider.internal(via, { value, sendMode: SendMode.PAY_GAS_SEPARATELY, body });
  }

  async getSaleData(provider: ContractProvider): Promise<SaleData> {
    const { stack } = await provider.get("get_sale_data", []);
    return {
      state: stack.readNumber() as SaleStateValue,
      nft: stack.readAddress(),
      registry: stack.readAddress(),
      seller: stack.readAddress(),
      price: stack.readBigNumber(),
      spirit: stack.readAddress(),
      spiritBps: stack.readNumber(),
      artist: stack.readAddress(),
      artistBps: stack.readNumber(),
      authority: stack.readAddress(),
      buyer: stack.readAddressOpt(),
      soldAt: stack.readNumber(),
      saleId: stack.readBigNumber(),
    };
  }
}
