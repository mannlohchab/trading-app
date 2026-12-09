import { useEffect, useState, type InputHTMLAttributes, type ReactNode } from "react";

/** Centered card used by the login, sign-up and phone-verification pages. */
export function AuthShell({ subtitle, children, footer }: { subtitle: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-ex-bg px-4">
      <div className="w-full max-w-sm rounded-md border border-ex-border bg-ex-panel p-6 shadow-xl shadow-black/60">
        <div className="mb-6 text-center">
          <div className="flex items-center justify-center gap-2 text-price font-bold tracking-tight text-ex-text">
            <img src="/img/icon.png" alt="" width={28} height={28} className="rounded-md" />
            TradingGurukul
          </div>
          <p className="mt-1 text-control text-ex-muted">{subtitle}</p>
        </div>
        {children}
        {footer && <p className="mt-4 text-center text-body text-ex-muted">{footer}</p>}
      </div>
    </div>
  );
}

export function AuthField({ label, ...input }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="flex flex-col gap-1 text-body text-ex-muted">
      {label}
      <input
        {...input}
        className="h-10 rounded border border-ex-field bg-ex-bg px-3 text-control text-ex-text outline-none focus:border-ex-accent focus-visible:outline-none"
      />
    </label>
  );
}

export function AuthError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p className="text-body text-ex-down" role="alert">
      {message}
    </p>
  );
}

export function AuthSubmit({ pending, label, pendingLabel }: { pending: boolean; label: string; pendingLabel: string }) {
  return (
    <button
      type="submit"
      disabled={pending}
      className="mt-1 h-10 rounded bg-ex-accent px-3 text-control font-semibold text-white hover:bg-ex-accent-hover disabled:opacity-60"
    >
      {pending ? pendingLabel : label}
    </button>
  );
}

export function AuthLoading() {
  return (
    <div role="status" className="flex min-h-dvh items-center justify-center gap-2 bg-ex-bg text-control text-ex-muted">
      <span aria-hidden className="size-4 animate-spin rounded-full border-2 border-ex-border-strong border-t-ex-accent" />
      Loading…
    </div>
  );
}

const HOPS_KEY = "enterTerminal.hops";

/**
 * Hands a signed-in, active user to the terminal with a full page load: the terminal is static files
 * outside this app's router. The terminal sends anyone it cannot sign in back to /login, so a counter
 * in sessionStorage stops a redirect loop (3 hops in 10 seconds) and shows a message instead.
 */
export function EnterTerminal() {
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const now = Date.now();
    let hops: number[] = [];
    try {
      hops = (JSON.parse(sessionStorage.getItem(HOPS_KEY) ?? "[]") as number[]).filter((t) => now - t < 10_000);
    } catch {
      hops = [];
    }
    if (hops.length >= 3) {
      setStuck(true);
      return;
    }
    try {
      sessionStorage.setItem(HOPS_KEY, JSON.stringify([...hops, now]));
    } catch {
      /* storage unavailable: redirect anyway */
    }
    window.location.replace("/");
  }, []);
  if (!stuck) return <AuthLoading />;
  return (
    <AuthShell subtitle="We could not open the terminal">
      <p className="text-body text-ex-muted">
        Your session could not be confirmed by the terminal. Reload the page, or log out and sign in again.
      </p>
      <button
        type="button"
        onClick={() => {
          sessionStorage.removeItem(HOPS_KEY);
          window.location.reload();
        }}
        className="mt-4 h-10 w-full rounded bg-ex-accent px-3 text-control font-semibold text-white hover:bg-ex-accent-hover"
      >
        Try again
      </button>
    </AuthShell>
  );
}
