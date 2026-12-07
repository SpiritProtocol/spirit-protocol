-- CreateEnum
CREATE TYPE "ChainStatus" AS ENUM ('NOT_MINTED', 'AWAITING_WALLET', 'MINTING', 'MINTED', 'FAILED');

-- AlterEnum
ALTER TYPE "ProvenanceEventType" ADD VALUE 'PASSPORT_MINTED';

-- AlterTable
ALTER TABLE "artworks" ADD COLUMN     "artistWalletAddress" TEXT,
ADD COLUMN     "chainOwnerAddress" TEXT,
ADD COLUMN     "chainStatus" "ChainStatus" NOT NULL DEFAULT 'NOT_MINTED',
ADD COLUMN     "chainSyncedAt" TIMESTAMP(3),
ADD COLUMN     "metadataHash" TEXT,
ADD COLUMN     "metadataJson" TEXT,
ADD COLUMN     "mintError" TEXT,
ADD COLUMN     "mintSentAt" TIMESTAMP(3),
ADD COLUMN     "mintTxHash" TEXT,
ADD COLUMN     "passportAddress" TEXT,
ADD COLUMN     "passportItemIndex" INTEGER;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "walletAddress" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "artworks_passportAddress_key" ON "artworks"("passportAddress");

-- CreateIndex
CREATE INDEX "artworks_chainStatus_idx" ON "artworks"("chainStatus");

-- CreateIndex
CREATE UNIQUE INDEX "users_walletAddress_key" ON "users"("walletAddress");

