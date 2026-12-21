// The user's trading journals: a card for each, and a new one from the trade-by-trade layout or
// a blank table.
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import type { Route } from "./+types/journals";
import { CoverView } from "../components/journal/JournalHeader";
import { I } from "../components/journal/icons";
import { Page } from "../components/shell/Page";
import { Button } from "../components/ui/Button";
import { Skeleton } from "../components/ui/Skeleton";
import { useToast } from "../components/ui/Toast";
import { humanizeApiError } from "../lib/api/client";
import { createJournal, listJournals, type JournalSummary } from "../lib/api/journal";
import "../components/journal/journal.css";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Journal — TradingGurukul" }, { name: "description", content: "Notion-style trading journals with screenshots" }];
}

const TEMPLATES = [
  {
    id: "live" as const,
    title: "Live trading journal",
    blurb: "One row per trade: date, daily bias, news, result, P&L, chart screenshot, trade theory and the lesson.",
    cover: { kind: "gradient" as const, value: "gold" },
    icon: "📈",
  },
  {
    id: "blank" as const,
    title: "Blank journal",
    blurb: "A name, a date, tags and notes. Add the columns you want.",
    cover: { kind: "gradient" as const, value: "graphite" },
    icon: "📓",
  },
];

const ago = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};

export default function JournalsPage() {
  const [journals, setJournals] = useState<JournalSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState<string | null>(null);
  const creatingRef = useRef(false);
  const navigate = useNavigate();
  const { toast } = useToast();

  const load = () => {
    setError(null);
    listJournals()
      .then(setJournals)
      .catch((e) => setError(humanizeApiError(e)));
  };
  useEffect(load, []);

  const create = async (template: "live" | "blank") => {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(template);
    try {
      const { journal } = await createJournal({ template });
      navigate(`/journals/${journal.id}`);
    } catch (err) {
      toast({ tone: "error", title: "Couldn't create the journal", description: humanizeApiError(err) });
      setCreating(null);
      creatingRef.current = false;
    }
  };

  return (
    <Page
      title="Journal"
      subtitle="Log every trade with its screenshot, bias and lesson, then sort and filter to see what works."
      actions={
        journals && journals.length > 0 ? (
          <button type="button" className="press relative inline-flex h-10 items-center gap-1.5 rounded-full px-4 text-body font-medium text-ex-text lg lg--strong lg-hover lg-rim disabled:pointer-events-none disabled:opacity-50" onClick={() => void create("live")} disabled={!!creating}>
            {I.plus} New journal
          </button>
        ) : undefined
      }
    >
      <div className="jr">
        {error && (
          <div role="alert" className="mb-6 flex items-center gap-3 rounded-xl border border-ex-border bg-ex-panel px-4 py-3 text-body text-ex-down">
            {error}
            <Button size="sm" className="ml-auto" onClick={load}>
              Try again
            </Button>
          </div>
        )}

        {!journals && !error && (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-[196px] rounded-2xl" />
            ))}
          </div>
        )}

        {journals && journals.length > 0 && (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
            {journals.map((j) => (
              <Link
                key={j.id}
                to={`/journals/${j.id}`}
                className="surface group overflow-hidden rounded-2xl transition-transform hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-ex-accent"
              >
                <div className="h-[92px] w-full overflow-hidden bg-fg/[0.04]">{j.cover && <CoverView cover={j.cover} className="transition-transform duration-500 group-hover:scale-[1.03]" />}</div>
                <div className="px-4 pb-4">
                  <div className={`flex h-11 items-end text-[34px] leading-none ${j.cover ? "-mt-5" : "mt-2"}`}>{j.icon ?? <span className="text-ex-muted">{I.book}</span>}</div>
                  <div className="mt-2 truncate text-control font-semibold text-ex-text">{j.title}</div>
                  <div className="mt-0.5 text-label text-ex-muted">
                    {j.entryCount} {j.entryCount === 1 ? "row" : "rows"} · edited {ago(j.updatedAt)}
                  </div>
                </div>
              </Link>
            ))}
          </div>
        )}

        {journals && (
          <section className={journals.length ? "mt-12" : ""}>
            <h2 className="mb-3 text-control font-semibold text-ex-text">{journals.length ? "Start another" : "Start your first journal"}</h2>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4">
              {TEMPLATES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  disabled={!!creating}
                  onClick={() => void create(t.id)}
                  className="surface group overflow-hidden rounded-2xl text-left transition-transform hover:-translate-y-0.5 disabled:opacity-60"
                >
                  <div className="h-[72px] w-full overflow-hidden">
                    <CoverView cover={t.cover} />
                  </div>
                  <div className="flex gap-3 px-4 py-3.5">
                    <span className="text-[28px] leading-none">{t.icon}</span>
                    <div className="min-w-0">
                      <div className="text-body font-semibold text-ex-text">{creating === t.id ? "Creating…" : t.title}</div>
                      <p className="mt-0.5 text-label leading-snug text-ex-muted">{t.blurb}</p>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </Page>
  );
}
