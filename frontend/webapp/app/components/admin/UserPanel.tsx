// One account: its facts, what an administrator can do to it, and what was done before.
import { useState, type FormEvent, type ReactNode } from "react";
import { describeAudit, STATUS_NAME } from "../../lib/admin";
import { changeUser, deleteUser, fetchUser, setUserPassword, signOutUser, type UserDetail } from "../../lib/api/admin";
import { humanizeApiError } from "../../lib/api/client";
import { useAuth } from "../../lib/auth";
import { Button } from "../ui/Button";
import { EmptyState, Skeleton } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";
import { Credentials, PasswordField } from "./fields";
import { useLoad } from "./use-load";

const METHOD = { credential: "Password", google: "Google", apple: "Apple" };
export const dateTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—");

type Confirm = { title: string; body: string; action: string; danger?: boolean; done: string; run: () => Promise<UserDetail> };

export function UserPanel({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { user: me } = useAuth();
  const { toast } = useToast();
  const { data, error, reload, set } = useLoad((signal) => fetchUser(id, signal), [id]);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>();
  /** The password being typed; undefined while the form is closed. */
  const [password, setPassword] = useState<string>();
  const [saved, setSaved] = useState<string>();

  const run = async (work: () => Promise<UserDetail>, done: string) => {
    setBusy(true);
    try {
      set(await work());
      toast({ tone: "success", title: done });
      onChanged();
      return true;
    } catch (err) {
      toast({ tone: "error", title: "That could not be done", description: humanizeApiError(err) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!data) {
    return error ? (
      <EmptyState tone="error" title="This account could not be loaded" description={error} action={{ label: "Try again", onClick: reload }} />
    ) : (
      <div role="status" aria-label="Loading the account" className="space-y-3 p-5">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="block h-4 w-full" />
        ))}
      </div>
    );
  }

  const { user, audit } = data;
  const name = user.name || user.email || "Unnamed account";
  const mine = me?.id === user.id;
  const admin = user.role === "ADMIN";
  const suspended = user.status === "SUSPENDED";

  const submitPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !password) return;
    if (await run(() => setUserPassword(id, password), "Password changed")) {
      setSaved(password);
      setPassword(undefined);
    }
  };

  return (
    <div className="max-h-[80dvh] space-y-5 overflow-y-auto p-5">
      <header className="flex items-start gap-3">
        <div className="min-w-0 grow">
          <h2 className="truncate text-control font-semibold text-ex-text">{name}</h2>
          <p className="truncate text-body text-ex-muted">{user.email}</p>
        </div>
        <Button size="sm" onClick={onClose}>
          Close
        </Button>
      </header>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        <Fact label="Status">{STATUS_NAME[user.status]}</Fact>
        <Fact label="Role">{admin ? "Administrator" : "User"}</Fact>
        <Fact label="Signs in with">{user.signInMethods.map((m) => METHOD[m]).join(", ") || "—"}</Fact>
        <Fact label="Phone">{user.phoneNumber ? `${user.phoneNumber}${user.phoneVerified ? "" : " (unverified)"}` : "—"}</Fact>
        <Fact label="Joined">{dateTime(user.createdAt)}</Fact>
        <Fact label="Active sessions">{user.activeSessions}</Fact>
      </dl>

      {user.status === "DELETED" ? (
        <p className="text-body text-ex-text-2">Deleted on {dateTime(user.deletedAt)}. A deleted account can't be changed.</p>
      ) : confirm ? (
        <div role="alertdialog" aria-label={confirm.title} className="rounded-lg border border-ex-border-strong p-4">
          <p className="text-body font-medium text-ex-text">{confirm.title}</p>
          <p className="mt-1 text-body text-ex-text-2">{confirm.body}</p>
          <div className="mt-3 flex gap-2">
            <Button
              variant={confirm.danger ? "danger" : "primary"}
              disabled={busy}
              onClick={async () => {
                if (await run(confirm.run, confirm.done)) setConfirm(undefined);
              }}
            >
              {confirm.action}
            </Button>
            <Button disabled={busy} onClick={() => setConfirm(undefined)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : saved ? (
        <Credentials email={user.email ?? ""} password={saved}>
          <Button onClick={() => setSaved(undefined)}>Done</Button>
        </Credentials>
      ) : password !== undefined ? (
        <form onSubmit={submitPassword} className="space-y-3 rounded-lg border border-ex-border-strong p-4">
          <PasswordField value={password} onChange={setPassword} />
          <p className="text-label text-ex-muted">{mine ? "Your other devices will be signed out." : "The user is signed out everywhere and needs the new password to sign in."}</p>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={busy}>
              Save password
            </Button>
            <Button disabled={busy} onClick={() => setPassword(undefined)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="divide-y divide-ex-border rounded-lg border border-ex-border">
          <Control title="Password" note={user.signInMethods.includes("credential") ? "Replace the current password." : "Add a password to this account."}>
            <Button disabled={busy || !user.email} onClick={() => setPassword("")}>
              Set password
            </Button>
          </Control>
          {user.status === "PENDING_PHONE_VERIFICATION" && (
            <Control title="Activation" note="The phone number isn't verified, so the user can't use the app yet.">
              <Button disabled={busy} onClick={() => void run(() => changeUser(id, { status: "ACTIVE" }), `${name} is active`)}>
                Activate anyway
              </Button>
            </Control>
          )}
          <Control title="Sessions" note="End every session. The user can sign in again.">
            <Button
              disabled={busy || user.activeSessions === 0}
              onClick={() =>
                setConfirm({
                  title: `Sign ${name} out everywhere?`,
                  body: mine ? "This is your own account: you'll be signed out here too." : "Every device will have to sign in again.",
                  action: "Sign out everywhere",
                  done: `${name} was signed out`,
                  run: () => signOutUser(id),
                })
              }
            >
              Sign out
            </Button>
          </Control>
          <Control title="Administrator" note={mine ? "You can't change your own role." : admin ? "Can open this panel and manage every account." : "Give access to this panel."}>
            <Button
              disabled={busy || mine}
              onClick={() =>
                setConfirm({
                  title: admin ? `Remove ${name} as an administrator?` : `Make ${name} an administrator?`,
                  body: admin ? "The account loses access to this panel at once." : "Administrators can create, suspend and delete accounts, and set anyone's password.",
                  action: admin ? "Remove administrator" : "Make administrator",
                  done: admin ? `${name} is no longer an administrator` : `${name} is an administrator`,
                  run: () => changeUser(id, { role: admin ? "USER" : "ADMIN" }),
                })
              }
            >
              {admin ? "Remove" : "Make administrator"}
            </Button>
          </Control>
          <Control title="Access" note={mine ? "You can't suspend your own account." : suspended ? "The user can't sign in." : "Block sign-in and keep the data."}>
            {suspended ? (
              <Button disabled={busy} onClick={() => void run(() => changeUser(id, { status: "ACTIVE" }), `${name} was reinstated`)}>
                Reinstate
              </Button>
            ) : (
              <Button
                disabled={busy || mine}
                onClick={() =>
                  setConfirm({
                    title: `Suspend ${name}?`,
                    body: "The user is signed out everywhere and can't sign in until you reinstate the account.",
                    action: "Suspend",
                    danger: true,
                    done: `${name} was suspended`,
                    run: () => changeUser(id, { status: "SUSPENDED" }),
                  })
                }
              >
                Suspend
              </Button>
            )}
          </Control>
          <Control title="Delete account" note={mine ? "You can't delete your own account here." : "Can't be undone from this panel. Suspend instead if unsure."}>
            <Button
              variant="danger"
              disabled={busy || mine}
              onClick={() =>
                setConfirm({
                  title: `Delete ${name}?`,
                  body: "The user is signed out and can never sign in again, and the email can't be used for a new account. This can't be undone here.",
                  action: "Delete account",
                  danger: true,
                  done: `${name} was deleted`,
                  run: () => deleteUser(id),
                })
              }
            >
              Delete
            </Button>
          </Control>
        </div>
      )}

      {audit.length > 0 && (
        <section>
          <h3 className="mb-2 text-label text-ex-muted">History</h3>
          <ul className="space-y-1.5">
            {audit.map((entry) => (
              <li key={entry.id} className="text-body text-ex-text">
                {describeAudit(entry)}
                <span className="text-label text-ex-muted">
                  {" "}
                  · {entry.adminEmail ?? "Command line"} · {dateTime(entry.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-label text-ex-muted">{label}</dt>
      <dd className="break-words text-body text-ex-text">{children}</dd>
    </div>
  );
}

function Control({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-[180px] flex-1">
        <div className="text-body font-medium text-ex-text">{title}</div>
        <div className="text-label text-ex-muted">{note}</div>
      </div>
      {children}
    </div>
  );
}
