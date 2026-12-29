import { useState, type FormEvent } from "react";
import { Logo } from "../components/Logo";
import { Link, Navigate } from "react-router";
import type { Route } from "./+types/login";
import { AuthCheckbox, AuthDivider, AuthError, AuthField, AuthLoading, AuthSubmit, GoogleButton } from "../components/AuthShell";
import { ApiError } from "../lib/api/client";
import { authRedirect, humanizeApiError, useAuth } from "../lib/auth";
import "./login.css";

export function meta({}: Route.MetaArgs) {
  return [
    { title: "Sign in — TradingGurukul" },
    { name: "description", content: "Sign in to TradingGurukul" },
  ];
}

export default function LoginPage() {
  const { user, ready, login, logout } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  if (!ready) return <AuthLoading />;
  if (user && (user.status === "ACTIVE" || user.status === "PENDING_PHONE_VERIFICATION")) {
    return <Navigate to={authRedirect(user) ?? "/home"} replace />;
  }

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setPending(true);
    try {
      const next = await login(email, password, remember);
      if (next && next.status !== "ACTIVE" && next.status !== "PENDING_PHONE_VERIFICATION") {
        await logout();
        setError("This account is disabled.");
      }
    } catch (err) {
      // A 401 here is a wrong email or password, not an expired session ("Please log in again").
      setError(err instanceof ApiError && err.status === 401 ? "That email or password isn't right. Check them and try again." : humanizeApiError(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <main className="au-root login">
      <div className="login-art">
        <a href="/" className="login-brand"><Logo title="" />TradingGurukul</a>
        <div className="login-intro">
          <h2>Your trading workspace</h2>
          <p>Follow the markets and practice trading<br />without risking real money.</p>
          <ul>
            <li>
              <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 3v4m0 9v5M2 7h6v9H2zM17 2v3m0 8v6M14 5h6v8h-6z" /></svg>
              Live market charts
            </li>
            <li>
              <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 7h18v13H3zM8 7V4h8v3M3 12h18m-9-1v3" /></svg>
              Paper trading portfolio
            </li>
            <li>
              <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M10 4Q10 13 2 13Q10 13 10 22Q10 13 18 13Q10 13 10 4ZM19 2v6m-3-3h6" /></svg>
              AI copilot
            </li>
          </ul>
        </div>
      </div>
      <div className="login-form">
        <h1>Welcome back</h1>
        <p>Sign in to your TradingGurukul account.</p>
        <GoogleButton label="Continue with Google" />
        <AuthDivider label="or" />
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <AuthField
            label="Email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
          <AuthField
            label="Password"
            type="password"
            autoComplete="current-password"
            placeholder="Your password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <AuthCheckbox label="Keep me signed in on this device" checked={remember} onChange={setRemember} />
          <AuthError message={error} />
          <AuthSubmit pending={pending} label="Sign in" pendingLabel="Signing in…" />
        </form>
        <p>Don’t have an account? <Link to="/signup" replace>Create account</Link></p>
        <small className="login-disclaimer">Paper trading only · No real money at risk</small>
      </div>
    </main>
  );
}
