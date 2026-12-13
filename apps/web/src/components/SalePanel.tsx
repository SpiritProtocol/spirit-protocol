import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ArtworkDetailDto, ListingDto } from "@spirit/shared";
import { apiClient } from "../lib/apiClient";
import { errorMessage, formatTon, useTonRequest } from "../lib/tonRequest";

const SHARES = { PRIMARY: "Spirit 12% · artist 8% · you 80%", RESALE: "Spirit 2% · artist 2% · you 96%" };

/**
 * The owner's side of a contract sale (artwork with a minted passport): set a
 * price in TON, let Spirit deploy the sale contract, then sign the passport
 * transfer to it. Cancel signs `cancel` on the contract. The listing changes
 * state only when the backend sees the result on chain.
 */
export function SalePanel({ artwork }: { artwork: ArtworkDetailDto }) {
  const queryClient = useQueryClient();
  const sendToWallet = useTonRequest();
  const [price, setPrice] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const listing = artwork.activeListing;

  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["artworks"] });

  const sign = async (next: ListingDto) => {
    if (!next.tonConnect) return;
    await sendToWallet(next.tonConnect);
    setNotice("Sent to the blockchain. It usually takes under a minute to show up here.");
  };

  const listMutation = useMutation({
    mutationFn: async () => {
      const created = await apiClient.post<ListingDto>("/listings", {
        artworkId: artwork.id,
        price: Number(price),
        currency: "TON",
      });
      refresh();
      await sign(created);
    },
  });

  const transferMutation = useMutation({
    mutationFn: async () => sign(await apiClient.get<ListingDto>(`/listings/${listing!.id}`)),
  });

  const cancelMutation = useMutation({
    mutationFn: async () => {
      const result = await apiClient.patch<ListingDto>(`/listings/${listing!.id}`, { status: "CANCELLED" });
      refresh();
      if (result.status !== "CANCELLED") await sign(result);
    },
  });

  const busy = listMutation.isPending || transferMutation.isPending || cancelMutation.isPending;
  const error = errorMessage(listMutation.error ?? transferMutation.error ?? cancelMutation.error);

  // A new listing state (pending → on sale → closed) makes old messages stale.
  const status = listing?.status;
  const { reset: resetList } = listMutation;
  const { reset: resetTransfer } = transferMutation;
  const { reset: resetCancel } = cancelMutation;
  useEffect(() => {
    resetList();
    resetTransfer();
    resetCancel();
    setNotice(null);
  }, [status, resetList, resetTransfer, resetCancel]);

  const footer = (
    <>
      {notice && !error && <p className="mt-2 text-xs text-neutral-500">{notice}</p>}
      {error && <p className="mt-2 text-xs text-red-500">{error}</p>}
    </>
  );

  if (listing?.status === "PENDING") {
    return (
      <div className="mt-3 rounded-xl border border-neutral-200 p-4 text-sm">
        <p className="text-neutral-700">
          Listed for {formatTon(listing.price)}. The sale contract is ready: move the passport to it from your wallet
          to open the sale.
        </p>
        {listing.sale && <p className="mt-1 text-xs text-neutral-400">{SHARES[listing.sale.kind]}</p>}
        <button
          type="button"
          onClick={() => transferMutation.mutate()}
          disabled={busy}
          className="mt-3 w-full rounded-xl bg-black py-3.5 text-[13px] font-medium tracking-[0.05em] text-white active:opacity-80 disabled:opacity-50"
        >
          {transferMutation.isPending ? "Waiting for the wallet…" : "[ Move passport to the sale ]"}
        </button>
        <CancelButton onClick={() => cancelMutation.mutate()} disabled={busy} pending={cancelMutation.isPending} />
        {footer}
      </div>
    );
  }

  if (listing?.status === "ACTIVE") {
    return (
      <div className="mt-3 rounded-xl border border-neutral-200 p-4 text-sm">
        <p className="text-neutral-700">On sale for {formatTon(listing.price)}. The passport is held by the sale contract.</p>
        {listing.sale && (
          <p className="mt-1 text-xs text-neutral-400">
            {SHARES[listing.sale.kind]} ·{" "}
            <a href={listing.sale.explorerUrl} target="_blank" rel="noreferrer" className="underline">
              contract
            </a>
          </p>
        )}
        <CancelButton onClick={() => cancelMutation.mutate()} disabled={busy} pending={cancelMutation.isPending} />
        {footer}
      </div>
    );
  }

  const valid = Number(price) > 0;
  return (
    <div className="mt-3 rounded-xl border border-neutral-200 p-4">
      <label className="text-xs text-neutral-500" htmlFor="sale-price">
        Sell through a sale contract on TON testnet
      </label>
      <div className="mt-2 flex gap-2">
        <input
          id="sale-price"
          inputMode="decimal"
          placeholder="Price in TON"
          value={price}
          onChange={(event) => setPrice(event.target.value.replace(",", "."))}
          className="min-w-0 flex-1 rounded-xl border border-neutral-200 px-3 py-3 text-sm outline-none focus:border-neutral-900"
        />
        <button
          type="button"
          onClick={() => listMutation.mutate()}
          disabled={!valid || busy}
          className="rounded-xl bg-black px-5 text-[13px] font-medium text-white active:opacity-80 disabled:opacity-40"
        >
          {listMutation.isPending ? "Preparing…" : "Sell"}
        </button>
      </div>
      <p className="mt-2 text-xs text-neutral-400">
        Spirit deploys the sale contract, then your wallet asks you to move the passport to it. Commissions are fixed
        in the contract.
      </p>
      {footer}
    </div>
  );
}

function CancelButton({ onClick, disabled, pending }: { onClick: () => void; disabled: boolean; pending: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="mt-2 w-full rounded-xl border border-neutral-200 py-3 text-[13px] font-medium active:bg-neutral-50 disabled:opacity-50"
    >
      {pending ? "Cancelling…" : "Cancel listing"}
    </button>
  );
}
