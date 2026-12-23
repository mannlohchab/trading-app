// What the buttons on a session do, shared by the dashboard rows and the session page.
import { createSession, deleteSession, openInTerminal, reviewInTerminal, startSession } from "../../lib/backtests/api";
import type { ReplaySession } from "../../lib/backtests/stats";

/** Start a new session, continue a running one, or replay a finished one (read-only). */
export async function playSession(s: ReplaySession) {
  if (s.phase === "ready") await startSession(s.id);
  window.location.href = s.phase === "finished" ? reviewInTerminal(s.id) : openInTerminal(s.id);
}

/** A separate session with the same setup (Re-attempt is the linked version). */
export const duplicateSession = (s: ReplaySession) =>
  createSession({
    name: `${s.name.slice(0, 93)} (copy)`,
    mode: s.mode,
    currency: s.currency,
    starting_balance: s.starting_balance,
    range_start: s.range_start,
    range_end: s.range_end,
    symbols: s.symbols,
    costs: s.costs ?? {},
    risk: s.risk ?? {},
    prop_rules: s.prop_rules ?? null,
  });

/** Asks first; false when the person backs out. */
export async function confirmDelete(s: ReplaySession) {
  if (!window.confirm(`Delete "${s.name}"? Its trades and time are removed from your dashboard and analytics too. This cannot be undone.`)) return false;
  await deleteSession(s.id);
  return true;
}
