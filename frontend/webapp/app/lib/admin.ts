// Pure helpers for the admin panel: a generated password, and audit entries in words.
import type { AccountStatus } from "./auth";
import type { AuditEntry } from "./api/admin";

export const STATUS_NAME: Record<AccountStatus, string> = {
  ACTIVE: "Active",
  PENDING_PHONE_VERIFICATION: "Pending",
  SUSPENDED: "Suspended",
  DELETED: "Deleted",
};

/** 64 characters (so a byte maps evenly), without the look-alikes 0 O 1 l I. */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_@#%+=";

export function generatePassword(length = 16): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) => ALPHABET[byte % 64]).join("");
}

/** What was done, without who did it, to whom or when. */
export function describeAudit({ action, details }: Pick<AuditEntry, "action" | "details">): string {
  const ended = details.sessionsEnded ? `, ${details.sessionsEnded} ${details.sessionsEnded === 1 ? "session" : "sessions"} ended` : "";
  switch (action) {
    case "user.create":
      return details.role === "ADMIN" ? "Created as an administrator" : "Created";
    case "user.password":
      return `Password changed${ended}`;
    case "user.status":
      if (details.to === "SUSPENDED") return `Suspended${ended}`;
      return details.from === "SUSPENDED" ? "Reinstated" : "Activated without phone verification";
    case "user.role":
      return details.to === "ADMIN" ? "Made an administrator" : "Administrator role removed";
    case "user.sign_out":
      return `Signed out everywhere${ended}`;
    case "user.delete":
      return "Deleted";
    default:
      return action;
  }
}
