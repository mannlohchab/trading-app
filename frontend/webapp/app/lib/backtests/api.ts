// Manual backtesting (replay) sessions saved by the terminal: /api/v1/terminal/replay.
import { apiFetch } from "../api/client";
import type { ReplaySession, ReplayTrade } from "./stats";

const BASE = "/api/v1/terminal/replay";

export const listSessions = () => apiFetch<ReplaySession[]>(`${BASE}/sessions`);
export const getSession = (id: string) => apiFetch<ReplaySession>(`${BASE}/sessions/${id}`);
export const listSessionTrades = (id: string) => apiFetch<ReplayTrade[]>(`${BASE}/sessions/${id}/trades`);

/** Reopens a session on the terminal's charts. */
export const openInTerminal = (id: string) => `/terminal/?session=${encodeURIComponent(id)}`;
