import { expect, test } from "bun:test";
import { describeAudit, generatePassword } from "../../app/lib/admin";

test("generated passwords are long, varied and free of look-alikes", () => {
  const made = Array.from({ length: 200 }, () => generatePassword());
  expect(new Set(made).size).toBe(200);
  for (const p of made) expect(p).toMatch(/^[^0O1lI\s]{16}$/);
  expect(made.join("")).not.toContain("undefined");
});

test("audit entries read as sentences", () => {
  expect(describeAudit({ action: "user.password", details: { sessionsEnded: 1 } })).toBe("Password changed, 1 session ended");
  expect(describeAudit({ action: "user.status", details: { from: "SUSPENDED", to: "ACTIVE" } })).toBe("Reinstated");
  expect(describeAudit({ action: "user.status", details: { from: "PENDING_PHONE_VERIFICATION", to: "ACTIVE" } })).toBe("Activated without phone verification");
});
