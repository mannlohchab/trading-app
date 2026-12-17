// The bar above the replay chart: back to the sessions, the pair and its timeframes (switching keeps
// the replay's moment), chart style and indicators, the account's numbers, and the Replay / Analytics
// switch.
import { useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { pairName } from "../../lib/api/market";
import { money, percent, tone } from "../../lib/replay/format";
import type { ReplaySnapshot } from "../../lib/replay/session-store";
import type { Interval } from "../../lib/types";
import { CHART_TYPES, type ChartType } from "../chart/chart-controller";
import { INTERVAL_NAME, intervalLabel } from "../chart/ChartToolbar";
import { INDICATORS, type IndicatorId } from "../chart/indicators";
import { Segmented } from "../shell/Page";
import { AuroraOrb } from "../ui/Aurora";
import { useDismiss } from "../ui/dismiss";
import { Caret, Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator, MenuTitle } from "../ui/Menu";
import { Separator } from "../ui/Separator";

const MAIN_INDICATORS = INDICATORS.filter((i) => i.pane === "main");
const SUB_INDICATORS = INDICATORS.filter((i) => i.pane === "sub");
const ALL: Interval[] = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];

export type WorkspaceView = "replay" | "analytics";

export function ReplayToolbar({
  snapshot,
  view,
  onViewChange,
  onTimeframe,
  chartType,
  onChartTypeChange,
  indicators,
  onToggleIndicator,
  onIndicatorSettings,
  aiOpen,
  onToggleAi,
  ticketOpen,
  onToggleTicket,
  onShowShortcuts,
}: {
  snapshot: ReplaySnapshot;
  view: WorkspaceView;
  onViewChange: (view: WorkspaceView) => void;
  onTimeframe: (interval: Interval) => void;
  chartType: ChartType;
  onChartTypeChange: (type: ChartType) => void;
  indicators: IndicatorId[];
  onToggleIndicator: (id: IndicatorId) => void;
  onIndicatorSettings: () => void;
  aiOpen: boolean;
  onToggleAi: () => void;
  ticketOpen: boolean;
  onToggleTicket: () => void;
  onShowShortcuts: () => void;
}) {
  const session = snapshot.session!;
  const [menu, setMenu] = useState<"type" | "indicators" | "intervals" | null>(null);
  const intervalsRef = useRef<HTMLDivElement>(null);
  const typeRef = useRef<HTMLDivElement>(null);
  const indicatorsRef = useRef<HTMLDivElement>(null);
  useDismiss(menu !== null, () => setMenu(null), [intervalsRef, typeRef, indicatorsRef]);
  const toggle = (id: NonNullable<typeof menu>) => setMenu((m) => (m === id ? null : id));

  const openPnl = snapshot.equity === null ? null : snapshot.equity - snapshot.balance;
  const returnPct = session.startingBalance > 0 ? ((snapshot.balance - session.startingBalance) / session.startingBalance) * 100 : 0;
  const onChart = view === "replay";

  return (
    <div className="relative flex h-[42px] shrink-0 items-center gap-1 border-b border-ex-border bg-ex-panel px-1.5 text-body text-ex-text">
      <Link
        to="/backtest?mode=replay"
        aria-label="Back to replay sessions"
        title="Back to replay sessions"
        className="press flex h-7 shrink-0 items-center gap-1 rounded px-1.5 text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text"
      >
        <Icon size={15} strokeWidth={1.8}>
          <path d="M15 5l-7 7 7 7" />
        </Icon>
        <span className="hidden text-label font-medium md:inline">Sessions</span>
      </Link>
      <Separator />
      <div className="flex min-w-0 items-baseline gap-2 px-1">
        <span className="shrink-0 text-control font-semibold tracking-tight">{session.symbol}</span>
        <span className="hidden min-w-0 truncate text-label text-ex-muted 2xl:inline">{session.name}</span>
      </div>

      {onChart && (
        <>
          <Separator />
          <div ref={intervalsRef} className="relative flex items-center">
            <div className="hidden items-center 2xl:flex">
              {ALL.map((iv) => (
                <button
                  key={iv}
                  type="button"
                  aria-pressed={snapshot.timeframe === iv}
                  aria-label={INTERVAL_NAME[iv]}
                  disabled={snapshot.busy}
                  onClick={() => onTimeframe(iv)}
                  className={`h-7 min-w-7 rounded px-1.5 font-medium transition-colors disabled:opacity-50 ${
                    snapshot.timeframe === iv ? "text-ex-accent-soft" : "text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text"
                  }`}
                >
                  {intervalLabel(iv)}
                </button>
              ))}
            </div>
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={menu === "intervals"}
              aria-label={`Timeframe: ${INTERVAL_NAME[snapshot.timeframe]}`}
              onClick={() => toggle("intervals")}
              className="flex h-7 items-center gap-1 rounded px-1.5 font-medium text-ex-accent-soft hover:bg-ex-panel-2 2xl:hidden"
            >
              {intervalLabel(snapshot.timeframe)}
              <span className="text-ex-muted">
                <Caret />
              </span>
            </button>
            {menu === "intervals" && (
              <Menu label="Timeframes" className="w-48">
                {ALL.map((iv) => (
                  <MenuItem
                    key={iv}
                    label={INTERVAL_NAME[iv]}
                    checked={snapshot.timeframe === iv}
                    onSelect={() => {
                      setMenu(null);
                      onTimeframe(iv);
                    }}
                  />
                ))}
                <MenuSeparator />
                <div className="px-3 py-1.5 text-micro text-ex-muted">The replay stays at the same moment on every timeframe.</div>
              </Menu>
            )}
          </div>

          <Separator />
          <div ref={typeRef} className="relative">
            <IconButton
              label={`Chart type: ${CHART_TYPES.find((t) => t.id === chartType)?.label ?? ""}`}
              active={menu === "type"}
              tooltip={menu === "type" ? false : "bottom"}
              aria-haspopup="menu"
              aria-expanded={menu === "type"}
              onClick={() => toggle("type")}
            >
              <Icon>
                <rect x="5" y="7" width="4" height="10" rx="0.5" fill="currentColor" stroke="none" />
                <path d="M7 4v3M7 17v3" />
                <rect x="15" y="5" width="4" height="10" rx="0.5" fill="currentColor" stroke="none" />
                <path d="M17 3v2M17 15v5" />
              </Icon>
            </IconButton>
            {menu === "type" && (
              <Menu label="Chart type">
                {CHART_TYPES.map((type) => (
                  <MenuItem
                    key={type.id}
                    label={type.label}
                    checked={chartType === type.id}
                    onSelect={() => {
                      onChartTypeChange(type.id);
                      setMenu(null);
                    }}
                  />
                ))}
              </Menu>
            )}
          </div>
          <div ref={indicatorsRef} className="relative">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={menu === "indicators"}
              aria-label="Indicators"
              onClick={() => toggle("indicators")}
              className={`flex h-7 items-center gap-1.5 rounded px-2 font-medium hover:bg-ex-panel-2 ${menu === "indicators" ? "bg-ex-panel-2" : ""}`}
            >
              <Icon>
                <path d="M4 20V10M9 20V6M14 20v-8M19 20V4" />
              </Icon>
              <span className="hidden xl:inline">Indicators</span>
              {indicators.length > 0 && <span className="rounded bg-ex-panel-2 px-1 font-mono text-micro text-ex-muted">{indicators.length}</span>}
            </button>
            {menu === "indicators" && (
              <Menu label="Indicators" className="w-64">
                <MenuTitle>On the price chart</MenuTitle>
                {MAIN_INDICATORS.map((i) => (
                  <MenuItem key={i.id} label={i.label} hint={i.short} checked={indicators.includes(i.id)} onSelect={() => onToggleIndicator(i.id)} />
                ))}
                <MenuTitle>In a separate pane</MenuTitle>
                {SUB_INDICATORS.map((i) => (
                  <MenuItem key={i.id} label={i.label} hint={i.short} checked={indicators.includes(i.id)} onSelect={() => onToggleIndicator(i.id)} />
                ))}
                <MenuSeparator />
                <MenuItem
                  label="Indicator settings…"
                  onSelect={() => {
                    setMenu(null);
                    onIndicatorSettings();
                  }}
                />
              </Menu>
            )}
          </div>
        </>
      )}

      <div className="ml-auto flex min-w-0 items-center gap-1 pl-2">
        <dl className="hidden items-center gap-4 pr-2 lg:flex">
          <Figure label="Balance" value={money(snapshot.balance)} hint={session.currency} />
          <Figure label="Equity" value={money(snapshot.equity)} className="max-xl:hidden" />
          <Figure label="Open" value={money(openPnl, true)} valueClass={tone(openPnl)} className="max-xl:hidden" />
          <Figure label="Return" value={percent(returnPct, true)} valueClass={tone(returnPct)} />
        </dl>
        <SyncDot sync={snapshot.sync} />
        <Segmented
          label="Workspace view"
          value={view}
          options={[
            { id: "replay", label: "Replay" },
            { id: "analytics", label: `Analytics${snapshot.trades.length ? ` · ${snapshot.trades.length}` : ""}` },
          ]}
          onChange={onViewChange}
        />
        {onChart && (
          <IconButton label={ticketOpen ? "Hide the order ticket" : "Show the order ticket"} shortcut="T" active={ticketOpen} onClick={onToggleTicket}>
            <Icon>
              <rect x="4" y="4" width="16" height="16" rx="2" />
              <path d="M14 4v16" />
            </Icon>
          </IconButton>
        )}
        <IconButton label="Keyboard shortcuts" shortcut="?" onClick={onShowShortcuts}>
          <Icon>
            <rect x="3" y="6" width="18" height="12" rx="2" />
            <path d="M7 10h.01M11 10h.01M15 10h.01M8 14h8" />
          </Icon>
        </IconButton>
        <button
          type="button"
          aria-pressed={aiOpen}
          onClick={onToggleAi}
          className={`press flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-label font-medium ${aiOpen ? "bg-fg/[0.12] text-ex-text" : "text-ex-muted hover:bg-fg/[0.08] hover:text-ex-text"}`}
        >
          <AuroraOrb className="size-3.5" />
          <span className="hidden whitespace-nowrap md:inline">TradingGurukul AI</span>
        </button>
      </div>
    </div>
  );
}

function Figure({ label, value, hint, valueClass = "text-ex-text", className = "" }: { label: string; value: ReactNode; hint?: string; valueClass?: string; className?: string }) {
  return (
    <div className={`flex flex-col whitespace-nowrap leading-tight ${className}`}>
      <dt className="text-tiny uppercase tracking-wide text-ex-muted">{label}</dt>
      <dd className={`font-mono text-label font-semibold ${valueClass}`}>
        {value}
        {hint && <span className="ml-1 font-sans text-tiny font-normal text-ex-muted">{hint}</span>}
      </dd>
    </div>
  );
}

function SyncDot({ sync }: { sync: ReplaySnapshot["sync"] }) {
  const label = sync === "saved" ? "Progress saved" : sync === "saving" ? "Saving…" : "Not saved yet: retrying";
  return (
    <span role="status" aria-label={label} title={label} className="mr-1 flex items-center gap-1.5 text-micro text-ex-muted">
      <span aria-hidden className={`size-1.5 rounded-full ${sync === "saved" ? "bg-ex-up" : sync === "saving" ? "run-pulse bg-ex-star" : "bg-ex-down"}`} />
      {sync === "error" && <span className="text-ex-down">Not saved</span>}
    </span>
  );
}

/** Pair and name, for places that show a session without its toolbar. */
export const sessionTitle = (symbol: string) => `${symbol} · ${pairName(symbol)}`;
