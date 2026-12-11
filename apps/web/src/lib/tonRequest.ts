import { CHAIN, UserRejectsError, useTonConnectUI } from "@tonconnect/ui-react";
import type { TonConnectRequestDto } from "@spirit/shared";

export class WalletNotConnectedError extends Error {
  constructor() {
    super("Connect your TON wallet in the window that opened, then press the button again.");
  }
}

/**
 * Sends a request prepared by the backend (address, amount, payload) to the
 * connected wallet for signing. The backend never trusts the result: it waits
 * for the chain to show the outcome.
 */
export function useTonRequest() {
  const [tonConnectUI] = useTonConnectUI();
  return async (request: TonConnectRequestDto) => {
    if (!tonConnectUI.connected) {
      tonConnectUI.setConnectionNetwork(CHAIN.TESTNET);
      await tonConnectUI.openModal();
      throw new WalletNotConnectedError();
    }
    await tonConnectUI.sendTransaction({
      validUntil: request.validUntil,
      network: CHAIN.TESTNET,
      messages: request.messages.map((message) => ({
        address: message.address,
        amount: message.amount,
        payload: message.payload,
      })),
    });
  };
}

export function errorMessage(error: unknown): string {
  if (error instanceof UserRejectsError) return "You declined the request in the wallet.";
  if (error instanceof Error && error.message) return error.message;
  return "Something went wrong";
}

export function formatTon(value: number): string {
  return `${value.toLocaleString("en-US", { maximumFractionDigits: 2 })} TON`;
}

export function formatPrice(price: number, currency: string): string {
  if (currency === "TON") return formatTon(price);
  return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(price);
}
