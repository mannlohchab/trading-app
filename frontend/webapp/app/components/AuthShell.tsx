import type { InputHTMLAttributes, ReactNode } from "react";

/** Centered card used by the login, sign-up and phone-verification pages. */
export function AuthShell({ subtitle, children, footer }: { subtitle: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-ex-bg px-4">
      <div className="w-full max-w-sm rounded-md border border-ex-border bg-ex-panel p-6 shadow-xl shadow-black/60">
        <div className="mb-6 text-center">
          <div className="text-price font-bold tracking-tight text-ex-text">ZRS</div>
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
