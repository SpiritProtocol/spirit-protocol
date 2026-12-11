import fp from "fastify-plugin";
import { env } from "../env.js";
import type { FastifyInstance } from "fastify";
import { ArtworksService } from "../modules/artworks/artworks.service.js";
import { DemoService } from "../modules/demo/demo.service.js";
import { ListingsService } from "../modules/listings/listings.service.js";
import { ProvenanceService } from "../modules/provenance/provenance.service.js";
import { PurchasesService } from "../modules/purchases/purchases.service.js";
import { PassportsService } from "../modules/passports/passports.service.js";
import { SalesService } from "../modules/sales/sales.service.js";
import { WalletService } from "../modules/wallet/wallet.service.js";
import { VerificationsService } from "../modules/verifications/verifications.service.js";

export interface Domain {
  provenance: ProvenanceService;
  artworks: ArtworksService;
  verifications: VerificationsService;
  listings: ListingsService;
  purchases: PurchasesService;
  demo: DemoService;
  passports: PassportsService;
  wallet: WalletService;
  sales: SalesService;
}

declare module "fastify" {
  interface FastifyInstance {
    domain: Domain;
  }
}

/** Wires the module-level business services on top of the (already-registered) prisma + swappable services plugins. */
export default fp(
  async function domainPlugin(fastify: FastifyInstance) {
    const { prisma, services } = fastify;

    const provenance = new ProvenanceService(prisma);
    const passports = new PassportsService(prisma, provenance, services.passportChain, {
      publicApiUrl: env.PUBLIC_API_URL,
      mintTimeoutMs: env.MINT_TIMEOUT_MS,
    });
    const artworks = new ArtworksService(prisma, provenance, services.blockchain, passports);
    const verifications = new VerificationsService(prisma, provenance, services.hardwareVerification, passports);
    const sales = new SalesService(prisma, provenance, services.passportChain, {
      spiritFeeWallet: env.SPIRIT_FEE_WALLET_ADDRESS,
    });
    const listings = new ListingsService(prisma, provenance, sales);
    const purchases = new PurchasesService(prisma, provenance, services.payment, services.blockchain, sales);
    const wallet = new WalletService(prisma, passports, {
      allowedDomains: [
        new URL(env.WEB_APP_URL).host,
        ...env.TON_PROOF_EXTRA_DOMAINS.split(",").map((domain) => domain.trim()).filter(Boolean),
      ],
      payloadTtlMs: 15 * 60_000,
      proofMaxAgeSeconds: 15 * 60,
    });
    const demo = new DemoService(prisma, artworks, verifications, listings, purchases);

    fastify.decorate("domain", {
      provenance,
      artworks,
      verifications,
      listings,
      purchases,
      demo,
      passports,
      wallet,
      sales,
    } satisfies Domain);
  },
  { dependencies: ["prisma-plugin", "services-plugin"] },
);
