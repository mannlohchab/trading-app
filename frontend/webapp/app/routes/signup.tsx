import { useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import type { Route } from "./+types/signup";
import { AuthDivider, AuthError, AuthField, AuthLoading, AuthShell, AuthSubmit, GoogleButton } from "../components/AuthShell";
import { authRedirect, humanizeApiError, useAuth } from "../lib/auth";

export function meta({}: Route.MetaArgs) {
  return [
    { title: "Create your account — TradingGurukul" },
    { name: "description", content: "Create a TradingGurukul account" },
  ];
}

export default function SignupPage() {
  const { user, ready, signup } = useAuth();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  if (!ready) return <AuthLoading />;
  // Sign-up signs the user in; new accounts go on to verify a phone number.
  if (user) return <Navigate to={authRedirect(user) ?? "/home"} replace />;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError("Password must be at least 8 characters");
      return;
    }
    setPending(true);
    try {
      await signup(name, email, password);
    } catch (err) {
      setError(humanizeApiError(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <AuthShell
      tab="signup"
      title={
        <>
          Create your <em>account</em>
        </>
      }
      subtitle="Start paper trading with your AI copilot. No real money is ever at risk."
    >
      <GoogleButton label="Sign up with Google" />
      <AuthDivider />
      <form onSubmit={onSubmit} className="flex flex-col gap-4">
        <AuthField label="Name" autoComplete="name" placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required />
        <AuthField label="Email" type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <AuthField
          label="Password"
          type="password"
          autoComplete="new-password"
          placeholder="At least 8 characters"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          minLength={8}
          required
        />
        <AuthError message={error} />
        <AuthSubmit pending={pending} label="Create account" pendingLabel="Creating your account…" />
      </form>
    </AuthShell>
  );
}
