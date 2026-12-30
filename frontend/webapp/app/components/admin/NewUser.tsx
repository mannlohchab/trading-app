// Create an account: it can sign in at once with this email and password, no phone code needed.
import { useState, type FormEvent } from "react";
import { createUser, type Role } from "../../lib/api/admin";
import { ApiError, humanizeApiError } from "../../lib/api/client";
import { Button } from "../ui/Button";
import { Credentials, Field, PasswordField } from "./fields";

export function NewUser({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [form, setForm] = useState({ name: "", email: "", password: "", role: "USER" as Role });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message?: string; fields: Record<string, string> }>({ fields: {} });
  const [created, setCreated] = useState<string>();
  const set = (change: Partial<typeof form>) => setForm((f) => ({ ...f, ...change }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError({ fields: {} });
    try {
      const { user } = await createUser(form);
      setCreated(user.email ?? form.email);
      onCreated();
    } catch (err) {
      const fields = (err instanceof ApiError && err.fields) || {};
      setError({ fields, message: Object.keys(fields).length ? undefined : humanizeApiError(err) });
    } finally {
      setBusy(false);
    }
  };

  if (created) {
    return (
      <div className="space-y-4 p-5">
        <h2 className="text-control font-semibold text-ex-text">{form.name.trim()} can sign in now</h2>
        <Credentials email={created} password={form.password}>
          <Button onClick={onClose}>Done</Button>
        </Credentials>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4 p-5">
      <h2 className="text-control font-semibold text-ex-text">New user</h2>
      <Field label="Name" value={form.name} onChange={(e) => set({ name: e.target.value })} error={error.fields.name} maxLength={100} required autoComplete="off" data-autofocus />
      <Field label="Email" type="email" value={form.email} onChange={(e) => set({ email: e.target.value })} error={error.fields.email} required autoComplete="off" />
      <PasswordField value={form.password} onChange={(password) => set({ password })} error={error.fields.password} />
      <label className="flex items-start gap-2 text-body text-ex-text">
        <input type="checkbox" className="mt-0.5 size-4 accent-ex-accent" checked={form.role === "ADMIN"} onChange={(e) => set({ role: e.target.checked ? "ADMIN" : "USER" })} />
        <span>
          Administrator
          <span className="block text-label text-ex-muted">Can open this panel and manage every account.</span>
        </span>
      </label>
      {error.message && (
        <p role="alert" className="text-body text-ex-down">
          {error.message}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "Creating…" : "Create user"}
        </Button>
      </div>
    </form>
  );
}
