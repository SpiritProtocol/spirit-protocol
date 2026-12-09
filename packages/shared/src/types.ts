import type {
  ArtworkStatus,
  ChainStatus,
  DemoOperation,
  ListingStatus,
  SaleKind,
  ProvenanceEventType,
  TransactionStatus,
  UserRole,
  VerificationStatus,
} from "./enums.js";

export interface UserDto {
  id: string;
  telegramId: string | null;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  role: UserRole;
  /** Linked TON wallet, user-friendly testnet form (`0Q…`), or null. */
  walletAddress: string | null;
}

export interface WalletPassportDto {
  artworkId: string;
  spiritId: string;
  title: string;
  passportAddress: string;
  explorerUrl: string;
  /** False when the NFT was moved to another wallet outside the app. */
  heldByThisWallet: boolean;
}

export interface WalletDto {
  /** Raw form (`0:<hex>`), or null when no wallet is linked. */
  address: string | null;
  /** Non-bounceable testnet form shown to users (`0Q…`). */
  friendlyAddress: string | null;
  network: "testnet";
  passports: WalletPassportDto[];
}

export interface ArtworkImageDto {
  id: string;
  url: string;
  sortOrder: number;
}

export interface ArtworkSummaryDto {
  id: string;
  spiritId: string;
  chipId: string | null;
  title: string;
  artist: string;
  status: ArtworkStatus;
  value: number;
  currency: string;
  coverImageUrl: string | null;
  currentOwner: UserDto | null;
  passport: PassportDto;
}

/** On-chain passport block of an artwork card (release v1.2.0, testnet). */
export interface PassportDto {
  chainStatus: ChainStatus;
  network: "testnet";
  address: string | null;
  itemIndex: number | null;
  explorerUrl: string | null;
  /** What the passport is waiting for while AWAITING_WALLET. */
  waitingFor: "OWNER_WALLET" | "ARTIST_WALLET" | null;
  /** The NFT is held by a wallet that is not linked to any Spirit user. */
  ownerOutsideSpirit: boolean;
  error: string | null;
}

export interface ArtworkDetailDto extends ArtworkSummaryDto {
  year: number | null;
  medium: string | null;
  dimensions: string | null;
  description: string | null;
  artistWalletAddress: string | null;
  images: ArtworkImageDto[];
  activeListing: ListingDto | null;
  createdAt: string;
  updatedAt: string;
}

export interface VerificationRecordDto {
  id: string;
  artworkId: string;
  status: VerificationStatus;
  submittedBy: UserDto | null;
  reviewedBy: UserDto | null;
  notes: string | null;
  resultPayload: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProvenanceEventDto {
  id: string;
  artworkId: string;
  type: ProvenanceEventType;
  fromOwner: UserDto | null;
  toOwner: UserDto | null;
  actor: UserDto | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

/** A request for the user's wallet, in the TON Connect `sendTransaction` shape. */
export interface TonConnectRequestDto {
  /** Unix seconds. */
  validUntil: number;
  messages: {
    /** Friendly testnet address. */
    address: string;
    /** nanoTON as a decimal string. */
    amount: string;
    /** Base64 BOC of the message body. */
    payload?: string;
  }[];
}

/** Sale contract of a listing whose artwork has an on-chain passport. */
export interface ListingSaleDto {
  contractAddress: string;
  explorerUrl: string;
  kind: SaleKind;
  spiritBps: number;
  artistBps: number;
}

export interface ListingDto {
  id: string;
  artworkId: string;
  seller: UserDto;
  price: number;
  currency: string;
  status: ListingStatus;
  /** Null for a mock (off-chain) listing. */
  sale: ListingSaleDto | null;
  /** What the seller signs next: the passport transfer while PENDING, the cancel while ACTIVE. Only for the seller. */
  tonConnect: TonConnectRequestDto | null;
  createdAt: string;
}

export interface TransactionDto {
  id: string;
  listingId: string;
  artworkId: string;
  buyer: UserDto;
  seller: UserDto;
  amount: number;
  currency: string;
  status: TransactionStatus;
  paymentRef: string | null;
  blockchainRef: string | null;
  /** For a contract sale: the payment the buyer signs. Only for the buyer, while PENDING. */
  tonConnect: TonConnectRequestDto | null;
  createdAt: string;
  completedAt: string | null;
}

export interface CollectionDto {
  artworks: ArtworkSummaryDto[];
  transactions: TransactionDto[];
}

export interface DemoOperationLogDto {
  id: string;
  operation: DemoOperation;
  datasetName: string | null;
  performedBy: UserDto | null;
  createdAt: string;
}
