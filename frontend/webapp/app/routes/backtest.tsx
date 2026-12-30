// Backtest: two ways to test an idea on real history.
//  - Strategy lab: build a strategy (or let TradingGurukul AI draft one), run a real historical backtest in
//    the sandboxed engine, and read its full testing analysis. TradingGurukul AI is docked on the right: its
//    drafts load into the builder and its runs open in the analysis as its reply streams. The open
//    run is in the URL (?run=<id>), so it survives reloads and the AI can point at it.
//  - Replay: manual backtesting sessions, traded by hand, live at /backtests; the switch goes there.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import type { Route } from "./+types/backtest";
import { AnalysisView, formatDate } from "../components/backtest/AnalysisView";
import { BacktestAiPanel } from "../components/backtest/BacktestAiPanel";
import {
  DEFAULT_BUILDER,
  DEFAULT_SETTINGS,
  StrategyBuilder,
  describeCondition,
  fromDefinition,
  toDefinition,
  toTestSettings,
  type BuilderState,
  type SettingsState,
} from "../components/backtest/StrategyBuilder";
import { MonoFrame } from "../components/shell/MonoFrame";
import { Segmented } from "../components/shell/Page";
import { Aurora } from "../components/ui/Aurora";
import { AiAvatar } from "../components/ui/AiAvatar";
import { Button } from "../components/ui/Button";
import { Skeleton } from "../components/ui/Skeleton";
import { useToast } from "../components/ui/Toast";
import { useAiActions } from "../lib/ai-chat";
import {
  cancelRun,
  createRun,
  createStrategy,
  getAnalysis,
  getRun,
  getStrategy,
  isActive,
  listRuns,
  listStrategies,
  type BacktestAnalysis,
  type BacktestRun,
  type StrategySummary,
} from "../lib/api/backtest";
import { humanizeApiError } from "../lib/api/client";
import { useBacktestEvents } from "../lib/backtest-bus";
import { formatAgo, formatPct } from "../lib/format";
import { useStyle } from "../lib/theme";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Strategy lab — TradingGurukul" }, { name: "description", content: "Build trading strategies, backtest them on real history and read the full analysis" }];
}

const AI_PANEL_KEY = "tg.backtest.ai";
const POLL_MS = 1500;

function initialAiPanel(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const saved = window.localStorage.getItem(AI_PANEL_KEY);
    if (saved !== null) return saved === "1";
  } catch {
    // Storage blocked: fall back to the screen size.
  }
  return window.innerWidth >= 1600;
}

const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));

// ---- Runs list ------------------------------------------------------------------------------------

const STATUS_LABEL: Record<BacktestRun["status"], string> = {
  PENDING: "Queued",
  RUNNING: "Running",
  COMPLETED: "Done",
  FAILED: "Failed",
  CANCELLED: "Cancelled",
};

function RunRow({ run, selected, onSelect }: { run: BacktestRun; selected: boolean; onSelect: () => void }) {
  const ret = num(run.summary?.totalReturnPercent);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? "true" : undefined}
      className={`press group flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors ${selected ? "bg-ex-accent/15 ring-1 ring-ex-accent/40" : "hover:bg-fg/[0.05]"}`}
    >
      <span
        aria-hidden
        className={`size-2 shrink-0 rounded-full ${
          isActive(run.status) ? "run-pulse bg-[var(--color-aurora-teal)]" : run.status === "COMPLETED" ? "bg-ex-up" : run.status === "FAILED" ? "bg-ex-down" : "bg-ex-faint"
        }`}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body font-medium text-ex-text">{run.strategy.name ?? "Strategy"}</span>
        <span className="block truncate text-micro text-ex-muted">
          {[run.market.symbol, run.market.timeframe].filter(Boolean).join(" · ")} · {formatAgo(Date.parse(run.createdAt))}
        </span>
      </span>
      <span className={`shrink-0 font-mono text-label ${ret === null ? "text-ex-muted" : ret > 0 ? "text-ex-up" : ret < 0 ? "text-ex-down" : "text-ex-text"}`}>
        {run.status === "COMPLETED" && ret !== null ? formatPct(ret) : STATUS_LABEL[run.status]}
      </span>
    </button>
  );
}

// ---- Run states -----------------------------------------------------------------------------------

function RunHeader({ run, onCancel, onLoadRules }: { run: BacktestRun; onCancel: () => void; onLoadRules?: () => void }) {
  return (
    <div className="mb-4 flex flex-wrap items-end gap-3">
      <div className="min-w-0">
        <div className="text-label text-ex-muted">
          {[run.market.exchange === "FX" ? "Forex" : run.market.exchange === "BINANCE" ? "Crypto" : run.market.exchange, run.market.symbol, run.market.timeframe].filter(Boolean).join(" · ")}
          {run.status === "COMPLETED" && ` · ${formatDate(run.range.start)} – ${formatDate(run.range.end)}`}
        </div>
        <h2 className="truncate pb-0.5 font-display text-[22px] font-semibold leading-[1.3] tracking-tight text-ex-text">{run.strategy.name ?? "Backtest"}</h2>
      </div>
      <div className="ml-auto flex items-center gap-2">
        {onLoadRules && (
          <Button size="sm" onClick={onLoadRules}>
            Edit these rules
          </Button>
        )}
        {isActive(run.status) && (
          <Button size="sm" variant="danger" onClick={onCancel}>
            Cancel run
          </Button>
        )}
      </div>
    </div>
  );
}

function RunProgress({ run }: { run: BacktestRun }) {
  return (
    <section className="surface spotlight spotlight--aurora relative overflow-hidden rounded-2xl px-6 py-14 text-center">
      <div className="pointer-events-none absolute inset-0 opacity-60">
        <Aurora intensity="soft" />
      </div>
      <div className="relative">
        <AiAvatar className="mx-auto mb-4 size-12" />
        <p className="text-control font-semibold text-ex-text">{run.status === "PENDING" ? "Queued for the engine…" : "Running the backtest…"}</p>
        <p className="mx-auto mt-1 max-w-md text-body text-ex-muted">
          Fetching closed candles, replaying every bar through the sandboxed engine and then building the full analysis. This usually takes a few seconds.
        </p>
        <div className="mx-auto mt-6 grid max-w-sm grid-cols-4 gap-2" aria-hidden>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-1.5 w-full rounded-full" />
          ))}
        </div>
      </div>
    </section>
  );
}

function RunFailed({ run }: { run: BacktestRun }) {
  return (
    <section className="surface rounded-2xl border border-ex-down/30 px-6 py-10 text-center">
      <p className="text-control font-semibold text-ex-down">{run.status === "CANCELLED" ? "This run was cancelled" : "This backtest could not run"}</p>
      {run.error?.message && <p className="mx-auto mt-2 max-w-lg text-body text-ex-text">{run.error.message}</p>}
      {run.error?.code && <p className="mt-1 font-mono text-micro text-ex-muted">{run.error.code}</p>}
      <p className="mx-auto mt-3 max-w-md text-label text-ex-muted">Adjust the rules or the test period on the left and run it again, or ask TradingGurukul AI what went wrong.</p>
    </section>
  );
}

function EmptyLab({ onAsk }: { onAsk: (prompt: string) => void }) {
  const ideas = [
    "Create a EURUSD 4h trend strategy with a 1.5% stop, backtest it and analyze it",
    "Build a BTCUSDT 1h RSI dip-buying strategy and give me the full testing analysis",
    "Design a breakout strategy for USDINR on 1h and test it over the last year",
  ];
  return (
    <section className="surface spotlight spotlight--aurora relative overflow-hidden rounded-2xl px-6 py-12">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-56 opacity-70">
        <Aurora intensity="soft" />
      </div>
      <div className="relative mx-auto max-w-xl text-center">
        <AiAvatar className="mx-auto mb-4 size-12" />
        <h2 className="font-display text-[24px] font-semibold tracking-tight text-ex-text">Test an idea before you trade it</h2>
        <p className="mt-2 text-body text-ex-muted">
          Build the rules on the left and press <b className="text-ex-text">Run backtest</b>, or describe the idea to TradingGurukul AI. Every run replays real historical candles and ends with a full analysis: a robustness score, drawdowns, risk ratios, monthly returns and a Monte Carlo stress test.
        </p>
        <div className="mt-6 space-y-2">
          {ideas.map((idea) => (
            <button
              key={idea}
              type="button"
              onClick={() => onAsk(idea)}
              className="press lift block w-full rounded-xl border border-ex-border bg-fg/[0.02] px-4 py-2.5 text-left text-body text-ex-text hover:border-ex-border-strong hover:bg-ex-panel-2"
            >
              {idea}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

// ---- Page -----------------------------------------------------------------------------------------

export default function BacktestPage() {
  const { send } = useAiActions();
  const { toast } = useToast();
  const [params, setParams] = useSearchParams();
  const selectedId = params.get("run");
  const navigate = useNavigate();
  // Replay sessions have their own pages (/backtests); this page is the Strategy lab.
  const mode = "lab" as "lab" | "replay";
  const wantsReplay = params.get("mode") === "replay";
  useEffect(() => {
    if (wantsReplay) navigate("/backtests", { replace: true });
  }, [wantsReplay, navigate]);
  const setMode = useCallback(
    (next: "lab" | "replay") => {
      if (next === "replay") navigate("/backtests", { viewTransition: true });
    },
    [navigate],
  );

  const [builder, setBuilder] = useState<BuilderState>(DEFAULT_BUILDER);
  const [settings, setSettings] = useState<SettingsState>(DEFAULT_SETTINGS);
  const [fromAi, setFromAi] = useState<string | null>(null);
  /** The saved strategy the builder holds, so an unchanged rerun reuses it instead of saving a copy. */
  const loaded = useRef<{ id: string; key: string } | null>(null);
  const [leftTab, setLeftTab] = useState<"build" | "runs">("build");

  const [strategies, setStrategies] = useState<StrategySummary[]>([]);
  const [runs, setRuns] = useState<BacktestRun[] | null>(null);
  const [run, setRun] = useState<BacktestRun | null>(null);
  const [analysis, setAnalysis] = useState<BacktestAnalysis | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [builderError, setBuilderError] = useState<string | null>(null);
  const [aiOpen, setAiOpen] = useState(initialAiPanel);

  const toggleAi = useCallback((open: boolean) => {
    setAiOpen(open);
    try {
      window.localStorage.setItem(AI_PANEL_KEY, open ? "1" : "0");
    } catch {
      // Not remembered; still works.
    }
  }, []);

  const select = useCallback(
    (id: string | null) => {
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          if (id) next.set("run", id);
          else next.delete("run");
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const refreshRuns = useCallback(async () => {
    try {
      setRuns(await listRuns());
    } catch {
      setRuns((r) => r ?? []);
    }
  }, []);

  const refreshStrategies = useCallback(async () => {
    try {
      setStrategies(await listStrategies());
    } catch {
      // The builder still works without the saved list.
    }
  }, []);

  useEffect(() => {
    void refreshRuns();
    void refreshStrategies();
  }, [refreshRuns, refreshStrategies]);

  // Open the most recent run when the page opens without one.
  const autoPicked = useRef(false);
  useEffect(() => {
    if (autoPicked.current || selectedId || !runs?.length) return;
    autoPicked.current = true;
    select(runs[0]!.id);
  }, [runs, selectedId, select]);

  // The selected run: load it, poll while it is queued or running, then fetch its analysis.
  useEffect(() => {
    setAnalysis(null);
    setRunError(null);
    if (!selectedId) {
      setRun(null);
      return;
    }
    const abort = new AbortController();
    let timer: number | undefined;
    const load = async () => {
      try {
        const current = await getRun(selectedId, abort.signal);
        if (abort.signal.aborted) return;
        setRun(current);
        setRuns((list) => (list ? (list.some((r) => r.id === current.id) ? list.map((r) => (r.id === current.id ? { ...r, ...current } : r)) : [current, ...list]) : list));
        if (isActive(current.status)) {
          timer = window.setTimeout(load, POLL_MS);
          return;
        }
        if (current.status === "COMPLETED") {
          const report = await getAnalysis(selectedId, abort.signal);
          if (!abort.signal.aborted) setAnalysis(report.analysis);
        }
      } catch (err) {
        if (!abort.signal.aborted) setRunError(humanizeApiError(err));
      }
    };
    setRun((r) => (r?.id === selectedId ? r : null));
    void load();
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [selectedId]);

  // Other queued runs in the list (e.g. started by the AI) refresh too.
  const otherActive = !!runs?.some((r) => r.id !== selectedId && isActive(r.status));
  useEffect(() => {
    if (!otherActive) return;
    const id = window.setInterval(() => void refreshRuns(), 4000);
    return () => window.clearInterval(id);
  }, [otherActive, refreshRuns]);

  // What the assistant does lands here: drafts in the builder, runs in the analysis.
  useBacktestEvents((event) => {
    if (event.type === "draft") {
      setBuilder(fromDefinition(event.name, event.definition));
      loaded.current = null;
      setFromAi(event.name);
      setLeftTab("build");
      setBuilderError(null);
    } else {
      select(event.id);
      void refreshRuns();
      void refreshStrategies();
    }
    // The assistant's strategies and runs live in the lab.
    if (mode === "replay") setMode("lab");
  });
  useEffect(() => {
    if (!fromAi) return;
    const id = window.setTimeout(() => setFromAi(null), 9000);
    return () => window.clearTimeout(id);
  }, [fromAi]);

  const builderKey = (b: BuilderState) => JSON.stringify({ name: b.name.trim(), definition: toDefinition(b) });

  const loadStrategy = useCallback(async (id: string) => {
    try {
      const s = await getStrategy(id);
      const next = fromDefinition(s.name, s.definition);
      setBuilder(next);
      loaded.current = { id: s.id, key: builderKey(next) };
      setBuilderError(null);
      setLeftTab("build");
    } catch (err) {
      setBuilderError(humanizeApiError(err));
    }
  }, []);

  const runBacktest = async () => {
    setBuilderError(null);
    const name = builder.name.trim();
    if (name.length < 3) return setBuilderError("Give the strategy a name of at least 3 characters.");
    const testSettings = toTestSettings(settings);
    if (typeof testSettings === "string") return setBuilderError(testSettings);
    setStarting(true);
    try {
      const key = builderKey(builder);
      let strategyId = loaded.current?.key === key ? loaded.current.id : null;
      if (!strategyId) {
        const saved = await createStrategy(name, toDefinition(builder));
        strategyId = saved.id;
        loaded.current = { id: saved.id, key };
        void refreshStrategies();
      }
      const created = await createRun(strategyId, testSettings);
      setRuns((list) => [created, ...(list ?? []).filter((r) => r.id !== created.id)]);
      select(created.id);
      toast({ tone: "success", title: "Backtest started", description: `${name} · ${builder.symbol} · ${builder.timeframe}` });
    } catch (err) {
      setBuilderError(humanizeApiError(err));
    } finally {
      setStarting(false);
    }
  };

  const ask = useCallback(
    (prompt: string) => {
      toggleAi(true);
      void send(prompt);
    },
    [send, toggleAi],
  );

  const improveWithAi = () => {
    const entry = builder.entry.map(describeCondition).join(" and ");
    const exit = builder.exit.map(describeCondition).join(" or ");
    const risk = [builder.stopLoss && `stop loss ${builder.stopLoss}%`, builder.takeProfit && `take profit ${builder.takeProfit}%`, `position size ${builder.size}% of equity`].filter(Boolean).join(", ");
    ask(
      `Improve my ${builder.direction.toLowerCase()} strategy "${builder.name.trim() || "Untitled"}" on ${builder.symbol} ${builder.timeframe}: enter when ${entry}${exit ? `; exit when ${exit}` : ""}; ${risk}. ` +
        `Suggest one improvement, then backtest the improved version${settings.mode === "candles" ? ` on the last ${settings.candles} candles` : ""} and give me the full analysis.`,
    );
  };

  const cancel = async () => {
    if (!run) return;
    try {
      setRun(await cancelRun(run.id));
      void refreshRuns();
    } catch (err) {
      toast({ tone: "error", title: "Couldn't cancel", description: humanizeApiError(err) });
    }
  };

  const loadRunRules = run?.strategy.id ? () => void loadStrategy(run.strategy.id!) : undefined;

  const mono = useStyle() === "mono";
  const completedRuns = useMemo(() => (runs ?? []).filter((r) => r.status === "COMPLETED").length, [runs]);

  const modeSwitch = (
            <Segmented
              label="Backtest mode"
              value={mode}
              options={[
                { id: "replay", label: "Replay" },
                { id: "lab", label: "Strategy lab" },
              ]}
              onChange={setMode}
            />
  );
  const askButton = !aiOpen && (
              <button
                type="button"
                onClick={() => toggleAi(true)}
                className="reveal press sheen ml-auto flex items-center gap-2 rounded-full bg-fg/[0.08] px-4 py-1.5 text-label font-medium text-ex-text hover:bg-fg/[0.12]"
                style={{ "--i": 2 } as React.CSSProperties}
              >
                <AiAvatar className="size-5" />
                Build with TradingGurukul AI
              </button>
  );
  const workspace = (
          <div className={`items-start gap-5 @4xl:grid-cols-[minmax(320px,370px)_minmax(0,1fr)] ${mode === "replay" ? "hidden" : "grid"}`}>
            <aside className="surface spotlight spotlight--edge min-w-0 rounded-2xl @4xl:sticky @4xl:top-4">
              <div className="flex items-center gap-2 px-4 pt-4">
                <Segmented
                  label="Strategy panel"
                  value={leftTab}
                  options={[
                    { id: "build", label: "Strategy" },
                    { id: "runs", label: `Runs${runs?.length ? ` · ${runs.length}` : ""}` },
                  ]}
                  onChange={setLeftTab}
                />
              </div>
              <div className="p-4">
                {leftTab === "build" ? (
                  <StrategyBuilder
                    value={builder}
                    onChange={(b) => {
                      setBuilder(b);
                      setBuilderError(null);
                    }}
                    settings={settings}
                    onSettingsChange={setSettings}
                    strategies={strategies}
                    onLoadStrategy={(id) => void loadStrategy(id)}
                    onRun={() => void runBacktest()}
                    onAskAi={improveWithAi}
                    running={starting}
                    error={builderError}
                    fromAi={fromAi}
                  />
                ) : runs === null ? (
                  <div className="space-y-2">
                    {[0, 1, 2, 3].map((i) => (
                      <Skeleton key={i} className="h-12 w-full rounded-xl" />
                    ))}
                  </div>
                ) : runs.length === 0 ? (
                  <p className="py-8 text-center text-body text-ex-muted">No runs yet. Build a strategy and press Run backtest.</p>
                ) : (
                  <div className="-mx-1 max-h-[70vh] space-y-0.5 overflow-y-auto px-1">
                    {runs.map((r) => (
                      <RunRow key={r.id} run={r} selected={r.id === selectedId} onSelect={() => select(r.id)} />
                    ))}
                  </div>
                )}
              </div>
            </aside>

            <section className="min-w-0" aria-label="Backtest analysis">
              {runError ? (
                <section className="surface rounded-2xl px-6 py-10 text-center">
                  <p className="text-body text-ex-down">{runError}</p>
                  <Button className="mt-3" size="sm" onClick={() => select(null)}>
                    Close
                  </Button>
                </section>
              ) : !selectedId ? (
                runs === null ? (
                  <Skeleton className="h-[420px] w-full rounded-2xl" />
                ) : (
                  <EmptyLab onAsk={ask} />
                )
              ) : !run ? (
                <Skeleton className="h-[420px] w-full rounded-2xl" />
              ) : (
                <div key={run.id} className="reveal-fade">
                  <RunHeader run={run} onCancel={() => void cancel()} onLoadRules={loadRunRules} />
                  {isActive(run.status) ? (
                    <RunProgress run={run} />
                  ) : run.status !== "COMPLETED" ? (
                    <RunFailed run={run} />
                  ) : analysis ? (
                    <AnalysisView
                      run={run}
                      analysis={analysis}
                      onExplain={() => ask("Explain the full analysis of this backtest: what the verdict means, which checks matter most, and the one change I should test next.")}
                      onAsk={ask}
                    />
                  ) : (
                    <div className="space-y-4">
                      <Skeleton className="h-56 w-full rounded-2xl" />
                      <div className="grid grid-cols-4 gap-3">
                        {[0, 1, 2, 3].map((i) => (
                          <Skeleton key={i} className="h-20 w-full rounded-2xl" />
                        ))}
                      </div>
                      <Skeleton className="h-[340px] w-full rounded-2xl" />
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
  );

  return (
    <div className="flex h-full min-h-0">
      {mono ? (
        <MonoFrame title="Backtest" icon="backtest" className="min-w-0 flex-1" actions={askButton} tabs={modeSwitch}>
          <div className="mono-body @container">{workspace}</div>
        </MonoFrame>
      ) : (
        <div className="relative min-w-0 flex-1 overflow-y-auto">
          <div className="pointer-events-none absolute inset-x-0 top-0 h-[260px]">
            <Aurora intensity="soft" />
          </div>
          <div className="@container relative z-10 mx-auto max-w-[1560px] px-6 pb-24 pt-8 max-md:px-4">
            <header className="mb-4 flex flex-wrap items-end gap-4">
              <div className="min-w-0">
                <h1 className="reveal text-shine font-display text-title font-semibold tracking-[-0.018em]">Backtest</h1>
                <p className="reveal mt-1 text-body text-ex-muted" style={{ "--i": 1 } as React.CSSProperties}>
                  {mode === "replay" ? (
                    "Replay real history candle by candle and practise trading it by hand."
                  ) : (
                    <>
                      Build a strategy, test it on real history, and see exactly how robust it is.
                      {completedRuns > 0 && ` ${completedRuns} completed run${completedRuns === 1 ? "" : "s"}.`}
                    </>
                  )}
                </p>
              </div>

              {askButton}
            </header>

            <div className="reveal mb-5" style={{ "--i": 2 } as React.CSSProperties}>
              {modeSwitch}
            </div>
            {workspace}
          </div>
        </div>
      )}

      {aiOpen && (
        <aside className="reveal-fade w-[380px] shrink-0 border-l border-ex-border max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-30 max-lg:w-[min(380px,100%)] max-lg:shadow-2xl">
          <BacktestAiPanel
            onClose={() => toggleAi(false)}
            context={run?.strategy.name ? `"${run.strategy.name}"` : "my latest backtest"}
            replay={
              mode === "replay"
                ? {
                    suggestions: [
                      "How should I use a replay session to practise a breakout setup?",
                      "How much should I risk per trade on a 10,000 account, and why?",
                      "What should I write in my journal after each replay trade?",
                      "Give me a simple pre-trade checklist for manual backtesting",
                    ],
                  }
                : undefined
            }
          />
        </aside>
      )}
    </div>
  );
}
