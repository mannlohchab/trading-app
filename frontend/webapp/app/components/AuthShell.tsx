import { Logo } from "./Logo";
import { useEffect, useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Link } from "react-router";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@fontsource-variable/newsreader/wght-italic.css";
import "./auth/auth.css";
import { authClient } from "../lib/api/authClient";
import { readLandingTheme, themeVars } from "./auth/landing-theme";
import { ParticleField } from "./bg/ParticleField";
import { Showcase } from "./auth/Showcase";

/**
 * Sign-in frame (log in, sign up, phone verification), dressed as the landing site: its ink
 * background and particle terrain, its type (Mona Sans, Geist, Newsreader italics) and the accent
 * theme the visitor picked there. The form sits on the left; on wide screens a panel on the right
 * shows what TradingGurukul does.
 */
export function AuthShell({
  title,
  subtitle,
  children,
  footer,
  tab,
}: {
  title: ReactNode;
  subtitle: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** Shows the "Sign in / Create account" switch with this side selected. */
  tab?: "login" | "signup";
}) {
  const [theme] = useState(readLandingTheme);

  return (
    <div className="au au-root" style={themeVars(theme)}>
      <ParticleField scene="terrain" colors={theme} className="au__bg" />
      <div className="au__veil" aria-hidden />

      <div className="au__side">
        <header className="au__top au-fade">
          <a href="/" className="au__brand" aria-label="TradingGurukul home">
            <Logo title="" />
            <span>
              TradingGurukul<b>.</b>
            </span>
          </a>
        </header>

        <main className="au__main">
          <div className="au__form-col">
            {tab && (
              <nav className="au__tabs au-rise" aria-label="Sign in or create an account">
                <Link to="/login" replace className="au__tab" aria-current={tab === "login" ? "page" : undefined}>
                  Sign in
                </Link>
                <Link to="/signup" replace className="au__tab" aria-current={tab === "signup" ? "page" : undefined}>
                  Create account
                </Link>
              </nav>
            )}
            <h1 className="au__title">
              <span className="au__title-in">{title}</span>
            </h1>
            <p className="au__sub au-rise" style={{ "--d": "160ms" } as React.CSSProperties}>
              {subtitle}
            </p>
            <div className="au__body au-rise" style={{ "--d": "240ms" } as React.CSSProperties}>
              {children}
            </div>
            {footer && (
              <p className="au__foot au-rise" style={{ "--d": "320ms" } as React.CSSProperties}>
                {footer}
              </p>
            )}
          </div>
        </main>

        <footer className="au__legal au-fade">
          <span>© {new Date().getFullYear()} TradingGurukul</span>
          <span>Paper trading only · No real money at risk</span>
        </footer>
      </div>

      <Showcase />
    </div>
  );
}

function EyeIcon({ off }: { off: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
      {off && <path d="M4 4l16 16" />}
    </svg>
  );
}

export function AuthField({ label, type, id, ...input }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  const [shown, setShown] = useState(false);
  const autoId = useId();
  const inputId = id ?? autoId;
  const password = type === "password";
  return (
    <div className="au__field">
      <label htmlFor={inputId} className="au__label">
        {label}
      </label>
      <div className="au__input-wrap">
        <input {...input} id={inputId} type={password && shown ? "text" : type} className={`au__input ${password ? "au__input--pw" : ""}`} />
        {password && (
          <button
            type="button"
            onClick={() => setShown((v) => !v)}
            aria-label={shown ? "Hide password" : "Show password"}
            aria-controls={inputId}
            aria-pressed={shown}
            className="au__eye"
          >
            <EyeIcon off={shown} />
          </button>
        )}
      </div>
    </div>
  );
}

export function AuthCheckbox({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="au__check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

export function AuthError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p className="au__error error-shake" role="alert">
      {message}
    </p>
  );
}

export function AuthSubmit({ pending, label, pendingLabel }: { pending: boolean; label: string; pendingLabel: string }) {
  return (
    <button type="submit" disabled={pending} className="au__btn au__btn--solid">
      {pending && <span aria-hidden className="au__spin" />}
      {pending ? pendingLabel : label}
    </button>
  );
}

export function AuthLoading() {
  const [theme] = useState(readLandingTheme);
  return (
    <div role="status" className="au-root au-loading" style={themeVars(theme)}>
      <Logo title="" className="au-loading__logo" />
      <span className="au-loading__bar" aria-hidden />
      <span className="sr-only">Loading…</span>
    </div>
  );
}

/** "or with email" between the social button and the email form. */
export function AuthDivider({ label = "or with email" }: { label?: string }) {
  return <div className="au__or">{label}</div>;
}

/** Which social sign-ins the backend has keys for (GET /api/v1/auth-providers). */
function useSocialProviders(): { google: boolean } | null {
  const [providers, setProviders] = useState<{ google: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    fetch("/api/v1/auth-providers", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : { google: false }))
      .then((p) => live && setProviders({ google: !!p?.google }))
      .catch(() => live && setProviders({ google: false }));
    return () => {
      live = false;
    };
  }, []);
  return providers;
}

export function GoogleButton({ label = "Continue with Google" }: { label?: string }) {
  const providers = useSocialProviders();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const available = providers?.google === true;

  return (
    <div>
      <button
        type="button"
        disabled={!available || pending}
        title={providers && !available ? "Google sign-in isn't set up on this server yet" : undefined}
        onClick={async () => {
          setError(null);
          setPending(true);
          const { error: err } = await authClient.signIn.social({ provider: "google", callbackURL: `${window.location.origin}/home` });
          if (err) {
            setError(err.message || "Google sign-in failed. Try again.");
            setPending(false);
          }
        }}
        className="au__btn au__btn--ghost"
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
          <path fill="#4285F4" d="M23.5 12.27c0-.85-.08-1.66-.22-2.45H12v4.64h6.45a5.52 5.52 0 0 1-2.4 3.62v3h3.87c2.27-2.09 3.58-5.17 3.58-8.81Z" />
          <path fill="#34A853" d="M12 24c3.24 0 5.96-1.07 7.94-2.91l-3.87-3c-1.07.72-2.45 1.15-4.07 1.15-3.13 0-5.78-2.11-6.73-4.95H1.27v3.1A12 12 0 0 0 12 24Z" />
          <path fill="#FBBC05" d="M5.27 14.29a7.2 7.2 0 0 1 0-4.58v-3.1H1.27a12 12 0 0 0 0 10.78l4-3.1Z" />
          <path fill="#EA4335" d="M12 4.77c1.76 0 3.34.6 4.59 1.8l3.43-3.43A11.5 11.5 0 0 0 12 0 12 12 0 0 0 1.27 6.61l4 3.1C6.22 6.88 8.87 4.77 12 4.77Z" />
        </svg>
        {pending ? "Opening Google…" : label}
      </button>
      {providers && !available && <p className="au__hint">Google sign-in isn't set up on this server yet.</p>}
      {error && (
        <p className="au__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
