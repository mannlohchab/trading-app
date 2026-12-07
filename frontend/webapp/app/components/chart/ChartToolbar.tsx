import { useRef, useState, type ReactNode } from "react";
import { formatPct, formatUsd } from "../../lib/format";
import { useQuote, useTradingStore } from "../../lib/trading-store";
import type { Interval } from "../../lib/types";
import { usePriceFlash } from "../../lib/use-price-flash";
import { Logo } from "../Logo";
import { MarketPicker } from "../MarketPicker";
import { useDismiss } from "../ui/dismiss";
import { Caret, Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator, MenuTitle } from "../ui/Menu";
import { Separator } from "../ui/Separator";
import { useTooltip } from "../ui/Tooltip";
import { CHART_TYPES, type ChartType } from "./chart-controller";
import { INDICATORS, type IndicatorId } from "./indicators";
import { LayoutMenu } from "./LayoutMenu";

const MAIN_INDICATORS = INDICATORS.filter((i) => i.pane === "main");
const SUB_INDICATORS = INDICATORS.filter((i) => i.pane === "sub");

/** Intervals shown inline on wide screens; the rest sit behind the caret. */
const PINNED: Interval[] = ["1m", "5m", "15m", "1h", "4h", "1d"];
const MORE: Interval[] = ["30m", "1w"];
const ALL: Interval[] = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];

export const intervalLabel = (iv: Interval) => (iv === "1d" ? "D" : iv === "1w" ? "W" : iv);

export const INTERVAL_NAME: Record<Interval, string> = {
  "1m": "1 minute",
  "5m": "5 minutes",
  "15m": "15 minutes",
  "30m": "30 minutes",
  "1h": "1 hour",
  "4h": "4 hours",
  "1d": "1 day",
  "1w": "1 week",
};

type MenuId = "type" | "indicators" | "intervals";

interface ChartToolbarProps {
  interval: Interval;
  onIntervalChange: (interval: Interval) => void;
  chartType: ChartType;
  onChartTypeChange: (type: ChartType) => void;
  activeIndicators: IndicatorId[];
  onToggleIndicator: (id: IndicatorId) => void;
  /** Opens indicator settings (periods, colours). */
  onIndicatorSettings: () => void;
  onSnapshot: () => void;
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
  /** Symbol search: null when closed, else the text it opens with. */
  picker: string | null;
  onPickerChange: (query: string | null) => void;
  /** Pair overlaid on the chart for comparison, if any. */
  compareSymbol: string | null;
  onCompareOpen: () => void;
  onCompareClear: () => void;
  heatmapOn: boolean;
  onToggleHeatmap: () => void;
  replayActive: boolean;
  onToggleReplay: () => void;
  profileOn: boolean;
  onToggleProfile: () => void;
  /** Account controls, rendered on the right of the toolbar. */
  end?: ReactNode;
}

export function ChartToolbar({
  interval,
  onIntervalChange,
  chartType,
  onChartTypeChange,
  activeIndicators,
  onToggleIndicator,
  onIndicatorSettings,
  onSnapshot,
  fullscreen = false,
  onToggleFullscreen,
  picker,
  onPickerChange,
  compareSymbol,
  onCompareOpen,
  onCompareClear,
  heatmapOn,
  onToggleHeatmap,
  replayActive,
  onToggleReplay,
  profileOn,
  onToggleProfile,
  end,
}: ChartToolbarProps) {
  const { symbol } = useTradingStore();
  const [menu, setMenu] = useState<MenuId | null>(null);
  const intervalsRef = useRef<HTMLDivElement>(null);
  const typeRef = useRef<HTMLDivElement>(null);
  const indicatorsRef = useRef<HTMLDivElement>(null);
  useDismiss(menu !== null, () => setMenu(null), [intervalsRef, typeRef, indicatorsRef]);
  const symbolTip = useTooltip("Symbol search", "Type a name");
  const indicatorsTip = useTooltip("Indicators");

  const toggleMenu = (id: MenuId) => setMenu((current) => (current === id ? null : id));
  const pickInterval = (iv: Interval) => {
    onIntervalChange(iv);
    setMenu(null);
  };
  const moreActive = MORE.includes(interval);

  return (
    <div className="relative flex h-[38px] shrink-0 items-center gap-0.5 border-b border-ex-border bg-ex-panel px-1.5 text-body text-ex-text">
      <button
        type="button"
        {...symbolTip.triggerProps}
        onClick={() => onPickerChange("")}
        aria-label={`Symbol: ${symbol}. Search symbols`}
        className="flex h-7 min-w-0 items-center gap-1.5 rounded px-1.5 text-left hover:bg-ex-panel-2"
      >
        <Logo className="size-[18px] shrink-0 text-white" />
        <span className="truncate text-control font-semibold tracking-tight">{symbol}</span>
        <Caret />
      </button>
      {symbolTip.tooltip}

      <ToolbarQuote />

      <Separator />

      <div ref={intervalsRef} className="relative flex items-center">
        {/* Wide: the common intervals inline, the rest behind a caret. */}
        <div className="hidden items-center lg:flex">
          {PINNED.map((iv) => (
            <IntervalBtn key={iv} active={interval === iv} label={INTERVAL_NAME[iv]} onClick={() => onIntervalChange(iv)}>
              {intervalLabel(iv)}
            </IntervalBtn>
          ))}
          {moreActive && (
            <IntervalBtn active label={INTERVAL_NAME[interval]} onClick={() => toggleMenu("intervals")}>
              {intervalLabel(interval)}
            </IntervalBtn>
          )}
          <IconButton
            label="More intervals"
            shortcut="Type 15, 4h…"
            active={menu === "intervals"}
            aria-haspopup="menu"
            aria-expanded={menu === "intervals"}
            onClick={() => toggleMenu("intervals")}
            className="!w-5"
          >
            <Caret />
          </IconButton>
        </div>
        {/* Narrow: the current interval opens the full list. */}
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={menu === "intervals"}
          aria-label={`Interval: ${INTERVAL_NAME[interval]}`}
          onClick={() => toggleMenu("intervals")}
          className="flex h-7 items-center gap-1 rounded px-1.5 font-medium text-ex-accent hover:bg-ex-panel-2 lg:hidden"
        >
          {intervalLabel(interval)}
          <span className="text-ex-muted">
            <Caret />
          </span>
        </button>
        {menu === "intervals" && (
          <Menu label="Intervals" className="w-44">
            {(inlineIntervalsHidden() ? ALL : MORE).map((iv) => (
              <MenuItem key={iv} label={INTERVAL_NAME[iv]} checked={interval === iv} onSelect={() => pickInterval(iv)} />
            ))}
            <MenuSeparator />
            <div className="px-3 py-1.5 text-micro text-ex-muted">Tip: type 15, 4h or D on the chart</div>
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
          onClick={() => toggleMenu("type")}
        >
          <ChartTypeIcon type={chartType} />
        </IconButton>
        {menu === "type" && (
          <Menu label="Chart type">
            {CHART_TYPES.map((type) => (
              <MenuItem
                key={type.id}
                label={type.label}
                checked={chartType === type.id}
                icon={
                  <span className={chartType === type.id ? "text-ex-accent" : "text-ex-muted"}>
                    <ChartTypeIcon type={type.id} />
                  </span>
                }
                onSelect={() => {
                  onChartTypeChange(type.id);
                  setMenu(null);
                }}
              />
            ))}
          </Menu>
        )}
      </div>

      <Separator />

      <div ref={indicatorsRef} className="relative">
        <button
          type="button"
          {...indicatorsTip.triggerProps}
          aria-haspopup="menu"
          aria-expanded={menu === "indicators"}
          aria-label="Indicators"
          onClick={() => toggleMenu("indicators")}
          className={`flex h-7 items-center gap-1.5 rounded px-2 font-medium ${
            menu === "indicators" ? "bg-ex-panel-2 text-ex-text" : "text-ex-text hover:bg-ex-panel-2"
          }`}
        >
          <IndicatorsIcon />
          <span className="hidden xl:inline">Indicators</span>
          {activeIndicators.length > 0 && (
            <span className="rounded bg-ex-panel-2 px-1 font-mono text-micro text-ex-muted">{activeIndicators.length}</span>
          )}
        </button>
        {menu === null && indicatorsTip.tooltip}
        {menu === "indicators" && (
          <Menu label="Indicators" className="w-64">
            <MenuTitle>On the price chart</MenuTitle>
            {MAIN_INDICATORS.map((indicator) => (
              <MenuItem
                key={indicator.id}
                label={indicator.label}
                hint={indicator.short}
                checked={activeIndicators.includes(indicator.id)}
                onSelect={() => onToggleIndicator(indicator.id)}
              />
            ))}
            <MenuTitle>In a separate pane</MenuTitle>
            {SUB_INDICATORS.map((indicator) => (
              <MenuItem
                key={indicator.id}
                label={indicator.label}
                hint={indicator.short}
                checked={activeIndicators.includes(indicator.id)}
                onSelect={() => onToggleIndicator(indicator.id)}
              />
            ))}
            <MenuSeparator />
            <MenuItem
              label="Indicator settings…"
              icon={
                <span className="text-ex-muted">
                  <SlidersIcon />
                </span>
              }
              onSelect={() => {
                setMenu(null);
                onIndicatorSettings();
              }}
            />
          </Menu>
        )}
      </div>

      <Separator />

      <div className="flex items-center">
        <IconButton label={compareSymbol ? `Compare: ${compareSymbol}` : "Compare or add symbol"} active={compareSymbol !== null} onClick={onCompareOpen}>
          <Icon>
            <circle cx="12" cy="12" r="8.5" />
            <path d="M12 8v8M8 12h8" />
          </Icon>
        </IconButton>
        {compareSymbol && (
          <button
            type="button"
            onClick={onCompareClear}
            aria-label={`Remove ${compareSymbol} comparison`}
            title="Remove comparison"
            className="hidden h-6 items-center gap-1 rounded bg-ex-panel-2 px-1.5 text-micro font-medium text-ex-star hover:text-ex-text md:flex"
          >
            {compareSymbol}
            <span aria-hidden>×</span>
          </button>
        )}
        <IconButton label="Volume profile" active={profileOn} onClick={onToggleProfile}>
          <Icon>
            <path d="M20 4v16" />
            <path d="M20 6h-9M20 10h-13M20 14h-6M20 18h-10" />
          </Icon>
        </IconButton>
        <IconButton label="Liquidity heatmap" active={heatmapOn} onClick={onToggleHeatmap}>
          <Icon>
            <path d="M4 6h7M4 9h10M4 12h6M4 15h9M4 18h5" opacity=".9" />
            <path d="M20 6h-4M20 9h-2M20 12h-6M20 15h-3M20 18h-7" opacity=".5" />
          </Icon>
        </IconButton>
        <IconButton label={replayActive ? "Exit bar replay" : "Bar replay"} active={replayActive} onClick={onToggleReplay}>
          <Icon>
            <path d="M5 4v16" />
            <path d="M19 5l-9 7 9 7V5z" />
          </Icon>
        </IconButton>
      </div>

      <div className="ml-auto flex min-w-0 items-center gap-2 pl-2">
        {end}
        <div className="flex items-center">
          <LayoutMenu />
          <IconButton label="Take a snapshot" shortcut="Alt+S" onClick={onSnapshot}>
            <Icon>
              <path d="M4 8h3l2-2h6l2 2h3v11H4V8z" />
              <circle cx="12" cy="13" r="3.5" />
            </Icon>
          </IconButton>
          <IconButton
            label={fullscreen ? "Exit full screen" : "Full screen"}
            shortcut="Shift+F"
            active={fullscreen}
            onClick={onToggleFullscreen}
          >
            <Icon>
              {fullscreen ? <path d="M9 3v6H3M15 3v6h6M9 21v-6H3M15 21v-6h6" /> : <path d="M8 3H4v4M16 3h4v4M8 21H4v-4M16 21h4v-4" />}
            </Icon>
          </IconButton>
        </div>
      </div>

      <MarketPicker open={picker !== null} initialQuery={picker ?? ""} onClose={() => onPickerChange(null)} />
    </div>
  );
}

/** Below lg the inline interval buttons are hidden, so the menu lists every interval. */
function inlineIntervalsHidden(): boolean {
  return typeof window !== "undefined" && !window.matchMedia("(min-width: 1024px)").matches;
}

/** Last price, 24h change and stream state; the only part of the toolbar that ticks. */
function ToolbarQuote() {
  const { symbol, pricePrecision } = useTradingStore();
  const { ticker, live } = useQuote();
  const flash = usePriceFlash(ticker.symbol === symbol ? ticker.last : 0, symbol);
  if (ticker.symbol !== symbol || !(ticker.last > 0)) return null;
  const up = ticker.changePct24h >= 0;
  return (
    <span className={`hidden shrink-0 items-center gap-1.5 pl-1 font-mono text-body sm:flex ${up ? "text-ex-up" : "text-ex-down"}`}>
      <span className={`rounded-sm px-0.5 ${flash}`}>{formatUsd(ticker.last, pricePrecision)}</span>
      <span>{formatPct(ticker.changePct24h)}</span>
      <LiveDot live={live} />
    </span>
  );
}

function LiveDot({ live }: { live: boolean }) {
  const tip = useTooltip(live ? "Live prices" : "Prices delayed — reconnecting");
  return (
    <>
      <span
        {...tip.triggerProps}
        tabIndex={0}
        role="img"
        aria-label={live ? "Live prices" : "Prices delayed, reconnecting"}
        className={`size-1.5 rounded-full ${live ? "bg-ex-up" : "animate-pulse bg-ex-down"}`}
      />
      {tip.tooltip}
    </>
  );
}

function IntervalBtn({
  active,
  label,
  onClick,
  children,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={label}
      className={`h-7 min-w-7 rounded px-1.5 font-medium transition-colors ${
        active ? "text-ex-accent" : "text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text"
      }`}
    >
      {children}
    </button>
  );
}

function ChartTypeIcon({ type }: { type: ChartType }) {
  switch (type) {
    case "candles":
      return (
        <Icon>
          <rect x="5" y="7" width="4" height="10" rx="0.5" fill="currentColor" stroke="none" />
          <path d="M7 4v3M7 17v3" />
          <rect x="15" y="5" width="4" height="10" rx="0.5" fill="currentColor" stroke="none" />
          <path d="M17 3v2M17 15v5" />
        </Icon>
      );
    case "hollow":
      return (
        <Icon>
          <rect x="5" y="7" width="4" height="10" rx="0.5" />
          <path d="M7 4v3M7 17v3" />
          <rect x="15" y="5" width="4" height="10" rx="0.5" fill="currentColor" stroke="none" />
          <path d="M17 3v2M17 15v5" />
        </Icon>
      );
    case "bars":
      return (
        <Icon>
          <path d="M7 4v16M4 8h3M7 16h3M17 3v15M14 6h3M17 14h3" />
        </Icon>
      );
    case "line":
      return (
        <Icon>
          <path d="M3 17l5-6 4 3 8-9" />
        </Icon>
      );
    case "area":
      return (
        <Icon>
          <path d="M3 17l5-6 4 3 8-9v15H3z" fill="currentColor" fillOpacity=".25" />
          <path d="M3 17l5-6 4 3 8-9" />
        </Icon>
      );
  }
}

function IndicatorsIcon() {
  return (
    <Icon>
      <path d="M4 20V10M9 20V6M14 20v-8M19 20V4" />
      <path d="M3 13l5-5 5 4 7-7" className="text-ex-muted" />
    </Icon>
  );
}

function SlidersIcon() {
  return (
    <Icon size={14}>
      <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
      <circle cx="16" cy="6" r="2" />
      <circle cx="10" cy="12" r="2" />
      <circle cx="18" cy="18" r="2" />
    </Icon>
  );
}
