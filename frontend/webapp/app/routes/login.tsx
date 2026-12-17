import { useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import type { Route } from "./+types/login";
import { AuthCheckbox, AuthDivider, AuthError, AuthField, AuthLoading, AuthShell, AuthSubmit, GoogleButton } from "../components/AuthShell";
import { ApiError } from "../lib/api/client";
import { authRedirect, humanizeApiError, useAuth } from "../lib/auth";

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
    <AuthShell
      tab="login"
      title={
        <>
          Welcome <em>back</em>
        </>
      }
      subtitle="Your AI copilot, live charts and paper portfolio are right where you left them."
    >
      <GoogleButton label="Continue with Google" />
      <AuthDivider />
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
    </AuthShell>
  );
}
