import { Component, type ErrorInfo, type ReactNode } from "react";

/**
 * Shows what broke instead of a blank Mini App, so a tester can send a
 * screenshot of the message.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("App crashed", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="mx-auto max-w-lg p-6 text-sm">
        <p className="text-[11px] tracking-[0.15em] text-neutral-400 uppercase">Something went wrong</p>
        <p className="mt-3 font-medium text-neutral-900">The app hit an error and stopped.</p>
        <pre className="mt-3 rounded-xl border border-neutral-200 bg-neutral-50 p-3 text-xs break-words whitespace-pre-wrap text-red-600">
          {error.name}: {error.message}
        </pre>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-4 w-full rounded-xl bg-black py-3.5 text-[13px] font-medium text-white active:opacity-80"
        >
          Reload
        </button>
      </div>
    );
  }
}
