import { z } from "zod";

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export const telegramAuthSchema = z.object({
  initData: z.string().min(1),
});
export type TelegramAuthInput = z.infer<typeof telegramAuthSchema>;

export const adminLoginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});
export type AdminLoginInput = z.infer<typeof adminLoginSchema>;

// ---------------------------------------------------------------------------
// Artwork
// ---------------------------------------------------------------------------

/**
 * A TON address in raw (`0:<64 hex>`) or user-friendly (48 base64url chars) form.
 * The API normalizes it to raw form with @ton/core.
 */
export const tonAddressSchema = z
  .string()
  .trim()
  .regex(/^(-?\d+:[0-9a-fA-F]{64}|[A-Za-z0-9_-]{48})$/, "Invalid TON address");

export const createArtworkSchema = z.object({
  title: z.string().min(1).max(200),
  artist: z.string().min(1).max(200),
  year: z.number().int().min(0).max(3000).optional(),
  medium: z.string().max(200).optional(),
  dimensions: z.string().max(100).optional(),
  description: z.string().max(4000).optional(),
  value: z.number().positive(),
  images: z.array(z.string().url()).max(10).default([]),
  ownerId: z.string().uuid().optional(),
  /** Artist TON wallet (any TON address format); required to mint the on-chain passport. */
  artistWalletAddress: tonAddressSchema.optional(),
});
export type CreateArtworkInput = z.infer<typeof createArtworkSchema>;

export const updateArtworkSchema = createArtworkSchema.partial();
export type UpdateArtworkInput = z.infer<typeof updateArtworkSchema>;

export const assignOwnerSchema = z.object({
  ownerId: z.string().uuid(),
});
export type AssignOwnerInput = z.infer<typeof assignOwnerSchema>;

export const changeArtworkStatusSchema = z.object({
  status: z.enum(["DRAFT", "PENDING_VERIFICATION", "VERIFIED", "REJECTED", "LISTED", "SOLD", "ARCHIVED"]),
});
export type ChangeArtworkStatusInput = z.infer<typeof changeArtworkStatusSchema>;

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

export const startVerificationSchema = z.object({
  artworkId: z.string().uuid(),
});
export type StartVerificationInput = z.infer<typeof startVerificationSchema>;

export const reviewVerificationSchema = z.object({
  notes: z.string().max(2000).optional(),
});
export type ReviewVerificationInput = z.infer<typeof reviewVerificationSchema>;

// ---------------------------------------------------------------------------
// Listings & purchases
// ---------------------------------------------------------------------------

export const createListingSchema = z.object({
  artworkId: z.string().uuid(),
  price: z.number().positive(),
  /** USD for a mock listing; an artwork with an on-chain passport is always sold in TON. */
  currency: z.string().length(3).default("USD"),
});
export type CreateListingInput = z.infer<typeof createListingSchema>;

export const updateListingSchema = z.object({
  price: z.number().positive().optional(),
  status: z.enum(["ACTIVE", "CANCELLED"]).optional(),
});
export type UpdateListingInput = z.infer<typeof updateListingSchema>;

export const initiatePurchaseSchema = z.object({
  listingId: z.string().uuid(),
});
export type InitiatePurchaseInput = z.infer<typeof initiatePurchaseSchema>;

export const confirmPurchaseSchema = z.object({
  transactionId: z.string().uuid(),
});
export type ConfirmPurchaseInput = z.infer<typeof confirmPurchaseSchema>;

// ---------------------------------------------------------------------------
// Demo data
// ---------------------------------------------------------------------------

export const seedDemoSchema = z.object({
  dataset: z.string().default("investor-demo"),
});
export type SeedDemoInput = z.infer<typeof seedDemoSchema>;
