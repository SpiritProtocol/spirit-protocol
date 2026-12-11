import { Address } from "@ton/core";
import { saleCode, SpiritSale } from "@spirit/contracts/wrappers";
import type { SaleTerms } from "./types.js";

/**
 * The SpiritSale contract for these terms. Its address is a hash of the code and
 * every term, so the backend recognises only contracts it computed itself: a
 * look-alike with other shares or recipients has a different address.
 */
export function saleContractFor(terms: SaleTerms, registryAddress: string, authorityAddress: string) {
  return SpiritSale.createFromConfig(
    {
      nft: Address.parse(terms.nftAddress),
      registry: Address.parse(registryAddress),
      seller: Address.parse(terms.sellerAddress),
      price: terms.price,
      spirit: Address.parse(terms.spiritAddress),
      spiritBps: terms.spiritBps,
      artist: Address.parse(terms.artistAddress),
      artistBps: terms.artistBps,
      authority: Address.parse(authorityAddress),
      saleId: terms.saleId,
    },
    saleCode(),
  );
}
