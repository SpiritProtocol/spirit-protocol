import { Address, internal, SendMode, toNano } from "@ton/core";
import { mnemonicToPrivateKey } from "@ton/crypto";
import { TonClient, WalletContractV4, WalletContractV5R1 } from "@ton/ton";
import {
  ArtworkPassport,
  MIN_CANCEL_VALUE,
  MIN_PASSPORT_OP_VALUE,
  SALE_DEPLOY_VALUE,
  SaleState as SaleStateCode,
  SpiritRegistry,
  SpiritSale,
} from "@spirit/contracts/wrappers";
import type {
  MintPassportRequest,
  OnChainPassport,
  PassportChainService,
  SaleSnapshot,
  SaleState,
  SaleTerms,
} from "./types.js";
import { saleContractFor } from "./sale-address.js";

export interface TonPassportChainConfig {
  endpoint: string;
  apiKey?: string;
  registryAddress: string;
  mnemonic: string;
  walletVersion: "v4" | "v5";
}

const TESTNET_GLOBAL_ID = -3;
// Covers the passport storage reserve and gas; the passport returns the excess to the service wallet.
const MINT_VALUE = MIN_PASSPORT_OP_VALUE + toNano("0.02");

/** SpiritRegistry on TON testnet through toncenter, signed by the Spirit service wallet. */
export class TonPassportChainService implements PassportChainService {
  readonly network = "testnet" as const;
  private readonly client: TonClient;
  private readonly registry: SpiritRegistry;
  private wallet?: { contract: WalletContractV4 | WalletContractV5R1; secretKey: Buffer };
  private sendQueue: Promise<void> = Promise.resolve();

  constructor(private readonly config: TonPassportChainConfig) {
    this.client = new TonClient({ endpoint: config.endpoint, apiKey: config.apiKey });
    this.registry = SpiritRegistry.createFromAddress(Address.parse(config.registryAddress));
  }

  private async serviceWallet() {
    if (!this.wallet) {
      const keys = await mnemonicToPrivateKey(this.config.mnemonic.trim().split(/\s+/));
      const contract =
        this.config.walletVersion === "v4"
          ? WalletContractV4.create({ workchain: 0, publicKey: keys.publicKey })
          : WalletContractV5R1.create({ publicKey: keys.publicKey, walletId: { networkGlobalId: TESTNET_GLOBAL_ID } });
      this.wallet = { contract, secretKey: keys.secretKey };
    }
    return this.wallet;
  }

  async serviceWalletAddress(): Promise<string> {
    const { contract } = await this.serviceWallet();
    return contract.address.toString({ testOnly: true, bounceable: false });
  }

  async sendMint(request: MintPassportRequest): Promise<void> {
    const body = SpiritRegistry.mintPassportBody({
      owner: Address.parse(request.ownerAddress),
      artist: Address.parse(request.artistAddress),
      chipUidHash: BigInt(`0x${request.chipUidHash}`),
      metadataHash: BigInt(`0x${request.metadataHash}`),
      evidenceHash: BigInt(`0x${request.evidenceHash}`),
      contentPath: request.contentPath,
      queryId: BigInt(Date.now()),
    });
    await this.send(internal({ to: this.registry.address, value: MINT_VALUE, bounce: true, body }));
  }

  /**
   * Sends one message from the service wallet. Sends are queued: mints and sale
   * deployments share the wallet, and each one waits until its seqno is used so
   * the next send does not reuse it.
   */
  private send(message: ReturnType<typeof internal>): Promise<void> {
    const run = this.sendQueue.then(async () => {
      const { contract, secretKey } = await this.serviceWallet();
      const wallet = this.client.open(contract);
      const seqno = await wallet.getSeqno();
      await wallet.sendTransfer({
        seqno,
        secretKey,
        sendMode: SendMode.PAY_GAS_SEPARATELY | SendMode.IGNORE_ERRORS,
        messages: [message],
      });
      for (let attempt = 0; attempt < 20; attempt++) {
        await sleep(1500);
        if ((await wallet.getSeqno()) > seqno) return;
      }
      throw new Error("The service wallet did not confirm the message in 30 s");
    });
    this.sendQueue = run.catch(() => undefined);
    return run;
  }

  async findPassportByChip(chipUidHash: string): Promise<OnChainPassport | null> {
    const registry = this.client.open(this.registry);
    const itemIndex = await registry.getItemByChip(BigInt(`0x${chipUidHash}`));
    if (itemIndex < 0n) return null;
    const address = await registry.getNftAddressByIndex(itemIndex);
    if (!(await this.client.isContractDeployed(address))) return null;
    const passport = this.client.open(ArtworkPassport.createFromAddress(address));
    const data = await passport.getNftData();
    if (!data.initialized || !data.owner) return null;
    let deployTxHash: string | null = null;
    try {
      const txs = await this.client.getTransactions(address, { limit: 20, archival: true });
      const first = txs[txs.length - 1];
      if (first) deployTxHash = first.hash().toString("hex");
    } catch {
      // The tx hash is informational; the passport itself is confirmed by the get-methods above.
    }
    return {
      itemIndex: Number(itemIndex),
      address: address.toRawString(),
      ownerAddress: data.owner.toRawString(),
      deployTxHash,
    };
  }

  async getPassportOwner(passportAddress: string): Promise<string> {
    const passport = this.client.open(ArtworkPassport.createFromAddress(Address.parse(passportAddress)));
    const data = await passport.getNftData();
    if (!data.owner) throw new Error(`Passport ${passportAddress} is not initialized`);
    return data.owner.toRawString();
  }

  registryAddress(): string {
    return this.registry.address.toRawString();
  }

  async authorityAddress(): Promise<string> {
    const { contract } = await this.serviceWallet();
    return contract.address.toRawString();
  }

  async deploySale(terms: SaleTerms): Promise<string> {
    const sale = saleContractFor(terms, this.registryAddress(), await this.authorityAddress());
    await this.send(
      internal({
        to: sale.address,
        value: SALE_DEPLOY_VALUE,
        bounce: false,
        init: sale.init,
        body: SpiritSale.deployBody(BigInt(Date.now())),
      }),
    );
    // The seller may transfer the passport only once the contract exists.
    for (let attempt = 0; attempt < 20; attempt++) {
      if (await this.client.isContractDeployed(sale.address)) return sale.address.toRawString();
      await sleep(1500);
    }
    throw new Error("The sale contract was not deployed in 30 s");
  }

  async getSale(saleAddress: string): Promise<SaleSnapshot | null> {
    const address = Address.parse(saleAddress);
    if (!(await this.client.isContractDeployed(address))) return null;
    const data = await this.client.open(SpiritSale.createFromAddress(address)).getSaleData();
    let buyTxHash: string | null = null;
    if (data.state === SaleStateCode.SOLD && data.buyer) {
      try {
        const txs = await this.client.getTransactions(address, { limit: 20, archival: true });
        const buy = txs.find(
          (tx) =>
            tx.inMessage?.info.type === "internal" &&
            tx.inMessage.info.src.equals(data.buyer!) &&
            tx.outMessagesCount >= 2,
        );
        if (buy) buyTxHash = buy.hash().toString("hex");
      } catch {
        // Informational only; the state itself comes from the get-method.
      }
    }
    return {
      state: SALE_STATES[data.state],
      buyerAddress: data.buyer ? data.buyer.toRawString() : null,
      buyTxHash,
    };
  }

  async cancelSale(saleAddress: string): Promise<void> {
    await this.send(
      internal({
        to: Address.parse(saleAddress),
        value: MIN_CANCEL_VALUE,
        bounce: true,
        body: SpiritSale.cancelBody(BigInt(Date.now())),
      }),
    );
  }
}

const SALE_STATES: Record<number, SaleState> = {
  [SaleStateCode.AWAITING_NFT]: "AWAITING_NFT",
  [SaleStateCode.ACTIVE]: "ACTIVE",
  [SaleStateCode.SOLD]: "SOLD",
  [SaleStateCode.CANCELLED]: "CANCELLED",
};

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
