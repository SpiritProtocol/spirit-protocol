-- CreateTable
CREATE TABLE "wallet_proof_payloads" (
    "id" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_proof_payloads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "wallet_proof_payloads_payload_key" ON "wallet_proof_payloads"("payload");

-- AddForeignKey
ALTER TABLE "wallet_proof_payloads" ADD CONSTRAINT "wallet_proof_payloads_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

