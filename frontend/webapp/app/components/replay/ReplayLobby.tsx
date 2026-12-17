// Backtest → Replay: the list of manual backtesting sessions and the dialog that starts a new one.
// A session is one pair replayed from a chosen date with a practice balance; opening it continues
// where it was left.
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { ApiError, humanizeApiError } from "../../lib/api/client";
import { exchangeOf, pairName } from "../../lib/api/market";
import { createSession, deleteSession, listSessions, renameSession, type ReplaySession } from "../../lib/api/replay";
import { formatAgo } from "../../lib/format";
import { REPLAY_INTERVALS } from "../../lib/replay/feed";
import { moment, money, percent, toLocalInput, tone } from "../../lib/replay/format";
import { contractSpec } from "../../lib/replay/instrument";
import { useTradingStore } from "../../lib/trading-store";
import type { Interval } from "../../lib/types";
import { isDailyOrLonger } from "../chart/period";
import { INTERVAL_NAME, intervalLabel } from "../chart/ChartToolbar";
import { MarketPicker } from "../MarketPicker";
import { Aurora, AuroraOrb } from "../ui/Aurora";
import { Button } from "../ui/Button";
import { Caret, Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { Modal } from "../ui/Modal";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";

const DAY = 86_400_000;
const STARTS: { label: string; days: number }[] = [
  { label: "1 month ago", days: 30 },
  { label: "3 months ago", days: 91 },
  { label: "6 months ago", days: 182 },
  { label: "1 year ago", days: 365 },
  { label: "2 years ago", days: 730 },
];
const BALANCES = [1_000, 10_000, 50_000, 100_000];

const EXCHANGE_LABEL: Record<string, string> = { FOREX: "Forex", NSE: "Indian stocks", BINANCE: "Crypto" };

/** Midnight (local) `days` ago: sessions start on a clean day boundary. */
function daysAgo(days: number): number {
  const d = new Date(Date.now() - days * DAY);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function ReplayLobby() {
  const { toast } = useToast();
  const [sessions, setSessions] = useState<ReplaySession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<ReplaySession | null>(null);
  const [deleting, setDeleting] = useState<ReplaySession | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const list = await listSessions(signal);
      if (signal?.aborted) return;
      setSessions(list);
      setError(null);
    } catch (err) {
      if (signal?.aborted) return;
      setError(humanizeApiError(err));
    }
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    void load(abort.signal);
    return () => abort.abort();
  }, [load]);

  const remove = async (session: ReplaySession) => {
    try {
      await deleteSession(session.id);
      setSessions((list) => list?.filter((s) => s.id !== session.id) ?? list);
      toast({ tone: "success", title: "Session deleted", description: session.name });
    } catch (err) {
      toast({ tone: "error", title: "Couldn't delete the session", description: humanizeApiError(err) });
    } finally {
      setDeleting(null);
    }
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 text-body text-ex-muted">
          Replay a market candle by candle from any date and trade it by hand, with a practice balance, stops and targets. Every session keeps its trades, journal and statistics.
        </p>
        <Button variant="primary" onClick={() => setCreating(true)}>
          <Icon size={14} strokeWidth={2}>
            <path d="M12 5v14M5 12h14" />
          </Icon>
          New session
        </Button>
      </div>

      {error ? (
        <section className="surface rounded-2xl px-6 py-10 text-center">
          <p className="text-body text-ex-down">{error}</p>
          <Button className="mt-3" size="sm" onClick={() => void load()}>
            Try again
          </Button>
        </section>
      ) : sessions === null ? (
        <div className="grid gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-44 w-full rounded-2xl" />
          ))}
        </div>
      ) : sessions.length === 0 ? (
        <EmptyLobby onCreate={() => setCreating(true)} />
      ) : (
        <div className="stagger grid gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3">
          {sessions.map((s) => (
            <SessionCard key={s.id} session={s} onRename={() => setRenaming(s)} onDelete={() => setDeleting(s)} />
          ))}
        </div>
      )}

      <NewSessionDialog open={creating} onClose={() => setCreating(false)} />
      <RenameDialog
        session={renaming}
        onClose={() => setRenaming(null)}
        onRenamed={(updated) => setSessions((list) => list?.map((s) => (s.id === updated.id ? { ...s, name: updated.name } : s)) ?? list)}
      />
      <Modal open={deleting !== null} onClose={() => setDeleting(null)} label="Delete session" className="max-w-sm" position="center">
        {deleting && (
          <div className="space-y-3 p-5">
            <h2 className="text-control font-semibold text-ex-text">Delete "{deleting.name}"?</h2>
            <p className="text-body text-ex-muted">
              The session, its {deleting.summary.trades} trade{deleting.summary.trades === 1 ? "" : "s"} and its journal are deleted for good.
            </p>
            <div className="flex justify-end gap-2">
              <Button size="sm" onClick={() => setDeleting(null)}>
                Cancel
              </Button>
              <Button size="sm" variant="danger" onClick={() => void remove(deleting)}>
                Delete session
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

function EmptyLobby({ onCreate }: { onCreate: () => void }) {
  const steps = [
    ["Pick a pair and a date", "Any pair on the Market page, from any moment its history covers."],
    ["Replay it candle by candle", "Play, pause, step or jump ahead. Switch timeframes without seeing the future."],
    ["Trade it like it's live", "Market, limit and stop orders, sized by risk, with a stop loss and a take profit you can drag."],
    ["Review the session", "Win rate, profit factor, R multiples, drawdown, and a journal note on every trade."],
  ];
  return (
    <section className="surface spotlight spotlight--aurora relative overflow-hidden rounded-2xl px-6 py-12">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-56 opacity-70">
        <Aurora intensity="soft" />
      </div>
      <div className="relative mx-auto max-w-2xl text-center">
        <AuroraOrb className="mx-auto mb-4 size-12" />
        <h2 className="font-display text-[24px] font-semibold tracking-tight text-ex-text">Practise on real history, at your own pace</h2>
        <p className="mt-2 text-body text-ex-muted">A replay session hides everything after the moment you choose and lets you trade forward from there, so you can test how you really trade a setup, not just how it looks in hindsight.</p>
        <ol className="mt-6 grid gap-2 text-left sm:grid-cols-2">
          {steps.map(([title, detail], i) => (
            <li key={title} className="rounded-xl border border-ex-border bg-fg/[0.02] px-4 py-3">
              <div className="flex items-center gap-2 text-body font-medium text-ex-text">
                <span className="grid size-5 place-items-center rounded-full bg-fg/[0.08] font-mono text-micro text-ex-muted">{i + 1}</span>
                {title}
              </div>
              <p className="mt-1 text-label text-ex-muted">{detail}</p>
            </li>
          ))}
        </ol>
        <Button variant="primary" size="lg" className="mt-6" onClick={onCreate}>
          Start your first session
        </Button>
      </div>
    </section>
  );
}

function SessionCard({ session, onRename, onDelete }: { session: ReplaySession; onRename: () => void; onDelete: () => void }) {
  const { summary } = session;
  const returnPct = session.startingBalance > 0 ? ((session.balance - session.startingBalance) / session.startingBalance) * 100 : 0;
  const winRate = summary.trades ? (summary.wins / summary.trades) * 100 : null;
  const open = session.state.positions.length + session.state.orders.length;
  // How far the replay has come from its start towards today.
  const progress = Math.min(1, Math.max(0, (session.cursorTime - session.startTime) / Math.max(1, Date.now() - session.startTime)));
  const daily = isDailyOrLonger(session.timeframe);

  return (
    <article className="surface spotlight spotlight--edge lift group relative flex min-w-0 flex-col rounded-2xl p-4">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-label text-ex-muted">
            <span className="font-semibold text-ex-text">{session.symbol}</span>
            <span>· {EXCHANGE_LABEL[session.exchange] ?? session.exchange}</span>
            <span>· {intervalLabel(session.timeframe)}</span>
          </div>
          <h3 className="mt-0.5 truncate text-control font-semibold text-ex-text">{session.name}</h3>
        </div>
        <div className="flex shrink-0 items-center opacity-70 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          <IconButton label="Rename" onClick={onRename}>
            <Icon size={14}>
              <path d="M4 20h4l10-10-4-4L4 16v4zM13 7l4 4" />
            </Icon>
          </IconButton>
          <IconButton label="Delete" tone="danger" onClick={onDelete}>
            <Icon size={14}>
              <path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v6M14 11v6" />
            </Icon>
          </IconButton>
        </div>
      </div>

      <dl className="mt-3 grid grid-cols-3 gap-2">
        <div>
          <dt className="text-micro text-ex-muted">Balance</dt>
          <dd className="font-mono text-body font-semibold text-ex-text">{money(session.balance)}</dd>
        </div>
        <div>
          <dt className="text-micro text-ex-muted">Return</dt>
          <dd className={`font-mono text-body font-semibold ${tone(returnPct)}`}>{percent(returnPct, true)}</dd>
        </div>
        <div>
          <dt className="text-micro text-ex-muted">Win rate</dt>
          <dd className="font-mono text-body font-semibold text-ex-text">
            {winRate === null ? "—" : `${winRate.toFixed(0)}%`}
            <span className="ml-1 font-sans text-micro font-normal text-ex-muted">
              {summary.trades} trade{summary.trades === 1 ? "" : "s"}
            </span>
          </dd>
        </div>
      </dl>

      <div className="mt-3">
        <div className="flex items-baseline justify-between text-micro text-ex-muted">
          <span>At {moment(session.cursorTime, daily, false)}</span>
          {open > 0 && <span className="text-ex-accent-soft">{open} open</span>}
        </div>
        <div className="mt-1 h-1 overflow-hidden rounded-full bg-fg/[0.07]" role="progressbar" aria-label="How far the replay has come towards today" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
          <div className="h-full rounded-full bg-[var(--color-aurora-teal)]" style={{ width: `${Math.max(2, progress * 100)}%` }} />
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between gap-2">
        <span className="text-micro text-ex-muted">Used {formatAgo(Date.parse(session.updatedAt))}{formatAgo(Date.parse(session.updatedAt)) === "just now" ? "" : " ago"}</span>
        <Link
          to={`/backtest/replay/${session.id}`}
          className="press sheen inline-flex h-8 items-center gap-1.5 rounded-[7px] bg-ex-accent px-3 text-body font-medium text-white hover:bg-ex-accent-hover"
        >
          <Icon size={13} strokeWidth={2}>
            <path d="M8 5l11 7-11 7V5z" fill="currentColor" />
          </Icon>
          {session.cursorTime > session.startTime ? "Continue" : "Start"}
        </Link>
      </div>
    </article>
  );
}

function NewSessionDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} label="New replay session" className="max-w-md" position="center">
      {open && <NewSessionForm onClose={onClose} />}
    </Modal>
  );
}

function NewSessionForm({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const { symbol: chartSymbol, markets } = useTradingStore();
  const [symbol, setSymbol] = useState(chartSymbol);
  const [picker, setPicker] = useState(false);
  const [name, setName] = useState("");
  const [timeframe, setTimeframe] = useState<Interval>("1h");
  const [start, setStart] = useState(() => toLocalInput(daysAgo(182)));
  const [balance, setBalance] = useState("10000");
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  const exchange = exchangeOf(symbol);
  // A cross is counted in dollars when its conversion pair is on the market list.
  const spec = useMemo(() => contractSpec(symbol, exchange, (pair) => markets.some((m) => m.market === pair && m.exchange === "FOREX")), [symbol, exchange, markets]);
  const startMs = new Date(start).getTime();
  const balanceValue = Number(balance);
  const defaultName = `${symbol} ${intervalLabel(timeframe)} replay`;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setFields({});
    if (!Number.isFinite(startMs)) return setFields({ startTime: "Pick a start date." });
    if (startMs >= Date.now()) return setFields({ startTime: "Pick a start date in the past." });
    if (!Number.isFinite(balanceValue) || balanceValue < 10) return setFields({ startingBalance: "Enter a balance of at least 10." });
    setSubmitting(true);
    try {
      const session = await createSession({ name: name.trim() || defaultName, exchange, symbol, timeframe, currency: spec.currency, startingBalance: balanceValue, startTime: startMs });
      navigate(`/backtest/replay/${session.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFields(err.fields);
      else setError(humanizeApiError(err));
      setSubmitting(false);
    }
  };

  const field = "h-9 w-full rounded-lg border border-ex-field bg-ex-well px-3 text-body text-ex-text outline-none placeholder:text-ex-muted focus:border-ex-accent";
  const problem = (key: string) => fields[key] && <p className="mt-1 text-label text-ex-down">{fields[key]}</p>;

  return (
    <form onSubmit={submit} noValidate className="space-y-4 p-5">
      <div>
        <h2 className="text-control font-semibold text-ex-text">New replay session</h2>
        <p className="mt-0.5 text-label text-ex-muted">The chart opens at the start date with everything after it hidden.</p>
      </div>

      <div>
        <span className="mb-1.5 block text-body text-ex-muted">Pair</span>
        <button type="button" onClick={() => setPicker(true)} className={`${field} flex items-center gap-2 text-left hover:border-ex-border-strong`}>
          <span className="font-semibold">{symbol}</span>
          <span className="min-w-0 flex-1 truncate text-ex-muted">
            {pairName(symbol)} · {EXCHANGE_LABEL[exchange] ?? exchange}
          </span>
          <Caret />
        </button>
        {problem("symbol")}
      </div>

      <div>
        <span className="mb-1.5 block text-body text-ex-muted">Timeframe to start on</span>
        <div className="grid grid-cols-8 gap-1" role="group" aria-label="Timeframe">
          {REPLAY_INTERVALS.map((iv) => (
            <button
              key={iv}
              type="button"
              aria-pressed={timeframe === iv}
              aria-label={INTERVAL_NAME[iv]}
              onClick={() => setTimeframe(iv)}
              className={`h-8 rounded-md border text-label font-medium ${timeframe === iv ? "border-ex-accent-soft bg-ex-accent/15 text-ex-text" : "border-ex-border text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text"}`}
            >
              {intervalLabel(iv)}
            </button>
          ))}
        </div>
        <p className="mt-1 text-micro text-ex-muted">You can switch timeframe at any time during the replay.</p>
        {problem("timeframe")}
      </div>

      <div>
        <label htmlFor="replay-start" className="mb-1.5 block text-body text-ex-muted">
          Start the replay at
        </label>
        <input
          id="replay-start"
          type="datetime-local"
          value={start}
          max={toLocalInput(Date.now())}
          onChange={(e) => setStart(e.target.value)}
          className={`${field} font-mono [color-scheme:dark] light:[color-scheme:light]`}
        />
        <div className="mt-1.5 flex flex-wrap gap-1">
          {STARTS.map((s) => (
            <button key={s.days} type="button" onClick={() => setStart(toLocalInput(daysAgo(s.days)))} className="h-6 rounded-full border border-ex-border px-2 text-micro text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text">
              {s.label}
            </button>
          ))}
        </div>
        {problem("startTime")}
      </div>

      <div>
        <label htmlFor="replay-balance" className="mb-1.5 block text-body text-ex-muted">
          Starting balance ({spec.currency})
        </label>
        <input
          id="replay-balance"
          value={balance}
          inputMode="decimal"
          autoComplete="off"
          onChange={(e) => setBalance(e.target.value.replace(/[^0-9.]/g, ""))}
          className={`${field} font-mono`}
        />
        <div className="mt-1.5 flex flex-wrap gap-1">
          {BALANCES.map((b) => (
            <button key={b} type="button" onClick={() => setBalance(String(b))} className="h-6 rounded-full border border-ex-border px-2 font-mono text-micro text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text">
              {b.toLocaleString("en-US")}
            </button>
          ))}
        </div>
        {problem("startingBalance")}
      </div>

      <div>
        <label htmlFor="replay-name" className="mb-1.5 block text-body text-ex-muted">
          Name
        </label>
        <input id="replay-name" value={name} maxLength={80} placeholder={defaultName} onChange={(e) => setName(e.target.value)} className={field} />
        {problem("name")}
      </div>

      {error && (
        <p className="rounded border border-ex-down/40 bg-ex-down/10 px-3 py-2 text-body text-ex-down" role="alert">
          {error}
        </p>
      )}

      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={submitting}>
          {submitting ? "Creating…" : "Start replay"}
        </Button>
      </div>

      <MarketPicker open={picker} onClose={() => setPicker(false)} onPick={setSymbol} />
    </form>
  );
}

function RenameDialog({ session, onClose, onRenamed }: { session: ReplaySession | null; onClose: () => void; onRenamed: (session: ReplaySession) => void }) {
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (session) setName(session.name);
  }, [session]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!session || !name.trim()) return;
    setSaving(true);
    try {
      onRenamed(await renameSession(session.id, name.trim()));
      onClose();
    } catch (err) {
      toast({ tone: "error", title: "Couldn't rename the session", description: humanizeApiError(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={session !== null} onClose={onClose} label="Rename session" className="max-w-sm" position="center">
      <form onSubmit={submit} className="space-y-3 p-5">
        <h2 className="text-control font-semibold text-ex-text">Rename session</h2>
        <input
          aria-label="Session name"
          data-autofocus
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          className="h-9 w-full rounded-lg border border-ex-field bg-ex-well px-3 text-body text-ex-text outline-none focus:border-ex-accent"
        />
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" variant="primary" disabled={saving || !name.trim()}>
            {saving ? "Saving…" : "Rename"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
