// Manual backtesting (replay) sessions: /api/v1/terminal/replay. Created and reviewed here, traded in
// the terminal's replay.
import { apiFetch } from "../api/client";
import type { Coverage, Instrument, SessionBody } from "./session-form";
import type { ReplaySession, ReplayTrade } from "./stats";

const BASE = "/api/v1/terminal/replay";
const S = (id: string) => `${BASE}/sessions/${encodeURIComponent(id)}`;

export const listSessions = () => apiFetch<ReplaySession[]>(`${BASE}/sessions`);
export const getSession = (id: string) => apiFetch<ReplaySession>(S(id));
export const listSessionTrades = (id: string) => apiFetch<ReplayTrade[]>(`${S(id)}/trades`);
export const createSession = (body: SessionBody) => apiFetch<ReplaySession>(`${BASE}/sessions`, { method: "POST", body });
export const deleteSession = (id: string) => apiFetch<{ ok: true }>(S(id), { method: "DELETE" });
/** Marks the session started (idempotent); the terminal then opens it. */
export const startSession = (id: string) => apiFetch<ReplaySession>(`${S(id)}/start`, { method: "POST", body: {} });
/** A fresh, not yet started copy of the session's setup: the next attempt. */
export const reattemptSession = (id: string) => apiFetch<ReplaySession>(`${S(id)}/reattempt`, { method: "POST", body: {} });

/** Terminal instrument search (symbol picker of the new-session form). */
export const searchInstruments = (q: string, signal?: AbortSignal) =>
  apiFetch<Instrument[]>(`/api/v1/terminal/instruments/search?limit=12&q=${encodeURIComponent(q)}`, { signal });
/** Stored history per timeframe for one instrument key (unix seconds). */
export const getCoverage = (key: string) => apiFetch<Coverage>(`/api/v1/terminal/history/coverage?key=${encodeURIComponent(key)}`);

/** Trades the session on the terminal's charts (resumes where it was left). */
export const openInTerminal = (id: string) => `/terminal/?session=${encodeURIComponent(id)}`;
/** Read-only playback of a session's trades on the terminal's charts. */
export const reviewInTerminal = (id: string) => `/terminal/?session=${encodeURIComponent(id)}&review=1`;
