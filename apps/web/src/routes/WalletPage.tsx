import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CHAIN, useTonConnectUI } from "@tonconnect/ui-react";
import type { ConnectedWallet } from "@tonconnect/ui-react";
import { ExternalLink, Wallet as WalletIcon } from "lucide-react";
import type { WalletDto } from "@spirit/shared";
import { ScreenHeader } from "../components/ScreenHeader";
import { PlaceholderScreen } from "../components/PlaceholderScreen";
import { apiClient, ApiError } from "../lib/apiClient";
import { useAuth } from "../context/AuthContext";

const PAYLOAD_REFRESH_MS = 10 * 60_000; // the backend payload lives 15 minutes

const walletQueryKey = ["wallet"];

/**
 * Wallet tab. Connecting goes through TON Connect with ton_proof: the backend issues a
 * one-time payload, the wallet signs it, and only the backend's check links the address.
 */
export function WalletPage() {
  const auth = useAuth();
  const [tonConnectUI] = useTonConnectUI();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);

  const walletQuery = useQuery({
    queryKey: walletQueryKey,
    queryFn: () => apiClient.get<WalletDto>("/wallet"),
    enabled: auth.status === "authenticated",
  });
  const linked = Boolean(walletQuery.data?.address);

  // Fresh ton_proof payload for the next connection, while no wallet is linked.
  const refreshPayload = useCallback(async () => {
    tonConnectUI.setConnectRequestParameters({ state: "loading" });
    try {
      const { payload } = await apiClient.post<{ payload: string }>("/wallet/proof-payload");
      tonConnectUI.setConnectRequestParameters({ state: "ready", value: { tonProof: payload } });
    } catch {
      tonConnectUI.setConnectRequestParameters(null);
    }
  }, [tonConnectUI]);

  useEffect(() => {
    if (auth.status !== "authenticated" || walletQuery.isPending || linked) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    let cancelled = false;
    void (async () => {
      // A wallet session restored from an earlier visit (or another Spirit user) is not
      // linked to this user and carries no fresh proof: drop it before asking for a new one.
      // The SDK also refuses to change the network while a wallet is connected.
      if (tonConnectUI.connected) await tonConnectUI.disconnect().catch(() => undefined);
      if (cancelled) return;
      tonConnectUI.setConnectionNetwork(CHAIN.TESTNET);
      void refreshPayload();
      timer = setInterval(() => void refreshPayload(), PAYLOAD_REFRESH_MS);
    })();
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [auth.status, walletQuery.isPending, linked, refreshPayload, tonConnectUI]);

  const linkedRef = useRef(linked);
  linkedRef.current = linked;

  // When the wallet connects with a proof, hand it to the backend for verification.
  useEffect(
    () =>
      tonConnectUI.onStatusChange(async (wallet: ConnectedWallet | null) => {
        if (!wallet || linkedRef.current) return;
        const tonProof = wallet.connectItems?.tonProof;
        if (!tonProof || !("proof" in tonProof)) {
          // A restored session without a fresh proof cannot be trusted: connect again.
          await tonConnectUI.disconnect();
          return;
        }
        setLinking(true);
        setError(null);
        try {
          await apiClient.post<WalletDto>("/wallet/link", {
            address: wallet.account.address,
            network: wallet.account.chain,
            stateInit: wallet.account.walletStateInit,
            proof: tonProof.proof,
          });
          await queryClient.invalidateQueries({ queryKey: walletQueryKey });
          await queryClient.invalidateQueries({ queryKey: ["artworks"] });
          await queryClient.invalidateQueries({ queryKey: ["collection"] });
        } catch (err) {
          setError(err instanceof ApiError ? err.message : "Could not link the wallet");
          await tonConnectUI.disconnect();
          void refreshPayload();
        } finally {
          setLinking(false);
        }
      }),
    [tonConnectUI, queryClient, refreshPayload],
  );

  async function disconnect() {
    setError(null);
    await apiClient.delete<WalletDto>("/wallet/link");
    if (tonConnectUI.connected) await tonConnectUI.disconnect();
    await queryClient.invalidateQueries({ queryKey: walletQueryKey });
  }

  if (auth.status === "loading" || walletQuery.isPending) {
    return (
      <div className="pb-4">
        <ScreenHeader title="Wallet" badge="Testnet" />
        <div className="p-6 text-center text-neutral-400">Loading wallet…</div>
      </div>
    );
  }

  const wallet = walletQuery.data;

  if (!wallet?.address) {
    return (
      <div className="pb-4">
        <ScreenHeader title="Wallet" badge="Testnet" />
        <PlaceholderScreen
          icon={WalletIcon}
          eyebrow="TON Testnet"
          title="No Wallet Connected"
          description="Connect Tonkeeper in testnet mode. Your verified artworks get their on-chain passports in this wallet."
          action={
            <div className="space-y-3">
              <button
                type="button"
                disabled={linking}
                onClick={() => void tonConnectUI.openModal()}
                className="w-full rounded-xl bg-black py-3.5 text-[13px] font-medium tracking-[0.05em] text-white active:opacity-80 disabled:opacity-50"
              >
                {linking ? "Checking signature…" : "[ Connect Wallet ]"}
              </button>
              {error && <p className="text-[12px] text-red-600">{error}</p>}
            </div>
          }
        />
      </div>
    );
  }

  return (
    <div className="px-5 pb-4">
      <ScreenHeader title="Wallet" badge="Testnet" />

      <div className="rounded-2xl border border-neutral-200 p-4">
        <div className="mb-1 text-[11px] tracking-[0.15em] text-neutral-400 uppercase">Connected wallet</div>
        <div className="font-mono text-[13px] break-all">{wallet.friendlyAddress}</div>
        <div className="mt-3 flex items-center justify-between">
          <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 font-mono text-[10px] tracking-[0.1em] text-amber-700 uppercase">
            TON Testnet
          </span>
          <button type="button" onClick={() => void disconnect()} className="text-[12px] text-neutral-500 underline">
            Disconnect
          </button>
        </div>
      </div>

      <h2 className="mt-6 mb-3 text-[11px] tracking-[0.15em] text-neutral-400 uppercase">On-chain passports</h2>
      {wallet.passports.length === 0 ? (
        <p className="text-[13px] text-neutral-400">
          No passports yet. They are issued after Spirit approves the verification of your artwork.
        </p>
      ) : (
        <ul className="space-y-2">
          {wallet.passports.map((passport) => (
            <li key={passport.artworkId}>
              <a
                href={passport.explorerUrl}
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-between rounded-xl border border-neutral-200 px-4 py-3 active:bg-neutral-50"
              >
                <span>
                  <span className="block text-[14px] font-medium">{passport.title}</span>
                  <span className="block font-mono text-[11px] text-neutral-400">
                    {passport.spiritId}
                    {!passport.heldByThisWallet && " · moved to another wallet"}
                  </span>
                </span>
                <ExternalLink size={14} strokeWidth={1.75} className="text-neutral-400" />
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
