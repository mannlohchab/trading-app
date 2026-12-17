// What a session check tells the app. The server answers "signed in" or "signed out"; anything else
// (a rate limit, a server error, no network) is no answer at all, and must not be read as a sign-out:
// that would throw a signed-in user back to the login page because of a hiccup.

export type SessionCheck<U> =
  | { state: "signed-in"; user: U; sessionId: string | null }
  | { state: "signed-out" }
  /** No answer: keep what is known and ask again. */
  | { state: "unknown" };

type SessionResult<U> = {
  data: { user: U; session?: { id?: string } | null } | null;
  error: { status?: number } | null;
};

/** Reads Better Auth's `getSession()` result. A 200 with no data is how it says "nobody is signed in". */
export function readSessionResult<U>(result: SessionResult<U>): SessionCheck<U> {
  if (result.error) {
    const status = result.error.status ?? 0;
    return status === 401 || status === 403 ? { state: "signed-out" } : { state: "unknown" };
  }
  if (!result.data?.user) return { state: "signed-out" };
  return { state: "signed-in", user: result.data.user, sessionId: result.data.session?.id ?? null };
}

/**
 * How long to wait before asking again when the first check of a visit got no answer. After the last
 * one the app gives up and shows the login page, which is where a signed-out visitor belongs anyway.
 */
export const SESSION_RETRY_DELAYS_MS = [1_000, 2_500, 5_000] as const;
