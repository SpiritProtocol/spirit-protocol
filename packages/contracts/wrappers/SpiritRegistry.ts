import {
  Address,
  beginCell,
  Cell,
  Contract,
  contractAddress,
  ContractProvider,
  Dictionary,
  Sender,
  SendMode,
  TupleBuilder,
} from "@ton/core";
import { MIN_PASSPORT_OP_VALUE, Op, VerificationStatusValue } from "./constants.js";

export type RoyaltyParams = {
  numerator: number;
  denominator: number;
  royaltyAddress: Address;
};

export type SpiritRegistryConfig = {
  authority: Address;
  verifiers?: Address[];
  /** Full TEP-64 collection metadata URL, e.g. https://api.example/metadata/collection.json */
  collectionMetadataUrl: string;
  /** Prefix of every passport's metadata URL, e.g. https://api.example/metadata/ */
  commonContentUrl: string;
  itemCode: Cell;
  royalty: RoyaltyParams;
};

/** TEP-64 off-chain content cell: 0x01 + URL as a snake string. */
export function offchainContent(url: string): Cell {
  return beginCell().storeUint(0x01, 8).storeStringTail(url).endCell();
}

/** Plain snake string, used for the common prefix and the individual item content. */
export function snakeString(value: string): Cell {
  return beginCell().storeStringTail(value).endCell();
}

export function registryConfigToCell(config: SpiritRegistryConfig): Cell {
  const verifiers = Dictionary.empty(Dictionary.Keys.Address(), Dictionary.Values.Bool());
  for (const verifier of config.verifiers ?? []) verifiers.set(verifier, true);

  const content = beginCell()
    .storeRef(offchainContent(config.collectionMetadataUrl))
    .storeRef(snakeString(config.commonContentUrl))
    .endCell();
  const royalty = beginCell()
    .storeUint(config.royalty.numerator, 16)
    .storeUint(config.royalty.denominator, 16)
    .storeAddress(config.royalty.royaltyAddress)
    .endCell();
  const registryConfig = beginCell()
    .storeRef(content)
    .storeRef(config.itemCode)
    .storeRef(royalty)
    .endCell();

  return beginCell()
    .storeAddress(config.authority)
    .storeUint(0, 64) // next_item_index
    .storeDict(verifiers)
    .storeDict(Dictionary.empty(Dictionary.Keys.BigUint(256), Dictionary.Values.BigUint(64)))
    .storeRef(registryConfig)
    .endCell();
}

export type MintPassportParams = {
  owner: Address;
  artist: Address;
  chipUidHash: bigint;
  metadataHash: bigint;
  evidenceHash?: bigint;
  /** Individual content: the metadata path relative to commonContentUrl. */
  contentPath: string;
  queryId?: bigint;
};

export class SpiritRegistry implements Contract {
  constructor(
    readonly address: Address,
    readonly init?: { code: Cell; data: Cell },
  ) {}

  static createFromAddress(address: Address) {
    return new SpiritRegistry(address);
  }

  static createFromConfig(config: SpiritRegistryConfig, code: Cell, workchain = 0) {
    const data = registryConfigToCell(config);
    const init = { code, data };
    return new SpiritRegistry(contractAddress(workchain, init), init);
  }

  async sendDeploy(provider: ContractProvider, via: Sender, value: bigint) {
    await provider.internal(via, {
      value,
      sendMode: SendMode.PAY_GAS_SEPARATELY,
      body: beginCell().endCell(),
    });
  }

  private async sendBody(provider: ContractProvider, via: Sender, value: bigint, body: Cell) {
    await provider.internal(via, { value, sendMode: SendMode.PAY_GAS_SEPARATELY, body });
  }

  static mintPassportBody(params: MintPassportParams): Cell {
    const extra = beginCell()
      .storeUint(params.metadataHash, 256)
      .storeUint(params.evidenceHash ?? 0n, 256)
      .storeRef(snakeString(params.contentPath))
      .endCell();
    return beginCell()
      .storeUint(Op.mintPassport, 32)
      .storeUint(params.queryId ?? 0n, 64)
      .storeAddress(params.owner)
      .storeAddress(params.artist)
      .storeUint(params.chipUidHash, 256)
      .storeRef(extra)
      .endCell();
  }

  async sendMintPassport(
    provider: ContractProvider,
    via: Sender,
    params: MintPassportParams,
    value: bigint = MIN_PASSPORT_OP_VALUE,
  ) {
    await this.sendBody(provider, via, value, SpiritRegistry.mintPassportBody(params));
  }

  async sendSetVerification(
    provider: ContractProvider,
    via: Sender,
    params: { itemIndex: bigint; status: VerificationStatusValue; evidenceHash?: bigint; queryId?: bigint },
    value: bigint = MIN_PASSPORT_OP_VALUE,
  ) {
    const body = beginCell()
      .storeUint(Op.setVerification, 32)
      .storeUint(params.queryId ?? 0n, 64)
      .storeUint(params.itemIndex, 64)
      .storeUint(params.status, 8)
      .storeUint(params.evidenceHash ?? 0n, 256)
      .endCell();
    await this.sendBody(provider, via, value, body);
  }

  async sendRebindChip(
    provider: ContractProvider,
    via: Sender,
    params: { itemIndex: bigint; oldChipUidHash: bigint; newChipUidHash: bigint; queryId?: bigint },
    value: bigint = MIN_PASSPORT_OP_VALUE,
  ) {
    const body = beginCell()
      .storeUint(Op.rebindChip, 32)
      .storeUint(params.queryId ?? 0n, 64)
      .storeUint(params.itemIndex, 64)
      .storeUint(params.oldChipUidHash, 256)
      .storeUint(params.newChipUidHash, 256)
      .endCell();
    await this.sendBody(provider, via, value, body);
  }

  async sendUpdateMetadata(
    provider: ContractProvider,
    via: Sender,
    params: { itemIndex: bigint; metadataHash: bigint; contentPath: string; queryId?: bigint },
    value: bigint = MIN_PASSPORT_OP_VALUE,
  ) {
    const body = beginCell()
      .storeUint(Op.updateMetadata, 32)
      .storeUint(params.queryId ?? 0n, 64)
      .storeUint(params.itemIndex, 64)
      .storeUint(params.metadataHash, 256)
      .storeRef(snakeString(params.contentPath))
      .endCell();
    await this.sendBody(provider, via, value, body);
  }

  private async sendAddressOp(
    provider: ContractProvider,
    via: Sender,
    op: number,
    address: Address,
    value: bigint,
    queryId = 0n,
  ) {
    const body = beginCell().storeUint(op, 32).storeUint(queryId, 64).storeAddress(address).endCell();
    await this.sendBody(provider, via, value, body);
  }

  async sendAddVerifier(provider: ContractProvider, via: Sender, verifier: Address, value = 50_000_000n) {
    await this.sendAddressOp(provider, via, Op.addVerifier, verifier, value);
  }

  async sendRemoveVerifier(provider: ContractProvider, via: Sender, verifier: Address, value = 50_000_000n) {
    await this.sendAddressOp(provider, via, Op.removeVerifier, verifier, value);
  }

  async sendChangeAuthority(provider: ContractProvider, via: Sender, authority: Address, value = 50_000_000n) {
    await this.sendAddressOp(provider, via, Op.changeAuthority, authority, value);
  }

  async sendGetRoyaltyParams(provider: ContractProvider, via: Sender, value = 50_000_000n, queryId = 0n) {
    const body = beginCell().storeUint(Op.getRoyaltyParams, 32).storeUint(queryId, 64).endCell();
    await this.sendBody(provider, via, value, body);
  }

  // ---------- get methods ----------

  async getCollectionData(provider: ContractProvider) {
    const { stack } = await provider.get("get_collection_data", []);
    return {
      nextItemIndex: stack.readBigNumber(),
      collectionContent: stack.readCell(),
      owner: stack.readAddress(),
    };
  }

  async getNftAddressByIndex(provider: ContractProvider, index: bigint): Promise<Address> {
    const args = new TupleBuilder();
    args.writeNumber(index);
    const { stack } = await provider.get("get_nft_address_by_index", args.build());
    return stack.readAddress();
  }

  async getNftContent(provider: ContractProvider, index: bigint, individualContent: Cell): Promise<Cell> {
    const args = new TupleBuilder();
    args.writeNumber(index);
    args.writeCell(individualContent);
    const { stack } = await provider.get("get_nft_content", args.build());
    return stack.readCell();
  }

  async getRoyaltyParams(provider: ContractProvider): Promise<RoyaltyParams> {
    const { stack } = await provider.get("royalty_params", []);
    return {
      numerator: stack.readNumber(),
      denominator: stack.readNumber(),
      royaltyAddress: stack.readAddress(),
    };
  }

  async getIsVerifier(provider: ContractProvider, address: Address): Promise<boolean> {
    const args = new TupleBuilder();
    args.writeAddress(address);
    const { stack } = await provider.get("is_verifier", args.build());
    return stack.readBoolean();
  }

  /** Item index bound to the chip, or -1n when the chip is free. */
  async getItemByChip(provider: ContractProvider, chipUidHash: bigint): Promise<bigint> {
    const args = new TupleBuilder();
    args.writeNumber(chipUidHash);
    const { stack } = await provider.get("get_item_by_chip", args.build());
    return stack.readBigNumber();
  }

  async getAuthority(provider: ContractProvider): Promise<Address> {
    const { stack } = await provider.get("get_authority", []);
    return stack.readAddress();
  }
}
