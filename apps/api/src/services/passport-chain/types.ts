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
}
