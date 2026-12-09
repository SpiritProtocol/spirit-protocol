/**
 * The on-chain Digital Artwork Passport (SpiritRegistry + ArtworkPassport on TON).
 * Addresses are raw strings (`0:<hex>`); hashes are 64-char lowercase hex.
 */
export interface MintPassportRequest {
  ownerAddress: string;
  artistAddress: string;
  chipUidHash: string;
  metadataHash: string;
  evidenceHash: string;
  /** Path relative to the registry's common content URL, e.g. `SP-000123.json`. */
  contentPath: string;
}

export interface OnChainPassport {
  itemIndex: number;
  address: string;
  ownerAddress: string;
  /** Hash of the transaction that deployed the passport, when the provider can tell. */
  deployTxHash: string | null;
}

/** Terms of one SpiritSale contract. Addresses are raw; price in nanoTON. */
export interface SaleTerms {
  nftAddress: string;
  sellerAddress: string;
  price: bigint;
  spiritAddress: string;
  spiritBps: number;
  artistAddress: string;
  artistBps: number;
  saleId: bigint;
}

export type SaleState = "AWAITING_NFT" | "ACTIVE" | "SOLD" | "CANCELLED";

export interface SaleSnapshot {
  state: SaleState;
  /** Raw address of the buyer once SOLD. */
  buyerAddress: string | null;
  /** Hash of the purchase transaction, when the provider can tell. */
  buyTxHash: string | null;
}

export interface PassportChainService {
  readonly network: "testnet" | "mock";
  /** Sends mint_passport from the Spirit service wallet. Resolves once the message is accepted by the network. */
  sendMint(request: MintPassportRequest): Promise<void>;
  /** The passport bound to this chip in the registry, or null while it does not exist yet. */
  findPassportByChip(chipUidHash: string): Promise<OnChainPassport | null>;
  /** Current owner of a minted passport (raw address). */
  getPassportOwner(passportAddress: string): Promise<string>;
  /** Friendly testnet address of the wallet that signs mints, when there is one. */
  serviceWalletAddress?(): Promise<string>;

  /** Raw address of the registry the sale contracts refer to. */
  registryAddress(): string;
  /** Raw address of the Spirit service wallet: deploys sales and is their authority. */
  authorityAddress(): Promise<string>;
  /** Deploys a SpiritSale from the service wallet. Resolves with its raw address once it is deployed. */
  deploySale(terms: SaleTerms): Promise<string>;
  /** Current state of a sale contract, or null while it is not deployed. */
  getSale(saleAddress: string): Promise<SaleSnapshot | null>;
  /** Cancels a sale as its authority (used while the passport has not arrived yet). */
  cancelSale(saleAddress: string): Promise<void>;
}
