import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type { ArtworkStatus, ArtworkSummaryDto, UserDto } from "@spirit/shared";
import { apiClient, ApiError } from "../../lib/apiClient";
import { FallbackImage } from "../FallbackImage";
import { StatusBadge, ARTWORK_STATUS_LABELS } from "../StatusBadge";
import { currencyFormat } from "../../lib/format";

const ALL_STATUSES = Object.keys(ARTWORK_STATUS_LABELS) as ArtworkStatus[];

export function ArtworkAdminRow({ artwork, users }: { artwork: ArtworkSummaryDto; users: UserDto[] }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<ArtworkStatus>(artwork.status);
  const [ownerId, setOwnerId] = useState(artwork.currentOwner?.id ?? "");
  // Keep the pickers in step when the artwork changes elsewhere (verification, sale, owner sync).
  useEffect(() => setStatus(artwork.status), [artwork.status]);
  useEffect(() => setOwnerId(artwork.currentOwner?.id ?? ""), [artwork.currentOwner?.id]);

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ["artworks"] });

  const statusMutation = useMutation({
    mutationFn: () => apiClient.patch(`/artworks/${artwork.id}/status`, { status }),
    onSuccess: invalidate,
  });
  const ownerMutation = useMutation({
    mutationFn: () => apiClient.patch(`/artworks/${artwork.id}/owner`, { ownerId }),
    onSuccess: invalidate,
  });

  const [artistWallet, setArtistWallet] = useState("");
  const artistWalletMutation = useMutation({
    mutationFn: () => apiClient.patch(`/artworks/${artwork.id}`, { artistWalletAddress: artistWallet.trim() }),
    onSuccess: () => {
      setArtistWallet("");
      invalidate();
    },
  });
  const retryMutation = useMutation({
    mutationFn: () => apiClient.post(`/artworks/${artwork.id}/mint/retry`),
    onSuccess: invalidate,
  });
  const syncMutation = useMutation({
    mutationFn: () => apiClient.post(`/artworks/${artwork.id}/chain-sync`),
    onSuccess: invalidate,
  });
  // Puts the artwork into the verification queue (the mock NFC scan runs on the server).
  const verifyMutation = useMutation({
    mutationFn: () => apiClient.post("/verifications", { artworkId: artwork.id }),
    onSuccess: () => {
      invalidate();
      void queryClient.invalidateQueries({ queryKey: ["verifications"] });
    },
  });
  const canStartVerification = artwork.status === "DRAFT" || artwork.status === "REJECTED";
  const passport = artwork.passport;

  const error =
    statusMutation.error ??
    ownerMutation.error ??
    artistWalletMutation.error ??
    retryMutation.error ??
    syncMutation.error ??
    verifyMutation.error;

  return (
    <li className="flex gap-4 rounded-xl border border-neutral-200 p-4">
      <FallbackImage src={artwork.coverImageUrl} alt={artwork.title} className="h-20 w-20 shrink-0 rounded-lg object-cover" />
      <div className="flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <Link to={`/artworks/${artwork.id}`} className="font-semibold hover:underline">
            {artwork.title}
          </Link>
          <StatusBadge status={artwork.status} />
        </div>
        <p className="text-sm text-neutral-400">{artwork.artist}</p>
        <p className="text-xs text-neutral-400">
          {artwork.spiritId} · {currencyFormat.format(artwork.value)} · owner {artwork.currentOwner?.displayName ?? "—"}
        </p>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value as ArtworkStatus)}
            className="rounded-lg border border-neutral-200 px-2 py-1.5 text-xs outline-none"
          >
            {ALL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {ARTWORK_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => statusMutation.mutate()}
            disabled={statusMutation.isPending || status === artwork.status}
            className="rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-medium hover:bg-neutral-50 disabled:opacity-40"
          >
            Set status
          </button>

          <select
            value={ownerId}
            onChange={(e) => setOwnerId(e.target.value)}
            className="rounded-lg border border-neutral-200 px-2 py-1.5 text-xs outline-none"
          >
            <option value="">No owner</option>
            {users.map((user) => (
              <option key={user.id} value={user.id}>
                {user.displayName}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => ownerMutation.mutate()}
            disabled={ownerMutation.isPending || !ownerId || ownerId === artwork.currentOwner?.id}
            className="rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-medium hover:bg-neutral-50 disabled:opacity-40"
          >
            Assign owner
          </button>

          {canStartVerification && (
            <button
              type="button"
              onClick={() => verifyMutation.mutate()}
              disabled={verifyMutation.isPending || !artwork.currentOwner}
              title={artwork.currentOwner ? undefined : "Assign an owner first"}
              className="rounded-lg bg-black px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
            >
              Send to verification
            </button>
          )}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 font-mono text-[10px] text-amber-700 uppercase">
            Testnet
          </span>
          <span className="text-neutral-500">
            Passport: {passport.chainStatus.replace("_", " ").toLowerCase()}
            {passport.waitingFor === "OWNER_WALLET" && " (owner has no wallet)"}
            {passport.waitingFor === "ARTIST_WALLET" && " (no artist wallet)"}
            {passport.ownerOutsideSpirit && " · held outside Spirit"}
          </span>
          {passport.explorerUrl && (
            <a href={passport.explorerUrl} target="_blank" rel="noreferrer" className="text-sky-600 hover:underline">
              Tonviewer
            </a>
          )}
          {passport.chainStatus === "FAILED" && (
            <button
              type="button"
              onClick={() => retryMutation.mutate()}
              disabled={retryMutation.isPending}
              className="rounded-lg border border-neutral-200 px-3 py-1.5 font-medium hover:bg-neutral-50 disabled:opacity-40"
            >
              Retry mint
            </button>
          )}
          {(passport.chainStatus === "MINTED" || passport.chainStatus === "MINTING") && (
            <button
              type="button"
              onClick={() => syncMutation.mutate()}
              disabled={syncMutation.isPending}
              className="rounded-lg border border-neutral-200 px-3 py-1.5 font-medium hover:bg-neutral-50 disabled:opacity-40"
            >
              Sync with chain
            </button>
          )}
        </div>
        {passport.chainStatus !== "MINTED" && (
          <div className="mt-2 flex gap-2">
            <input
              placeholder="Artist TON wallet"
              value={artistWallet}
              onChange={(e) => setArtistWallet(e.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-neutral-200 px-2 py-1.5 font-mono text-xs outline-none"
            />
            <button
              type="button"
              onClick={() => artistWalletMutation.mutate()}
              disabled={artistWalletMutation.isPending || !artistWallet.trim()}
              className="rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-medium hover:bg-neutral-50 disabled:opacity-40"
            >
              Save artist wallet
            </button>
          </div>
        )}
        {passport.error && <p className="mt-2 text-xs text-red-500">{passport.error}</p>}
        {error && (
          <p className="mt-2 text-xs text-red-500">{error instanceof ApiError ? error.message : "Something went wrong"}</p>
        )}
      </div>
    </li>
  );
}
