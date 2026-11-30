import { Address, beginCell, Cell, Contract, ContractProvider, Sender, SendMode } from "@ton/core";
import { Op } from "./constants.js";

export type PassportData = {
  metadataHash: bigint;
  chipUidHash: bigint;
  artistAddress: Address;
  verificationStatus: number;
  verifierAddress: Address;
  verifiedAt: number;
  evidenceHash: bigint;
  eventCount: number;
  lastEventHash: bigint;
};

export type TransferParams = {
  newOwner: Address;
  responseDestination?: Address | null;
  forwardAmount?: bigint;
  forwardPayload?: Cell;
  queryId?: bigint;
};

export class ArtworkPassport implements Contract {
  constructor(readonly address: Address) {}

  static createFromAddress(address: Address) {
    return new ArtworkPassport(address);
  }

  static transferBody(params: TransferParams): Cell {
    const body = beginCell()
      .storeUint(Op.transfer, 32)
      .storeUint(params.queryId ?? 0n, 64)
      .storeAddress(params.newOwner)
      .storeAddress(params.responseDestination ?? null)
      .storeMaybeRef(null) // custom_payload
      .storeCoins(params.forwardAmount ?? 0n);
    if (params.forwardPayload) {
      body.storeBit(1).storeRef(params.forwardPayload);
    } else {
      body.storeBit(0);
    }
    return body.endCell();
  }

  async sendTransfer(provider: ContractProvider, via: Sender, params: TransferParams, value: bigint) {
    await provider.internal(via, {
      value,
      sendMode: SendMode.PAY_GAS_SEPARATELY,
      body: ArtworkPassport.transferBody(params),
    });
  }

  async sendRaw(provider: ContractProvider, via: Sender, body: Cell, value: bigint) {
    await provider.internal(via, { value, sendMode: SendMode.PAY_GAS_SEPARATELY, body });
  }

  async sendGetStaticData(provider: ContractProvider, via: Sender, value: bigint, queryId = 0n) {
    const body = beginCell().storeUint(Op.getStaticData, 32).storeUint(queryId, 64).endCell();
    await this.sendRaw(provider, via, body, value);
  }

  async getNftData(provider: ContractProvider) {
    const { stack } = await provider.get("get_nft_data", []);
    return {
      initialized: stack.readBoolean(),
      index: stack.readBigNumber(),
      collection: stack.readAddress(),
      owner: stack.readAddressOpt(),
      content: stack.readCellOpt(),
    };
  }

  async getPassportData(provider: ContractProvider): Promise<PassportData> {
    const { stack } = await provider.get("get_passport_data", []);
    return {
      metadataHash: stack.readBigNumber(),
      chipUidHash: stack.readBigNumber(),
      artistAddress: stack.readAddress(),
      verificationStatus: stack.readNumber(),
      verifierAddress: stack.readAddress(),
      verifiedAt: stack.readNumber(),
      evidenceHash: stack.readBigNumber(),
      eventCount: stack.readNumber(),
      lastEventHash: stack.readBigNumber(),
    };
  }
}
