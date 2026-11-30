import { createHash } from "node:crypto";
import { Address, beginCell, Cell, toNano, Transaction } from "@ton/core";
import { Blockchain, SandboxContract, TreasuryContract } from "@ton/sandbox";
import { findTransaction, FlatTransactionComparable } from "@ton/test-utils";
import { expect } from "vitest";
import { loadCode } from "../wrappers/code.js";
import { ArtworkPassport } from "../wrappers/ArtworkPassport.js";
import { SpiritRegistry } from "../wrappers/SpiritRegistry.js";

export const COMMON_CONTENT_URL = "https://api.spirit.test/metadata/";
export const COLLECTION_URL = "https://api.spirit.test/metadata/collection.json";

export function sha256(value: string): bigint {
  return BigInt("0x" + createHash("sha256").update(value).digest("hex"));
}

export function sha256Bytes(value: Buffer): bigint {
  return BigInt("0x" + createHash("sha256").update(value).digest("hex"));
}

/** last_event_hash = sha256(previous last_event_hash ++ hash of the event cell). */
export function nextEventHash(prev: bigint, eventCell: Cell): bigint {
  const prevBytes = Buffer.from(prev.toString(16).padStart(64, "0"), "hex");
  return sha256Bytes(Buffer.concat([prevBytes, eventCell.hash()]));
}

export function expectTx(txs: Transaction[], match: FlatTransactionComparable) {
  const tx = findTransaction(txs, match);
  expect(tx, `no transaction matching ${JSON.stringify(match, replacer)}`).toBeDefined();
  return tx!;
}

export function expectNoTx(txs: Transaction[], match: FlatTransactionComparable) {
  expect(findTransaction(txs, match), `unexpected transaction ${JSON.stringify(match, replacer)}`).toBeUndefined();
}

function replacer(_key: string, value: unknown) {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Address) return value.toString();
  return value;
}

/** External event bodies emitted by `address` in the given transactions, in order. */
export function eventsOf(txs: Transaction[], address: Address): Cell[] {
  const events: Cell[] = [];
  for (const tx of txs) {
    if (tx.inMessage?.info.dest instanceof Address && tx.inMessage.info.dest.equals(address)) {
      for (const msg of tx.outMessages.values()) {
        if (msg.info.type === "external-out") events.push(msg.body);
      }
    }
  }
  return events;
}

export async function setup() {
  const blockchain = await Blockchain.create();
  blockchain.now = 1_800_000_000;

  const authority = await blockchain.treasury("authority");
  const verifier = await blockchain.treasury("verifier");
  const stranger = await blockchain.treasury("stranger");
  const owner = await blockchain.treasury("owner");
  const buyer = await blockchain.treasury("buyer");
  const artist = await blockchain.treasury("artist");

  const passportCode = loadCode("passport");
  const registry = blockchain.openContract(
    SpiritRegistry.createFromConfig(
      {
        authority: authority.address,
        verifiers: [verifier.address],
        collectionMetadataUrl: COLLECTION_URL,
        commonContentUrl: COMMON_CONTENT_URL,
        itemCode: passportCode,
        royalty: { numerator: 0, denominator: 1000, royaltyAddress: authority.address },
      },
      loadCode("registry"),
    ),
  );
  const deploy = await registry.sendDeploy(authority.getSender(), toNano("1"));
  expectTx(deploy.transactions, { from: authority.address, to: registry.address, deploy: true, success: true });

  let chipCounter = 0;

  /** Mints a passport for `owner` with a fresh chip and returns it. */
  async function mint(opts: { chip?: string; by?: SandboxContract<TreasuryContract>; to?: Address } = {}) {
    const chip = opts.chip ?? `chip-${++chipCounter}`;
    const { nextItemIndex } = await registry.getCollectionData();
    const result = await registry.sendMintPassport((opts.by ?? verifier).getSender(), {
      owner: opts.to ?? owner.address,
      artist: artist.address,
      chipUidHash: sha256(chip),
      metadataHash: sha256(`metadata-${chip}`),
      evidenceHash: sha256(`evidence-${chip}`),
      contentPath: `SP-${nextItemIndex}.json`,
    });
    const address = await registry.getNftAddressByIndex(nextItemIndex);
    return {
      result,
      index: nextItemIndex,
      chipUidHash: sha256(chip),
      passport: blockchain.openContract(ArtworkPassport.createFromAddress(address)),
    };
  }

  return { blockchain, authority, verifier, stranger, owner, buyer, artist, registry, passportCode, mint };
}

export type Fixture = Awaited<ReturnType<typeof setup>>;

export function snakeToString(cell: Cell): string {
  return cell.beginParse().loadStringTail();
}

export { beginCell };
