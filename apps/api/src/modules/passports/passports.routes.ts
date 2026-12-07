import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { env } from "../../env.js";
import { buildCollectionMetadata } from "./metadata.js";

export async function passportsRoutes(fastify: FastifyInstance) {
  const { passports, artworks } = fastify.domain;

  // TEP-64 metadata. Public: wallets, explorers and marketplaces read it.
  fastify.get("/metadata/:file", async (request, reply) => {
    const { file } = z.object({ file: z.string().regex(/^[A-Za-z0-9_-]+\.json$/) }).parse(request.params);
    const body =
      file === "collection.json"
        ? buildCollectionMetadata(env.PUBLIC_API_URL)
        : await passports.metadataFor(file.slice(0, -".json".length));
    return reply
      .header("content-type", "application/json; charset=utf-8")
      .header("cache-control", "public, max-age=300")
      .send(body);
  });

  fastify.post(
    "/artworks/:id/chain-sync",
    { preHandler: [fastify.authenticate, fastify.requireRole("ADMIN")] },
    async (request, reply) => {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
      await passports.chainSync(id, request.currentUser!.sub);
      return reply.send(await artworks.getById(id));
    },
  );

  fastify.post(
    "/artworks/:id/mint/retry",
    { preHandler: [fastify.authenticate, fastify.requireRole("ADMIN")] },
    async (request, reply) => {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
      await passports.retry(id);
      return reply.send(await artworks.getById(id));
    },
  );
}
