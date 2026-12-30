// Better Auth session state for the terminal. Account lifecycle on the backend:
// sign-up → phone OTP → ACTIVE (see elysia-backend identity module). Logic from app/src/store/auth.ts.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { authClient } from "./api/authClient";
import { ApiError, setAuthProblemHandler } from "./api/client";
import { resetPaperAccount } from "./api/paper";
import { closeMarketSocket } from "./api/socket";
import { readSessionResult, SESSION_RETRY_DELAYS_MS, type SessionCheck } from "./session-check";

export { humanizeApiError } from "./api/client";

export type AccountStatus = "PENDING_PHONE_VERIFICATION" | "ACTIVE" | "SUSPENDED" | "DELETED";

export interface AuthUser {
  id: string;
  email: string;
  name: string | null;
  status: AccountStatus;
  /** ADMIN sees the admin panel; the server checks it on every request. */
  role: "USER" | "ADMIN";
  phoneNumber: string | null;
}

type SessionUser = {
  id: string;
  email: string;
  name?: string | null;
  status?: AccountStatus | null;
  role?: string | null;
  phoneNumber?: string | null;
};

interface AuthState {
  user: AuthUser | null;
  /** The signed-in session; a new sign-in gets a new id (the AI chat starts fresh on each one). */
  sessionId: string | null;
  ready: boolean;
  /** `rememberMe: false` makes the session cookie end with the browser session. */
  login: (email: string, password: string, rememberMe?: boolean) => Promise<AuthUser | null>;
  signup: (name: string, email: string, password: string) => Promise<AuthUser | null>;
  sendOtp: (phoneNumber: string) => Promise<void>;
  verifyOtp: (phoneNumber: string, code: string) => Promise<AuthUser | null>;
  logout: () => Promise<void>;
  refresh: () => Promise<AuthUser | null>;
}

const AuthContext = createContext<AuthState | null>(null);

function fromSession(u: SessionUser): AuthUser {
  return {
    id: u.id,
    email: u.email,
    name: u.name?.trim() || null,
    status: u.status ?? "PENDING_PHONE_VERIFICATION",
    role: u.role === "ADMIN" ? "ADMIN" : "USER",
    phoneNumber: u.phoneNumber ?? null,
  };
}

/** Better Auth client calls return `{ data, error }`; turn the error into an ApiError. */
function unwrap<T>(result: { data: T | null; error: { status: number; message?: string; code?: string } | null }): T {
  if (result.error) {
    throw new ApiError(result.error.status, result.error.message || "Request failed", result.error.code);
  }
  return result.data as T;
}

export function displayName(user: Pick<AuthUser, "name" | "email">) {
  return user.name || user.email.split("@")[0];
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  /** The user as last known, for a session check that gets no answer. */
  const known = useRef<AuthUser | null>(null);

  const refresh = useCallback(async () => {
    const apply = (next: AuthUser | null, id: string | null) => {
      known.current = next;
      setUser(next);
      setSessionId(id);
      setReady(true);
      return next;
    };
    for (let attempt = 0; ; attempt++) {
      let seen: SessionCheck<SessionUser>;
      try {
        seen = readSessionResult((await authClient.getSession()) as Parameters<typeof readSessionResult<SessionUser>>[0]);
      } catch {
        seen = { state: "unknown" };
      }
      if (seen.state === "signed-in") return apply(fromSession(seen.user), seen.sessionId);
      if (seen.state === "signed-out") return apply(null, null);
      // No answer (rate limit, server trouble, no network). Someone already signed in stays signed
      // in; on the first check of a visit, ask again a few times before showing the login page.
      if (known.current) {
        setReady(true);
        return known.current;
      }
      const wait = SESSION_RETRY_DELAYS_MS[attempt];
      if (wait === undefined) return apply(null, null);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }, []);

  useEffect(() => {
    void refresh();
    // A 401 or PHONE_VERIFICATION_REQUIRED from any API call re-reads the session; the route
    // guards then send the user to /login or /verify-phone.
    setAuthProblemHandler(() => void refresh());
    return () => setAuthProblemHandler(undefined);
  }, [refresh]);

  const login = useCallback(
    async (email: string, password: string, rememberMe = true) => {
      unwrap(await authClient.signIn.email({ email: email.trim(), password, rememberMe }));
      return refresh();
    },
    [refresh],
  );

  const signup = useCallback(
    async (name: string, email: string, password: string) => {
      unwrap(await authClient.signUp.email({ name: name.trim(), email: email.trim(), password }));
      return refresh();
    },
    [refresh],
  );

  const sendOtp = useCallback(async (phoneNumber: string) => {
    unwrap(await authClient.phoneNumber.sendOtp({ phoneNumber }));
  }, []);

  const verifyOtp = useCallback(
    async (phoneNumber: string, code: string) => {
      unwrap(await authClient.phoneNumber.verify({ phoneNumber, code }));
      return refresh();
    },
    [refresh],
  );

  const logout = useCallback(async () => {
    try {
      await authClient.signOut();
    } finally {
      closeMarketSocket();
      resetPaperAccount();
      known.current = null;
      setUser(null);
      setSessionId(null);
    }
  }, []);

  const value = useMemo(
    () => ({ user, sessionId, ready, login, signup, sendOtp, verifyOtp, logout, refresh }),
    [user, sessionId, ready, login, signup, sendOtp, verifyOtp, logout, refresh],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}

/** Where a user in this state belongs, or null when they may use the terminal. */
export function authRedirect(user: AuthUser | null): string | null {
  if (!user) return "/login";
  if (user.status === "PENDING_PHONE_VERIFICATION") return "/verify-phone";
  return null;
}
