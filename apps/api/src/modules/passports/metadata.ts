import { createHash } from "node:crypto";
import type { Artwork, ArtworkImage } from "@prisma/client";

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Individual content of a passport: its metadata path relative to `${PUBLIC_API_URL}/metadata/`. */
export function metadataPath(spiritId: string): string {
  return `${spiritId}.json`;
}

function absoluteUrl(url: string, publicApiUrl: string): string {
  if (/^https?:\/\//.test(url)) return url;
  return `${publicApiUrl.replace(/\/$/, "")}/${url.replace(/^\//, "")}`;
}

/**
 * TEP-64 item metadata. Only facts about the artwork: no owner names or other
 * personal data, because the JSON and its hash are public and permanent.
 * Returns the exact string that is served and hashed.
 */
export function buildPassportMetadata(
  artwork: Pick<Artwork, "spiritId" | "title" | "artist" | "year" | "medium" | "dimensions" | "description"> & {
    images: Pick<ArtworkImage, "url" | "sortOrder">[];
  },
  publicApiUrl: string,
): string {
  const cover = [...artwork.images].sort((a, b) => a.sortOrder - b.sortOrder)[0];
  const attributes = [
    { trait_type: "Spirit ID", value: artwork.spiritId },
    { trait_type: "Artist", value: artwork.artist },
    ...(artwork.year != null ? [{ trait_type: "Year", value: String(artwork.year) }] : []),
    ...(artwork.medium ? [{ trait_type: "Medium", value: artwork.medium }] : []),
    ...(artwork.dimensions ? [{ trait_type: "Dimensions", value: artwork.dimensions }] : []),
  ];
  const metadata = {
    name: `${artwork.title} — ${artwork.artist}`,
    description:
      artwork.description ??
      `Digital Artwork Passport of "${artwork.title}" by ${artwork.artist}, issued by Spirit Protocol.`,
    ...(cover ? { image: absoluteUrl(cover.url, publicApiUrl) } : {}),
    attributes,
  };
  return JSON.stringify(metadata);
}

/** TEP-64 collection metadata of SpiritRegistry. */
export function buildCollectionMetadata(publicApiUrl: string): string {
  return JSON.stringify({
    name: "Spirit Protocol — Digital Artwork Passports (testnet)",
    description:
      "Each NFT is the Digital Artwork Passport of a verified physical artwork: identity, verification and provenance. Testnet only.",
    external_url: publicApiUrl,
  });
}
