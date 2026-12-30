// The admin panel: every account, a form for new ones, and a record of what administrators changed.
// The server checks the ADMIN role on every request; this page only avoids showing an empty shell.
import { useEffect, useState } from "react";
import { Navigate } from "react-router";
import type { Route } from "./+types/admin";
import { FIELD } from "../components/admin/fields";
import { NewUser } from "../components/admin/NewUser";
import { useLoad } from "../components/admin/use-load";
import { dateTime, UserPanel } from "../components/admin/UserPanel";
import { MonoFrame } from "../components/shell/MonoFrame";
import { Page, Panel, Segmented } from "../components/shell/Page";
import { Button } from "../components/ui/Button";
import { Modal } from "../components/ui/Modal";
import { EmptyState, Skeleton } from "../components/ui/Skeleton";
import { describeAudit, STATUS_NAME } from "../lib/admin";
import { fetchAudit, fetchUsers, type Role } from "../lib/api/admin";
import { useAuth, type AccountStatus } from "../lib/auth";
import { useStyle } from "../lib/theme";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Admin — TradingGurukul" }, { name: "robots", content: "noindex" }];
}

type Tab = "users" | "activity";
const PAGE = 25;
const DOT: Record<AccountStatus, string> = { ACTIVE: "bg-ex-up", PENDING_PHONE_VERIFICATION: "bg-ex-star", SUSPENDED: "bg-ex-down", DELETED: "bg-ex-muted" };
const CELL = "px-5 py-2.5 text-left max-md:px-3";

export default function AdminPage() {
  const { user } = useAuth();
  const mono = useStyle() === "mono";
  const [tab, setTab] = useState<Tab>("users");
  const [creating, setCreating] = useState(false);
  const [version, setVersion] = useState(0);
  if (user?.role !== "ADMIN") return <Navigate to="/home" replace />;

  const actions = (
    // Mono's header draws its buttons plain (.mono-head in app.css), which hides the primary label.
    <Button variant={mono ? "outline" : "primary"} onClick={() => setCreating(true)}>
      New user
    </Button>
  );
  const tabs = (
    <Segmented
      label="Admin sections"
      value={tab}
      onChange={setTab}
      options={[
        { id: "users", label: "Users" },
        { id: "activity", label: "Activity" },
      ]}
    />
  );
  const content = tab === "users" ? <Users version={version} /> : <Activity />;

  return (
    <>
      {mono ? (
        <MonoFrame title="Admin" icon="admin" actions={actions} tabs={tabs}>
          {content}
        </MonoFrame>
      ) : (
        <Page title="Admin" subtitle="Create accounts, set passwords and manage access." actions={actions}>
          <div className="mb-4">{tabs}</div>
          <Panel padded={false}>{content}</Panel>
        </Page>
      )}
      <Modal open={creating} onClose={() => setCreating(false)} label="New user" className="max-w-md">
        <NewUser
          onClose={() => setCreating(false)}
          onCreated={() => {
            setTab("users");
            setVersion((v) => v + 1);
          }}
        />
      </Modal>
    </>
  );
}

function Loading() {
  return (
    <div role="status" aria-label="Loading" className="space-y-3 p-5">
      {[0, 1, 2, 3, 4].map((i) => (
        <Skeleton key={i} className="block h-5 w-full" />
      ))}
    </div>
  );
}

function Users({ version }: { version: number }) {
  const [text, setText] = useState("");
  // One object, so a changed filter and the return to the first page make a single request.
  const [filter, setFilter] = useState({ query: "", status: "" as AccountStatus | "", role: "" as Role | "", offset: 0 });
  const [openId, setOpenId] = useState<string>();
  const { data, error, loading, reload } = useLoad((signal) => fetchUsers({ ...filter, limit: PAGE }, signal), [filter, version]);
  const narrow = (change: Partial<typeof filter>) => setFilter((f) => ({ ...f, ...change, offset: 0 }));

  useEffect(() => {
    const query = text.trim();
    const timer = setTimeout(() => setFilter((f) => (f.query === query ? f : { ...f, query, offset: 0 })), 250);
    return () => clearTimeout(timer);
  }, [text]);

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-ex-border px-5 py-3 max-md:px-3">
        <input type="search" aria-label="Search users" placeholder="Search name, email, username or phone" value={text} onChange={(e) => setText(e.target.value)} className={`${FIELD} min-w-[200px] flex-1`} />
        <select aria-label="Status" value={filter.status} onChange={(e) => narrow({ status: e.target.value as AccountStatus | "" })} className={FIELD}>
          <option value="">All except deleted</option>
          {Object.entries(STATUS_NAME).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <select aria-label="Role" value={filter.role} onChange={(e) => narrow({ role: e.target.value as Role | "" })} className={FIELD}>
          <option value="">Any role</option>
          <option value="USER">Users</option>
          <option value="ADMIN">Administrators</option>
        </select>
      </div>

      {error && (
        <div role="alert" className="flex items-center gap-3 border-b border-ex-border px-5 py-3 text-body text-ex-down max-md:px-3">
          {error}
          <Button size="sm" className="ml-auto" onClick={reload}>
            Try again
          </Button>
        </div>
      )}
      {!data ? (
        !error && <Loading />
      ) : data.users.length === 0 ? (
        <EmptyState title="No users match" description="Try a shorter search or clear a filter." />
      ) : (
        <div className={`overflow-x-auto transition-opacity ${loading ? "opacity-60" : ""}`}>
          <table className="w-full min-w-[640px] text-body text-ex-text-2">
            <thead className="text-label text-ex-muted">
              <tr>
                {["User", "Status", "Role", "Joined", "Last seen"].map((h) => (
                  <th key={h} scope="col" className={`${CELL} font-normal`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.users.map((u) => (
                <tr key={u.id} onClick={() => setOpenId(u.id)} className="cursor-pointer border-t border-ex-border hover:bg-fg/[0.03]">
                  <td className={CELL}>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenId(u.id);
                      }}
                      className="block max-w-[280px] truncate text-left font-medium text-ex-text hover:underline"
                    >
                      {u.name || u.email || "Unnamed account"}
                    </button>
                    {u.name && <span className="block max-w-[280px] truncate text-label text-ex-muted">{u.email}</span>}
                  </td>
                  <td className={CELL}>
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                      <span aria-hidden className={`size-1.5 rounded-full ${DOT[u.status]}`} />
                      {STATUS_NAME[u.status]}
                    </span>
                  </td>
                  <td className={CELL}>{u.role === "ADMIN" ? "Administrator" : "User"}</td>
                  <td className={`${CELL} whitespace-nowrap`}>{dateTime(u.createdAt)}</td>
                  <td className={`${CELL} whitespace-nowrap`}>{dateTime(u.lastSeenAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.total > 0 && (
        <footer className="flex items-center gap-2 border-t border-ex-border px-5 py-3 text-label text-ex-muted max-md:px-3">
          <span className="mr-auto">
            {data.users.length ? `${data.offset + 1}–${data.offset + data.users.length} of ` : ""}
            {data.total}
          </span>
          <Button size="sm" disabled={loading || filter.offset === 0} onClick={() => setFilter((f) => ({ ...f, offset: Math.max(0, f.offset - PAGE) }))}>
            Previous
          </Button>
          <Button size="sm" disabled={loading || filter.offset + PAGE >= data.total} onClick={() => setFilter((f) => ({ ...f, offset: f.offset + PAGE }))}>
            Next
          </Button>
        </footer>
      )}

      <Modal open={!!openId} onClose={() => setOpenId(undefined)} label="User" className="max-w-xl" position="center">
        {openId && <UserPanel key={openId} id={openId} onClose={() => setOpenId(undefined)} onChanged={reload} />}
      </Modal>
    </>
  );
}

function Activity() {
  const { data, error, reload } = useLoad(fetchAudit, []);
  if (error) return <EmptyState tone="error" title="The activity could not be loaded" description={error} action={{ label: "Try again", onClick: reload }} />;
  if (!data) return <Loading />;
  if (!data.entries.length) return <EmptyState title="Nothing yet" description="Changes made by administrators appear here." />;
  return (
    <ul>
      {data.entries.map((entry) => (
        <li key={entry.id} className="flex flex-wrap items-baseline gap-x-3 border-b border-ex-border px-5 py-2.5 text-body max-md:px-3">
          <span className="text-ex-text">{entry.targetEmail ?? "Unknown account"}</span>
          <span className="text-ex-text-2">{describeAudit(entry)}</span>
          <span className="ml-auto text-label text-ex-muted">
            {entry.adminEmail ?? "Command line"} · {dateTime(entry.createdAt)}
          </span>
        </li>
      ))}
    </ul>
  );
}
