import type { InputHTMLAttributes, ReactNode } from "react";

function Logo({ dark = false }: { dark?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex size-8 items-center justify-center rounded-lg bg-ex-accent text-[15px] font-bold text-black shadow-sm">
        Z
      </span>
      <span className={`text-[18px] font-semibold tracking-tight ${dark ? "text-white" : "text-slate-900"}`}>
        ZRS Exchange
      </span>
    </div>
  );
}

/** Decorative mini-terminal shown on the brand panel. */
function TerminalPreview() {
  const bars = [38, 52, 44, 60, 48, 66, 58, 74, 62, 80, 70, 88];
  const rows = [
    ["BTC/USDT", "67,214.50", "+2.41%", true],
    ["ETH/USDT", "3,482.10", "+1.07%", true],
    ["SOL/USDT", "162.88", "-0.62%", false],
  ] as const;
  return (
    <div className="w-full max-w-[460px] overflow-hidden rounded-xl border border-white/10 bg-[#0b0d12]/80 shadow-2xl backdrop-blur">
      <div className="flex items-center gap-1.5 border-b border-white/10 px-4 py-3">
        <span className="size-2.5 rounded-full bg-white/15" />
        <span className="size-2.5 rounded-full bg-white/15" />
        <span className="size-2.5 rounded-full bg-white/15" />
        <span className="ml-3 text-[11px] text-white/40">BTC/USDT · 1h</span>
      </div>
      <div className="flex h-40 items-end gap-2 px-4 pt-4">
        {bars.map((h, i) => (
          <div
            key={i}
            style={{ height: `${h}%` }}
            className={`flex-1 rounded-sm ${i % 4 === 3 ? "bg-ex-down/80" : "bg-ex-up/80"}`}
          />
        ))}
      </div>
      <div className="mt-4 divide-y divide-white/5 border-t border-white/10">
        {rows.map(([sym, px, chg, up]) => (
          <div key={sym} className="flex items-center justify-between px-4 py-2.5 text-[12px]">
            <span className="font-medium text-white/80">{sym}</span>
            <span className="text-white/60">{px}</span>
            <span className={up ? "text-ex-up" : "text-ex-down"}>{chg}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Split-screen layout used by the login, sign-up and phone-verification pages. */
export function AuthShell({
  title = "Welcome back",
  subtitle,
  children,
  footer,
}: {
  title?: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="grid min-h-dvh bg-white text-slate-900 lg:grid-cols-2">
      <div className="flex flex-col px-6 py-8 sm:px-12 lg:px-16">
        <Logo />
        <div className="flex flex-1 items-center justify-center py-10">
          <div className="w-full max-w-[360px]">
            <h1 className="text-[30px] font-semibold tracking-tight text-slate-900">{title}</h1>
            <p className="mt-2 text-[14px] text-slate-500">{subtitle}</p>
            <div className="mt-8">{children}</div>
            {footer && (
              <p className="mt-8 text-center text-[14px] text-slate-500 [&_a]:font-semibold [&_a]:text-violet-700 [&_a]:no-underline hover:[&_a]:text-violet-800">
                {footer}
              </p>
            )}
          </div>
        </div>
        <p className="text-[12px] text-slate-400">© {new Date().getFullYear()} ZRS Exchange · Paper trading only</p>
      </div>

      <div className="relative hidden flex-col justify-between overflow-hidden bg-[#06070b] p-12 lg:flex">
        <div className="pointer-events-none absolute -right-32 -top-32 size-[480px] rounded-full bg-violet-600/25 blur-[120px]" />
        <div className="pointer-events-none absolute -bottom-40 -left-24 size-[420px] rounded-full bg-ex-accent/15 blur-[120px]" />
        <div className="relative">
          <Logo dark />
        </div>
        <div className="relative flex justify-center">
          <TerminalPreview />
        </div>
        <figure className="relative max-w-[460px]">
          <blockquote className="text-[20px] font-medium leading-snug text-white">
            “Practise with live market prices and zero risk. Build the habits before you put real money on the line.”
          </blockquote>
          <figcaption className="mt-3 text-[13px] text-white/50">Trade live Binance prices with paper USDT</figcaption>
        </figure>
      </div>
    </div>
  );
}

export function AuthField({ label, ...input }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="flex flex-col gap-1.5 text-[14px] font-medium text-slate-700">
      {label}
      <input
        {...input}
        className="rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-[15px] font-normal text-slate-900 shadow-xs outline-none placeholder:text-slate-400 focus:border-violet-500 focus:ring-4 focus:ring-violet-500/15"
      />
    </label>
  );
}

export function AuthError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700" role="alert">
      {message}
    </p>
  );
}

export function AuthSubmit({ pending, label, pendingLabel }: { pending: boolean; label: string; pendingLabel: string }) {
  return (
    <button
      type="submit"
      disabled={pending}
      className="mt-2 rounded-lg bg-violet-600 px-4 py-2.5 text-[15px] font-semibold text-white shadow-xs hover:bg-violet-700 focus:outline-none focus:ring-4 focus:ring-violet-500/30 disabled:opacity-60"
    >
      {pending ? pendingLabel : label}
    </button>
  );
}

export function AuthLoading() {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-ex-bg text-[13px] text-ex-muted">
      Loading…
    </div>
  );
}
