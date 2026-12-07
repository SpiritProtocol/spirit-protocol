import { createHash } from "node:crypto";
import { Address, Cell, contractAddress, loadStateInit } from "@ton/core";
import { signVerify } from "@ton/crypto";
import { WalletContractV3R2, WalletContractV4, WalletContractV5R1 } from "@ton/ton";

/**
 * ton_proof verification, as specified by TON Connect:
 * https://docs.ton.org/applications/ton-connect/how-to/verify-ton-proof
 *
 *   message = "ton-proof-item-v2/" ++ workchain (int32 BE) ++ address hash (32 bytes)
 *             ++ domain length (uint32 LE) ++ domain ++ timestamp (uint64 LE) ++ payload
 *   signed  = sha256(0xffff ++ "ton-connect" ++ sha256(message))
 *
 * The public key comes from the wallet's StateInit, which must hash to the claimed
 * address, so a valid signature proves control of that exact wallet.
 */
export interface TonProof {
  timestamp: number;
  domain: { lengthBytes: number; value: string };
  payload: string;
  signature: string; // base64
}

export type TonProofFailure =
  | "STATE_INIT_MISMATCH"
  | "UNSUPPORTED_WALLET"
  | "DOMAIN_NOT_ALLOWED"
  | "PROOF_EXPIRED"
  | "BAD_SIGNATURE";

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest();

const zeroKey = Buffer.alloc(32);
const KNOWN_WALLETS = [
  { code: WalletContractV3R2.create({ workchain: 0, publicKey: zeroKey }).init.code, readKey: v3v4Key },
  { code: WalletContractV4.create({ workchain: 0, publicKey: zeroKey }).init.code, readKey: v3v4Key },
  { code: WalletContractV5R1.create({ publicKey: zeroKey }).init.code, readKey: v5Key },
];

function v3v4Key(data: Cell): Buffer {
  const slice = data.beginParse();
  slice.skip(32 + 32); // seqno, subwallet id
  return slice.loadBuffer(32);
}

function v5Key(data: Cell): Buffer {
  const slice = data.beginParse();
  slice.skip(1 + 32 + 32); // is_signature_allowed, seqno, wallet id
  return slice.loadBuffer(32);
}

/** Public key of a standard wallet (v3r2, v4r2, v5r1) from its StateInit, or null for other contracts. */
export function publicKeyFromStateInit(stateInit: { code?: Cell | null; data?: Cell | null }): Buffer | null {
  if (!stateInit.code || !stateInit.data) return null;
  const wallet = KNOWN_WALLETS.find((known) => known.code.hash().equals(stateInit.code!.hash()));
  return wallet ? wallet.readKey(stateInit.data) : null;
}

export function tonProofMessage(address: Address, proof: TonProof): Buffer {
  const workchain = Buffer.alloc(4);
  workchain.writeInt32BE(address.workChain);
  const domainLength = Buffer.alloc(4);
  domainLength.writeUInt32LE(proof.domain.lengthBytes);
  const timestamp = Buffer.alloc(8);
  timestamp.writeBigUInt64LE(BigInt(proof.timestamp));
  const message = Buffer.concat([
    Buffer.from("ton-proof-item-v2/"),
    workchain,
    address.hash,
    domainLength,
    Buffer.from(proof.domain.value),
    timestamp,
    Buffer.from(proof.payload),
  ]);
  return sha256(Buffer.concat([Buffer.from([0xff, 0xff]), Buffer.from("ton-connect"), sha256(message)]));
}

export function verifyTonProof(input: {
  address: string;
  stateInit: string; // base64 BoC
  proof: TonProof;
  allowedDomains: string[];
  maxAgeSeconds: number;
  now?: Date;
}): { ok: true; publicKey: Buffer } | { ok: false; reason: TonProofFailure } {
  const address = Address.parse(input.address);

  let stateInit;
  try {
    stateInit = loadStateInit(Cell.fromBase64(input.stateInit).beginParse());
  } catch {
    return { ok: false, reason: "STATE_INIT_MISMATCH" };
  }
  if (!contractAddress(address.workChain, stateInit).equals(address)) {
    return { ok: false, reason: "STATE_INIT_MISMATCH" };
  }
  const publicKey = publicKeyFromStateInit(stateInit);
  if (!publicKey) return { ok: false, reason: "UNSUPPORTED_WALLET" };

  if (
    !input.allowedDomains.includes(input.proof.domain.value) ||
    Buffer.byteLength(input.proof.domain.value) !== input.proof.domain.lengthBytes
  ) {
    return { ok: false, reason: "DOMAIN_NOT_ALLOWED" };
  }

  const nowSeconds = Math.floor((input.now ?? new Date()).getTime() / 1000);
  if (Math.abs(nowSeconds - input.proof.timestamp) > input.maxAgeSeconds) {
    return { ok: false, reason: "PROOF_EXPIRED" };
  }

  const signature = Buffer.from(input.proof.signature, "base64");
  if (signature.length !== 64 || !signVerify(tonProofMessage(address, input.proof), signature, publicKey)) {
    return { ok: false, reason: "BAD_SIGNATURE" };
  }
  return { ok: true, publicKey };
}
