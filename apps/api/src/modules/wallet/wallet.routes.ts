import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { env } from "../../env.js";
import { TONCONNECT_ICON_PNG } from "./icon.js";

const linkWalletSchema = z.object({
  address: z.string().min(1),
  network: z.string(),
  stateInit: z.string().min(1),
  proof: z.object({
    timestamp: z.number().int().positive(),
    domain: z.object({ lengthBytes: z.number().int().nonnegative(), value: z.string() }),
    payload: z.string().min(1),
    signature: z.string().min(1),
  }),
});

export async function walletRoutes(fastify: FastifyInstance) {
  const { wallet } = fastify.domain;

  // TON Connect manifest. Served by the API so it can carry the web app URL from the environment.
  fastify.get("/tonconnect-manifest.json", async () => ({
    url: env.WEB_APP_URL,
    name: "Spirit Protocol",
    iconUrl: `${env.PUBLIC_API_URL.replace(/\/$/, "")}/tonconnect-icon.png`,
  }));

  fastify.get("/tonconnect-icon.png", async (_request, reply) =>
    reply.header("content-type", "image/png").header("cache-control", "public, max-age=86400").send(TONCONNECT_ICON_PNG),
  );

  fastify.get("/wallet", { preHandler: [fastify.authenticate] }, async (request) =>
    wallet.get(request.currentUser!.sub),
  );

  fastify.post("/wallet/proof-payload", { preHandler: [fastify.authenticate] }, async (request) =>
    wallet.issuePayload(request.currentUser!.sub),
  );

  fastify.post("/wallet/link", { preHandler: [fastify.authenticate] }, async (request) => {
    const body = linkWalletSchema.parse(request.body);
    return wallet.link(request.currentUser!.sub, body);
  });

  fastify.delete("/wallet/link", { preHandler: [fastify.authenticate] }, async (request) =>
    wallet.unlink(request.currentUser!.sub),
  );
}
