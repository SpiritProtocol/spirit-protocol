import type { FastifyInstance } from "fastify";
import { env } from "./env.js";

/**
 * Background chain work inside the API process (one instance on Railway): sends
 * queued passport mints one by one, confirms them, and periodically re-reads the
 * owners of minted passports. Open sale contracts are read on every mint tick. All state is in the database, so a restart only
 * delays the work. Overlapping runs are skipped.
 */
export function startChainWorker(app: FastifyInstance): () => void {
  const { passports, sales } = app.domain;
  let mintBusy = false;
  let syncBusy = false;

  const mintTimer = setInterval(async () => {
    if (mintBusy) return;
    mintBusy = true;
    try {
      await passports.tick();
    } catch (error) {
      app.log.error({ err: error }, "chain worker: mint step failed");
    }
    try {
      await sales.syncAll();
    } catch (error) {
      app.log.error({ err: error }, "chain worker: sale sync failed");
    } finally {
      mintBusy = false;
    }
  }, env.CHAIN_WORKER_INTERVAL_MS);

  const syncTimer = setInterval(async () => {
    if (syncBusy) return;
    syncBusy = true;
    try {
      await passports.syncAllOwners();
    } catch (error) {
      app.log.error({ err: error }, "chain worker: owner sync failed");
    } finally {
      syncBusy = false;
    }
  }, env.OWNER_SYNC_INTERVAL_MS);

  app.log.info(
    { mode: app.services.passportChain.network, intervalMs: env.CHAIN_WORKER_INTERVAL_MS },
    "chain worker started",
  );
  // Lets the operator check that TON_SERVICE_WALLET_MNEMONIC is the expected wallet.
  app.services.passportChain
    .serviceWalletAddress?.()
    .then((address) => app.log.info({ serviceWallet: address }, "chain worker: service wallet"))
    .catch((error) => app.log.error({ err: error }, "chain worker: cannot derive the service wallet"));
  return () => {
    clearInterval(mintTimer);
    clearInterval(syncTimer);
  };
}
