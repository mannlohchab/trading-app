import { useEffect, useState, type InputHTMLAttributes, type ReactNode } from "react";

/**
 * Split card used by the login, sign-up and phone-verification pages: a warm gradient panel with the
 * brand and a tagline on the left (hidden on small screens), the form on the right.
 */
export function AuthShell({ title, subtitle, children, footer }: { title?: string; subtitle: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="auth-page flex min-h-dvh items-center justify-center px-4 py-8" style={{ colorScheme: "light" }}>
      <div className="grid w-full max-w-[920px] overflow-hidden rounded-[22px] bg-white p-2 shadow-[0_24px_60px_-20px_rgba(15,15,20,0.25)] md:grid-cols-[1fr_1.08fr]">
        <aside className="auth-glow relative hidden min-h-[540px] flex-col justify-between overflow-hidden rounded-[16px] p-7 md:flex">
          <Brand />
          <div className="relative">
            <p className="text-body text-[#3d2a22]/80">Trade with a clear head</p>
            <p className="mt-3 max-w-[300px] text-[27px] leading-[1.22] font-medium tracking-tight text-[#1c1210]">
              Practise, backtest and analyse every trade in one place.
            </p>
          </div>
        </aside>
        <main className="flex flex-col justify-center px-6 py-10 sm:px-12 md:px-14">
          <div className="mb-8 md:hidden">
            <Brand />
          </div>
          <Spark />
          {title && <h1 className="mt-4 text-[30px] leading-[1.15] font-semibold tracking-tight text-[#0d0d12]">{title}</h1>}
          <p className="mt-2 max-w-[340px] text-body text-[#8a8a94]">{subtitle}</p>
          <div className="mt-7">{children}</div>
          {footer && <p className="mt-8 text-center text-body text-[#8a8a94]">{footer}</p>}
        </main>
      </div>
    </div>
  );
}

function Brand() {
  return (
    <div className="relative flex items-center gap-2 text-control font-semibold tracking-tight text-[#14100e]">
      <img src="/img/icon.png" alt="" width={24} height={24} className="rounded-md" />
      TradingGurukul
    </div>
  );
}

/** The orange asterisk above the heading. */
function Spark() {
  return (
    <svg aria-hidden width="30" height="30" viewBox="0 0 30 30" fill="none" stroke="#f0743e" strokeWidth="3.2" strokeLinecap="round">
      <path d="M15 3v24M4.6 9l20.8 12M4.6 21 25.4 9" />
    </svg>
  );
}

/** Footer link in the accent colour (e.g. "Sign up"). */
export const authLinkClass = "font-medium text-[#e8662f] hover:text-[#c9521f]";

export function AuthField({ label, type, ...input }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  const [shown, setShown] = useState(false);
  const isPassword = type === "password";
  return (
    <label className="flex flex-col gap-2 text-body font-medium text-[#1b1b22]">
      {label}
      <span className="relative flex">
        <input
          {...input}
          type={isPassword && shown ? "text" : type}
          className="h-11 w-full rounded-lg border border-[#e6e6ea] bg-white px-3.5 text-control text-[#14141a] outline-none transition-colors placeholder:text-[#b4b4bc] focus:border-[#f0743e] focus:ring-3 focus:ring-[#f0743e]/15 focus-visible:outline-none"
          style={isPassword ? { paddingRight: 44 } : undefined}
        />
        {isPassword && (
          <button
            type="button"
            onClick={() => setShown((v) => !v)}
            aria-label={shown ? "Hide password" : "Show password"}
            className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-[#9a9aa3] hover:text-[#14141a]"
          >
            <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
              <circle cx="12" cy="12" r="3" />
              {shown && <path d="M4 4l16 16" />}
            </svg>
          </button>
        )}
      </span>
    </label>
  );
}

export function AuthError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p className="rounded-lg bg-[#fdecec] px-3 py-2 text-body text-[#c42b2b]" role="alert">
      {message}
    </p>
  );
}

export function AuthSubmit({ pending, label, pendingLabel }: { pending: boolean; label: string; pendingLabel: string }) {
  return (
    <button
      type="submit"
      disabled={pending}
      className="mt-3 h-11 rounded-lg bg-[#0d0d12] px-3 text-control font-medium text-white shadow-[0_10px_24px_-8px_rgba(13,13,18,0.55)] transition-colors hover:bg-[#26262e] disabled:opacity-60"
    >
      {pending ? pendingLabel : label}
    </button>
  );
}

export function AuthLoading() {
  return (
    <div role="status" className="auth-page flex min-h-dvh items-center justify-center gap-2 text-control text-[#8a8a94]">
      <span aria-hidden className="size-4 animate-spin rounded-full border-2 border-[#e6e6ea] border-t-[#f0743e]" />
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
    <AuthShell title="Something went wrong" subtitle="We could not open the terminal">
      <p className="text-body text-[#8a8a94]">
        Your session could not be confirmed by the terminal. Reload the page, or log out and sign in again.
      </p>
      <button
        type="button"
        onClick={() => {
          sessionStorage.removeItem(HOPS_KEY);
          window.location.reload();
        }}
        className="mt-6 h-11 w-full rounded-lg bg-[#0d0d12] px-3 text-control font-medium text-white hover:bg-[#26262e]"
      >
        Try again
      </button>
    </AuthShell>
  );
}
