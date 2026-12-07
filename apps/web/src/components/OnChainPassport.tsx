import { ExternalLink, Link2 } from "lucide-react";
import type { PassportDto } from "@spirit/shared";

const STATUS_TEXT: Record<PassportDto["chainStatus"], string> = {
  NOT_MINTED: "Not issued",
  AWAITING_WALLET: "Waiting for a wallet",
  MINTING: "Issuing…",
  MINTED: "Issued",
  FAILED: "Issue failed",
};

function shortAddress(address: string) {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/** "On-chain passport" block of the artwork card: status, contract address and the Testnet mark. */
export function OnChainPassport({ passport }: { passport: PassportDto }) {
  const hint =
    passport.waitingFor === "OWNER_WALLET"
      ? "The owner needs to connect a TON wallet on the Wallet tab."
      : passport.waitingFor === "ARTIST_WALLET"
        ? "Spirit will issue the passport once the artist wallet is added."
        : passport.chainStatus === "MINTING"
          ? "The NFT is being created on TON. This takes up to a minute."
          : passport.chainStatus === "NOT_MINTED"
            ? "No on-chain passport has been issued for this artwork."
            : null;

  return (
    <div className="rounded-xl border border-neutral-200 p-4 text-sm">
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-2 font-medium">
          <Link2 size={15} strokeWidth={1.75} />
          {STATUS_TEXT[passport.chainStatus]}
        </span>
        <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 font-mono text-[10px] tracking-[0.1em] text-amber-700 uppercase">
          Testnet
        </span>
      </div>

      {passport.address && passport.explorerUrl && (
        <a
          href={passport.explorerUrl}
          target="_blank"
          rel="noreferrer"
          className="mt-3 flex items-center justify-between rounded-lg bg-neutral-50 px-3 py-2 font-mono text-[12px] text-neutral-700 active:bg-neutral-100"
        >
          <span>
            NFT #{passport.itemIndex} · {shortAddress(passport.address)}
          </span>
          <ExternalLink size={13} strokeWidth={1.75} />
        </a>
      )}

      {passport.ownerOutsideSpirit && (
        <p className="mt-3 text-[12px] text-amber-700">The NFT is held by a wallet outside Spirit.</p>
      )}
      {passport.chainStatus === "FAILED" && passport.error && (
        <p className="mt-3 text-[12px] text-red-600">{passport.error}</p>
      )}
      {hint && <p className="mt-3 text-[12px] text-neutral-400">{hint}</p>}
    </div>
  );
}
