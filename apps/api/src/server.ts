import { buildApp } from "./app.js";
import { startChainWorker } from "./chain-worker.js";
import { env } from "./env.js";

const app = await buildApp();

try {
  await app.listen({ port: env.PORT, host: "0.0.0.0" });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}

// Runs until the process exits; tests drive PassportsService.tick() directly instead.
if (env.CHAIN_WORKER_ENABLED) startChainWorker(app);
