export const UserRole = {
  COLLECTOR: "COLLECTOR",
  ADMIN: "ADMIN",
} as const;
export type UserRole = (typeof UserRole)[keyof typeof UserRole];

export const ArtworkStatus = {
  DRAFT: "DRAFT",
  PENDING_VERIFICATION: "PENDING_VERIFICATION",
  VERIFIED: "VERIFIED",
  REJECTED: "REJECTED",
  LISTED: "LISTED",
  SOLD: "SOLD",
  ARCHIVED: "ARCHIVED",
} as const;
export type ArtworkStatus = (typeof ArtworkStatus)[keyof typeof ArtworkStatus];

export const VerificationStatus = {
  PENDING: "PENDING",
  IN_REVIEW: "IN_REVIEW",
  APPROVED: "APPROVED",
  REJECTED: "REJECTED",
} as const;
export type VerificationStatus = (typeof VerificationStatus)[keyof typeof VerificationStatus];

export const ProvenanceEventType = {
  CREATED: "CREATED",
  STATUS_CHANGED: "STATUS_CHANGED",
  VERIFICATION_STARTED: "VERIFICATION_STARTED",
  VERIFIED: "VERIFIED",
  VERIFICATION_REJECTED: "VERIFICATION_REJECTED",
  LISTED: "LISTED",
  LISTING_CANCELLED: "LISTING_CANCELLED",
  OWNERSHIP_TRANSFERRED: "OWNERSHIP_TRANSFERRED",
  SOLD: "SOLD",
  DEMO_RESET: "DEMO_RESET",
  PASSPORT_MINTED: "PASSPORT_MINTED",
} as const;
export type ProvenanceEventType = (typeof ProvenanceEventType)[keyof typeof ProvenanceEventType];

export const ListingStatus = {
  /** A contract sale waiting for the passport to arrive on the sale contract. */
  PENDING: "PENDING",
  ACTIVE: "ACTIVE",
  SOLD: "SOLD",
  CANCELLED: "CANCELLED",
} as const;
export type ListingStatus = (typeof ListingStatus)[keyof typeof ListingStatus];

/** PRIMARY: no completed sale of the artwork yet (Spirit 12%, artist 8%); RESALE: 2% / 2%. */
export const SaleKind = {
  PRIMARY: "PRIMARY",
  RESALE: "RESALE",
} as const;
export type SaleKind = (typeof SaleKind)[keyof typeof SaleKind];

export const TransactionStatus = {
  PENDING: "PENDING",
  COMPLETED: "COMPLETED",
  FAILED: "FAILED",
  CANCELLED: "CANCELLED",
} as const;
export type TransactionStatus = (typeof TransactionStatus)[keyof typeof TransactionStatus];

export const DemoOperation = {
  SEED: "SEED",
  RESET: "RESET",
  CLEAR: "CLEAR",
} as const;
export type DemoOperation = (typeof DemoOperation)[keyof typeof DemoOperation];

/** On-chain Digital Artwork Passport status, independent of artwork, verification and ownership. */
export const ChainStatus = {
  NOT_MINTED: "NOT_MINTED",
  AWAITING_WALLET: "AWAITING_WALLET",
  MINTING: "MINTING",
  MINTED: "MINTED",
  FAILED: "FAILED",
} as const;
export type ChainStatus = (typeof ChainStatus)[keyof typeof ChainStatus];
