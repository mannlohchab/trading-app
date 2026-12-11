import { useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";
import type { Route } from "./+types/login";
import { AuthError, AuthField, AuthLoading, AuthShell, AuthSubmit, EnterTerminal, authLinkClass } from "../components/AuthShell";
import { authRedirect, humanizeApiError, useAuth } from "../lib/auth";

export function meta({}: Route.MetaArgs) {
  return [
    { title: "Log In — TradingGurukul" },
    { name: "description", content: "Log in to TradingGurukul" },
  ];
}

export default function LoginPage() {
  const { user, ready, login, logout } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  if (!ready) return <AuthLoading />;
  if (user && (user.status === "ACTIVE" || user.status === "PENDING_PHONE_VERIFICATION")) {
    const to = authRedirect(user);
    return to ? <Navigate to={to} replace /> : <EnterTerminal />;
  }

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setPending(true);
    try {
      const next = await login(email, password);
      if (next && next.status !== "ACTIVE" && next.status !== "PENDING_PHONE_VERIFICATION") {
        await logout();
        setError("This account is disabled.");
      }
    } catch (err) {
      setError(humanizeApiError(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <AuthShell
      title="Welcome back"
      subtitle="Log in to pick up your charts, paper trades and backtesting sessions where you left them."
      footer={
        <>
          No account?{" "}
          <Link to="/signup" className={authLinkClass}>
            Sign up
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-4">
        <AuthField label="Your email" type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <AuthField
          label="Password"
          type="password"
          autoComplete="current-password"
          placeholder="Your password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        <AuthError message={error} />
        <AuthSubmit pending={pending} label="Log In" pendingLabel="Logging in…" />
      </form>
    </AuthShell>
  );
}
