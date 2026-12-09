import { createHash } from "node:crypto";
import { saleContractFor } from "./sale-address.js";
import type {
  MintPassportRequest,
  OnChainPassport,
  PassportChainService,
  SaleSnapshot,
  SaleTerms,
} from "./types.js";

interface MockSale extends SaleSnapshot {
  terms: SaleTerms;
}

/**
 * In-memory registry. A sent mint is "confirmed" on the next lookup, like a block
 * that lands between two polls. Test hooks simulate transfers and failures.
 */
export class MockPassportChainService implements PassportChainService {
  readonly network = "mock" as const;
  private readonly passports = new Map<string, OnChainPassport>(); // by chip hash
  private nextIndex = 0;
  readonly sent: MintPassportRequest[] = [];
  /** Test hook: the next sendMint throws this error. */
  failNextSend: Error | null = null;
  /** Test hook: sent mints never land (simulates a lost or bounced message). */
  dropMints = false;

  async sendMint(request: MintPassportRequest): Promise<void> {
    if (this.failNextSend) {
      const error = this.failNextSend;
      this.failNextSend = null;
      throw error;
    }
    this.sent.push(request);
    if (this.dropMints || this.passports.has(request.chipUidHash)) return; // the contract rejects a bound chip
    const itemIndex = this.nextIndex++;
    this.passports.set(request.chipUidHash, {
      itemIndex,
      address: mockAddress(`passport:${itemIndex}`),
      ownerAddress: request.ownerAddress,
      deployTxHash: createHash("sha256").update(`deploy:${itemIndex}`).digest("hex"),
    });
  }

  async findPassportByChip(chipUidHash: string): Promise<OnChainPassport | null> {
    return this.passports.get(chipUidHash) ?? null;
  }

  async getPassportOwner(passportAddress: string): Promise<string> {
    for (const passport of this.passports.values()) {
      if (passport.address === passportAddress) return passport.ownerAddress;
    }
    throw new Error(`No passport at ${passportAddress}`);
  }

  readonly sales = new Map<string, MockSale>(); // by sale address
  /** Test hook: the next deploySale throws this error. */
  failNextDeploy: Error | null = null;

  registryAddress(): string {
    return mockAddress("registry");
  }

  async authorityAddress(): Promise<string> {
    return mockAddress("spirit-service-wallet");
  }

  async deploySale(terms: SaleTerms): Promise<string> {
    if (this.failNextDeploy) {
      const error = this.failNextDeploy;
      this.failNextDeploy = null;
      throw error;
    }
    const address = saleContractFor(terms, this.registryAddress(), await this.authorityAddress()).address.toRawString();
    if (!this.sales.has(address)) {
      this.sales.set(address, { terms, state: "AWAITING_NFT", buyerAddress: null, buyTxHash: null });
    }
    return address;
  }

  async getSale(saleAddress: string): Promise<SaleSnapshot | null> {
    const sale = this.sales.get(saleAddress);
    return sale ? { state: sale.state, buyerAddress: sale.buyerAddress, buyTxHash: sale.buyTxHash } : null;
  }

  async cancelSale(saleAddress: string): Promise<void> {
    const sale = this.requireSale(saleAddress);
    if (sale.state === "AWAITING_NFT") sale.state = "CANCELLED";
    else if (sale.state === "ACTIVE") this.sellerCancels(saleAddress);
  }

  /** Test hook: the seller transfers the passport to the sale contract. */
  deliverNft(saleAddress: string) {
    const sale = this.requireSale(saleAddress);
    this.transfer(sale.terms.nftAddress, saleAddress);
    if (sale.state === "AWAITING_NFT") sale.state = "ACTIVE";
  }

  /** Test hook: a buyer pays the sale contract. */
  buy(saleAddress: string, buyerAddress: string) {
    const sale = this.requireSale(saleAddress);
    if (sale.state !== "ACTIVE") return;
    sale.state = "SOLD";
    sale.buyerAddress = buyerAddress;
    sale.buyTxHash = createHash("sha256").update(`buy:${saleAddress}`).digest("hex");
    this.transfer(sale.terms.nftAddress, buyerAddress);
  }

  /** Test hook: the seller signs cancel; the passport goes back. */
  sellerCancels(saleAddress: string) {
    const sale = this.requireSale(saleAddress);
    if (sale.state !== "ACTIVE") return;
    sale.state = "CANCELLED";
    this.transfer(sale.terms.nftAddress, sale.terms.sellerAddress);
  }

  private requireSale(saleAddress: string): MockSale {
    const sale = this.sales.get(saleAddress);
    if (!sale) throw new Error(`No sale at ${saleAddress}`);
    return sale;
  }

  /** Test hook: a direct NFT transfer made outside the app. */
  transfer(passportAddress: string, newOwnerAddress: string) {
    for (const passport of this.passports.values()) {
      if (passport.address === passportAddress) passport.ownerAddress = newOwnerAddress;
    }
  }
}

/** Deterministic raw address for tests and demos. */
export function mockAddress(seed: string): string {
  return `0:${createHash("sha256").update(seed).digest("hex")}`;
}
