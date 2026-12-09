import { Address, internal, SendMode, toNano } from "@ton/core";
import { mnemonicToPrivateKey } from "@ton/crypto";
import { TonClient, WalletContractV4, WalletContractV5R1 } from "@ton/ton";
import { ArtworkPassport, MIN_PASSPORT_OP_VALUE, SpiritRegistry } from "@spirit/contracts/wrappers";
import type { MintPassportRequest, OnChainPassport, PassportChainService } from "./types.js";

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
    const { contract, secretKey } = await this.serviceWallet();
    const wallet = this.client.open(contract);
    const seqno = await wallet.getSeqno();
    const body = SpiritRegistry.mintPassportBody({
      owner: Address.parse(request.ownerAddress),
      artist: Address.parse(request.artistAddress),
      chipUidHash: BigInt(`0x${request.chipUidHash}`),
      metadataHash: BigInt(`0x${request.metadataHash}`),
      evidenceHash: BigInt(`0x${request.evidenceHash}`),
      contentPath: request.contentPath,
      queryId: BigInt(Date.now()),
    });
    await wallet.sendTransfer({
      seqno,
      secretKey,
      sendMode: SendMode.PAY_GAS_SEPARATELY | SendMode.IGNORE_ERRORS,
      messages: [internal({ to: this.registry.address, value: MINT_VALUE, bounce: true, body })],
    });
    // One wallet signs every mint: wait until this seqno is used so the next send does not reuse it.
    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      if ((await wallet.getSeqno()) > seqno) return;
    }
    throw new Error("The service wallet did not confirm the mint message in 30 s");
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
}
