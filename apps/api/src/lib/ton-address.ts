import { Address } from "@ton/core";
import { AppError } from "./errors.js";

/** Parses any TON address format into raw form (`0:<hex>`), the form stored in the database. */
export function toRawTonAddress(input: string): string {
  try {
    return Address.parse(input.trim()).toRawString();
  } catch {
    throw AppError.badRequest("Invalid TON address");
  }
}

/** User-friendly testnet form, as wallets and explorers show it. */
export function toFriendlyTestnetAddress(raw: string, bounceable = true): string {
  return Address.parseRaw(raw).toString({ testOnly: true, bounceable });
}

export function testnetExplorerUrl(raw: string): string {
  return `https://testnet.tonviewer.com/${toFriendlyTestnetAddress(raw)}`;
}
