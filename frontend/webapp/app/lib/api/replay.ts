// Replay sessions on elysia-backend (`/api/v1/replay`): manual backtesting sessions, their saved
// progress and their closed trades. The simulation itself runs in the browser (lib/replay).
import type { ClosedTrade, EngineState } from "../replay/engine";
import type { Interval } from "../types";
import { apiFetch } from "./client";

export interface ReplaySummary {
  trades: number;
  wins: number;
  losses: number;
  netPnl: number;
}

export interface ReplaySession {
  id: string;
  name: string;
  exchange: string;
  symbol: string;
  timeframe: Interval;
  currency: string;
  startingBalance: number;
  balance: number;
  startTime: number;
  cursorTime: number;
  state: EngineState;
  summary: ReplaySummary;
  createdAt: string;
  updatedAt: string;
}

/** A closed trade as stored: the engine's trade plus its journal fields. */
export interface ReplayTrade extends ClosedTrade {
  /** Server id; missing until the save that stores the trade has answered. */
  id?: string;
  notes: string;
  tags: string[];
}

export interface ReplayProgress {
  cursorTime: number;
  state: EngineState;
  timeframe?: Interval;
}

const BASE = "/api/v1/replay";

export async function listSessions(signal?: AbortSignal): Promise<ReplaySession[]> {
  return (await apiFetch<{ sessions: ReplaySession[] }>(`${BASE}/sessions`, { signal })).sessions;
}

export function createSession(input: {
  name: string;
  exchange: string;
  symbol: string;
  timeframe: Interval;
  currency: string;
  startingBalance: number;
  startTime: number;
}): Promise<ReplaySession> {
  return apiFetch(`${BASE}/sessions`, { method: "POST", body: input });
}

export function getSession(id: string, signal?: AbortSignal): Promise<{ session: ReplaySession; trades: ReplayTrade[] }> {
  return apiFetch(`${BASE}/sessions/${id}`, { signal });
}

export function renameSession(id: string, name: string): Promise<ReplaySession> {
  return apiFetch(`${BASE}/sessions/${id}`, { method: "PATCH", body: { name } });
}

export function saveProgress(id: string, progress: ReplayProgress, options: { keepalive?: boolean } = {}): Promise<ReplaySession> {
  return apiFetch(`${BASE}/sessions/${id}`, { method: "PATCH", body: { progress }, keepalive: options.keepalive });
}

export function deleteSession(id: string): Promise<void> {
  return apiFetch(`${BASE}/sessions/${id}`, { method: "DELETE" });
}

/** Stores closed trades with the progress they produced. Trades already stored are skipped by the server. */
export function saveTrades(id: string, trades: ClosedTrade[], progress: ReplayProgress): Promise<{ session: ReplaySession; trades: ReplayTrade[] }> {
  return apiFetch(`${BASE}/sessions/${id}/trades`, { method: "POST", body: { trades, progress } });
}

export function updateTradeJournal(id: string, tradeId: string, patch: { notes?: string; tags?: string[] }): Promise<ReplayTrade> {
  return apiFetch(`${BASE}/sessions/${id}/trades/${tradeId}`, { method: "PATCH", body: patch });
}

export function resetSession(id: string, options: { startTime?: number; startingBalance?: number } = {}): Promise<ReplaySession> {
  return apiFetch(`${BASE}/sessions/${id}/reset`, { method: "POST", body: options });
}
