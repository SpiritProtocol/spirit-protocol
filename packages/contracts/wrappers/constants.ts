import { toNano } from "@ton/core";

/** Must match contracts/common.tolk. */
export const Errors = {
  notAuthority: 401,
  notOwner: 401,
  invalidItemIndex: 402,
  notVerifier: 403,
  notFromRegistry: 405,
  chipAlreadyBound: 409,
  chipNotBoundToItem: 410,
  invalidStatus: 411,
  alreadyInitialized: 412,
  notInitialized: 413,
  notEnoughValue: 414,
  invalidWorkchain: 333,
  unknownOp: 0xffff,
} as const;

export const VerificationStatus = {
  PENDING: 0,
  APPROVED: 1,
  REJECTED: 2,
  REVOKED: 3,
} as const;
export type VerificationStatusValue = (typeof VerificationStatus)[keyof typeof VerificationStatus];

export const Op = {
  mintPassport: 0x53500001,
  setVerification: 0x53500002,
  rebindChip: 0x53500003,
  updateMetadata: 0x53500004,
  addVerifier: 0x53500005,
  removeVerifier: 0x53500006,
  changeAuthority: 0x53500007,
  initPassport: 0x53500101,
  applyVerification: 0x53500102,
  applyMetadata: 0x53500103,
  applyChip: 0x53500104,
  transfer: 0x5fcc3d14,
  ownershipAssigned: 0x05138d91,
  excesses: 0xd53276db,
  getStaticData: 0x2fcb26a2,
  reportStaticData: 0x8b771735,
  getRoyaltyParams: 0x693d3950,
  reportRoyaltyParams: 0xa8cb00ad,
} as const;

export const EventOp = {
  minted: 0x53504501,
  verificationChanged: 0x53504502,
  metadataUpdated: 0x53504503,
  chipRebound: 0x53504504,
  transferred: 0x53504505,
} as const;

export const MIN_STORAGE_BALANCE = toNano("0.05");
/** Minimum value for mint, set_verification, rebind_chip and update_metadata. */
export const MIN_PASSPORT_OP_VALUE = toNano("0.1");
export const MIN_TRANSFER_VALUE = toNano("0.03");
