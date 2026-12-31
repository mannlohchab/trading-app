// All the user's journals, the main one first: a card for each, or a table in Mono. Reached from the
// switcher beside a journal's title; the sidebar goes straight to the main journal.
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import type { Route } from "./+types/journals-all";
import { CoverView } from "../components/journal/JournalHeader";
import { I } from "../components/journal/icons";
import { NewJournalDialog } from "../components/journal/NewJournalDialog";
import { MonoFrame } from "../components/shell/MonoFrame";
import { Page } from "../components/shell/Page";
import { Button } from "../components/ui/Button";
import { Skeleton } from "../components/ui/Skeleton";
import { humanizeApiError } from "../lib/api/client";
import { listJournals, type JournalSummary } from "../lib/api/journal";
import { rowCount } from "../lib/journal-table";
import { useStyle } from "../lib/theme";
import "../components/journal/journal.css";

export function meta({}: Route.MetaArgs) {
  return [{ title: "All journals — TradingGurukul" }];
}

const ago = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};

const MainBadge = () => <span className="shrink-0 rounded bg-fg/[0.08] px-1.5 py-0.5 text-micro font-medium text-ex-muted">Main</span>;

export default function AllJournalsPage() {
  const [journals, setJournals] = useState<JournalSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  const mono = useStyle() === "mono";

  const load = useCallback(() => {
    setError(null);
    listJournals().then(setJournals, (err) => setError(humanizeApiError(err)));
  }, []);
  useEffect(load, [load]);

  const dialog = creating && <NewJournalDialog onClose={() => setCreating(false)} />;
  const retry = (
    <Button size="sm" className="ml-auto" onClick={load}>
      Try again
    </Button>
  );

  if (mono) {
    return (
      <MonoFrame
        title={
          <span className="flex items-center gap-1.5">
            <Link to="/journals" className="text-ex-muted hover:text-ex-text">
              Journal
            </Link>
            <span aria-hidden className="text-ex-faint">/</span>
            All journals
          </span>
        }
        icon="journal"
        className="jr h-full"
        actions={
          <button type="button" className="flex items-center gap-1.5 px-2.5 text-ex-text" onClick={() => setCreating(true)}>
            {I.plus} New journal
          </button>
        }
      >
        {error && (
          <div role="alert" className="flex items-center gap-3 border-b border-ex-border px-5 py-3 text-[13px] text-ex-down max-md:px-3">
            {error}
            {retry}
          </div>
        )}
        {!journals && !error && (
          <div className="space-y-2 p-5 max-md:px-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-8 rounded-md" />
            ))}
          </div>
        )}
        {journals && (
          <table className="w-full table-fixed tabular-nums">
            <thead>
              <tr>
                <th aria-label="Row" className="w-11" />
                <th className="text-left text-ex-muted">Name</th>
                <th className="w-[120px] !text-right text-ex-muted max-sm:hidden">Rows</th>
                <th className="w-[180px] text-left text-ex-muted max-sm:w-[112px]">Edited</th>
              </tr>
            </thead>
            <tbody>
              {journals.map((j, i) => (
                <tr key={j.id} onClick={() => navigate(`/journals/${j.id}`)} className="cursor-pointer text-ex-text transition-colors hover:bg-fg/[0.02]">
                  <td className="row-no">{i + 1}</td>
                  <td>
                    <Link to={`/journals/${j.id}`} onClick={(e) => e.stopPropagation()} className="flex min-w-0 items-center gap-2.5">
                      <span className="flex w-5 shrink-0 justify-center text-[16px] leading-none text-ex-muted">{j.icon ?? I.book}</span>
                      <span className="truncate">{j.title}</span>
                      {j.isMain && <MainBadge />}
                    </Link>
                  </td>
                  <td className="text-right max-sm:hidden">{j.entryCount}</td>
                  <td className="text-ex-muted">{ago(j.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {dialog}
      </MonoFrame>
    );
  }

  return (
    <Page
      title="All journals"
      subtitle="The sidebar opens your main journal. Pick any other one here."
      actions={
        <button
          type="button"
          className="press relative inline-flex h-10 items-center gap-1.5 rounded-full px-4 text-body font-medium text-ex-text lg lg--strong lg-hover lg-rim"
          onClick={() => setCreating(true)}
        >
          {I.plus} New journal
        </button>
      }
    >
      <div className="jr">
        {error && (
          <div role="alert" className="mb-6 flex items-center gap-3 rounded-xl border border-ex-border bg-ex-panel px-4 py-3 text-body text-ex-down">
            {error}
            {retry}
          </div>
        )}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
          {!journals && !error && [0, 1, 2].map((i) => <Skeleton key={i} className="h-[180px] rounded-2xl" />)}
          {journals?.map((j) => (
            <Link
              key={j.id}
              to={`/journals/${j.id}`}
              className="surface group overflow-hidden rounded-2xl transition-transform hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-ex-accent"
            >
              <div className="h-[92px] w-full overflow-hidden bg-fg/[0.04]">
                {j.cover && <CoverView cover={j.cover} className="transition-transform duration-500 group-hover:scale-[1.03]" />}
              </div>
              <div className="px-4 pb-4">
                {/* Over the cover, which its hover zoom would otherwise lift above the icon. */}
                <div className="relative -mt-5 flex h-11 items-end text-[34px] leading-none">{j.icon ?? <span className="text-ex-muted [&>svg]:size-7">{I.book}</span>}</div>
                <div className="mt-2 flex items-center gap-2">
                  <span className="truncate text-control font-semibold text-ex-text">{j.title}</span>
                  {j.isMain && <MainBadge />}
                </div>
                <div className="mt-0.5 text-label text-ex-muted">
                  {rowCount(j.entryCount)} · edited {ago(j.updatedAt)}
                </div>
              </div>
            </Link>
          ))}
        </div>
      </div>
      {dialog}
    </Page>
  );
}
