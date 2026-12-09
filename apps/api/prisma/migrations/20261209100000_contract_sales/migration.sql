-- CreateEnum
CREATE TYPE "SaleKind" AS ENUM ('PRIMARY', 'RESALE');

-- AlterEnum
ALTER TYPE "ListingStatus" ADD VALUE 'PENDING';

-- AlterTable
ALTER TABLE "listings" ADD COLUMN     "artistBps" INTEGER,
ADD COLUMN     "artistWalletAddress" TEXT,
ADD COLUMN     "saleContractAddress" TEXT,
ADD COLUMN     "saleKind" "SaleKind",
ADD COLUMN     "saleSyncedAt" TIMESTAMP(3),
ADD COLUMN     "sellerWalletAddress" TEXT,
ADD COLUMN     "spiritBps" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "listings_saleContractAddress_key" ON "listings"("saleContractAddress");

