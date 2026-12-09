/**
 * Compiles every Tolk contract in `contracts/` into `build/<name>.json`
 * ({ codeBoc64, codeHashHex, tolkVersion }). Run before tests and deploys.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runTolkCompiler } from "@ton/tolk-js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const contractsDir = join(root, "contracts");
const buildDir = join(root, "build");

/** Entry points; the other .tolk files are imported by them. */
export const CONTRACTS = ["registry", "passport", "sale"] as const;
export type ContractName = (typeof CONTRACTS)[number];

async function compile(name: ContractName) {
  const result = await runTolkCompiler({
    entrypointFileName: `${name}.tolk`,
    fsReadCallback: (path) => readFileSync(join(contractsDir, path), "utf-8"),
  });
  if (result.status === "error") {
    throw new Error(`Failed to compile ${name}.tolk:\n${result.message}`);
  }
  const out = {
    codeBoc64: result.codeBoc64,
    codeHashHex: result.codeHashHex,
    tolkVersion: result.tolkVersion,
  };
  writeFileSync(join(buildDir, `${name}.json`), JSON.stringify(out, null, 2) + "\n");
  console.log(`compiled ${name}.tolk (code hash ${result.codeHashHex})`);
}

mkdirSync(buildDir, { recursive: true });
for (const name of CONTRACTS) {
  await compile(name);
}
