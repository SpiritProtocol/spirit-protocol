import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Cell } from "@ton/core";

const buildDir = join(dirname(fileURLToPath(import.meta.url)), "..", "build");

/** Compiled contract code from `build/<name>.json` (run `pnpm build` first). */
export function loadCode(name: "registry" | "passport" | "sale"): Cell {
  const json = JSON.parse(readFileSync(join(buildDir, `${name}.json`), "utf-8")) as {
    codeBoc64: string;
  };
  return Cell.fromBase64(json.codeBoc64);
}
