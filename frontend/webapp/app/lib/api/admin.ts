// The admin panel's calls (elysia-backend modules/admin). Administrators only.
import type { AccountStatus } from "../auth";
import { apiFetch } from "./client";

export type Role = "USER" | "ADMIN";

export interface AdminUser {
  id: string;
  name: string | null;
  email: string | null;
  username: string | null;
  phoneNumber: string | null;
  phoneVerified: boolean;
  status: AccountStatus;
  role: Role;
  createdAt: string;
  deletedAt: string | null;
  lastSeenAt: string | null;
}

export interface AuditEntry {
  id: string;
  /** Null for a change made from the command line. */
  adminEmail: string | null;
  action: string;
  targetEmail: string | null;
  details: { from?: string; to?: string; role?: string; sessionsEnded?: number };
  createdAt: string;
}

export interface UserDetail {
  user: AdminUser & { activeSessions: number; signInMethods: ("credential" | "google" | "apple")[] };
  audit: AuditEntry[];
}

export interface UserPage {
  total: number;
  limit: number;
  offset: number;
  users: AdminUser[];
}

const BASE = "/api/v1/admin";

export function fetchUsers(filter: { query: string; status: AccountStatus | ""; role: Role | ""; limit: number; offset: number }, signal?: AbortSignal) {
  const params = new URLSearchParams(Object.entries(filter).map(([key, value]) => [key, String(value)]));
  return apiFetch<UserPage>(`${BASE}/users?${params}`, { signal });
}
export const fetchUser = (id: string, signal?: AbortSignal) => apiFetch<UserDetail>(`${BASE}/users/${id}`, { signal });
export const fetchAudit = (signal?: AbortSignal) => apiFetch<{ entries: AuditEntry[] }>(`${BASE}/audit`, { signal });
export const createUser = (body: { name: string; email: string; password: string; role: Role }) => apiFetch<UserDetail>(`${BASE}/users`, { method: "POST", body });
export const changeUser = (id: string, body: { status?: "ACTIVE" | "SUSPENDED"; role?: Role }) => apiFetch<UserDetail>(`${BASE}/users/${id}`, { method: "PATCH", body });
export const setUserPassword = (id: string, password: string) => apiFetch<UserDetail>(`${BASE}/users/${id}/password`, { method: "POST", body: { password } });
export const signOutUser = (id: string) => apiFetch<UserDetail>(`${BASE}/users/${id}/sign-out`, { method: "POST" });
export const deleteUser = (id: string) => apiFetch<UserDetail>(`${BASE}/users/${id}`, { method: "DELETE" });
