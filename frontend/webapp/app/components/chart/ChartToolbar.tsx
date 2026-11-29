import { useEffect, useRef, useState, type ReactNode } from "react";
import { baseAsset } from "../../lib/marketAssets";
import { useTradingStore } from "../../lib/trading-store";
import type { Interval } from "../../lib/types";
import { MarketPicker } from "../MarketPicker";
import { CHART_TYPES, type ChartType } from "./chart-controller";
import { INDICATORS, type IndicatorId } from "./indicators";

const MAIN_INDICATORS = INDICATORS.filter((i) => i.pane === "main");
const SUB_INDICATORS = INDICATORS.filter((i) => i.pane === "sub");

/** Intervals shown inline; the rest sit behind the caret. */
const PINNED: Interval[] = ["1m", "5m", "15m", "1h", "4h", "1d"];
const MORE: Interval[] = ["30m", "1w"];

export const intervalLabel = (iv: Interval) => (iv === "1d" ? "D" : iv === "1w" ? "W" : iv);

type MenuId = "type" | "indicators" | "intervals";

interface ChartToolbarProps {
  interval: Interval;
  onIntervalChange: (interval: Interval) => void;
  chartType: ChartType;
  onChartTypeChange: (type: ChartType) => void;
  activeIndicators: IndicatorId[];
  onToggleIndicator: (id: IndicatorId) => void;
  onSnapshot: () => void;
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
}

export function ChartToolbar({
  interval,
  onIntervalChange,
  chartType,
  onChartTypeChange,
  activeIndicators,
  onToggleIndicator,
  onSnapshot,
  fullscreen = false,
  onToggleFullscreen,
}: ChartToolbarProps) {
  const { symbol } = useTradingStore();
  const [menu, setMenu] = useState<MenuId | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (menu === null) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!barRef.current?.contains(event.target as Node)) setMenu(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [menu]);

  const toggleMenu = (id: MenuId) => setMenu((current) => (current === id ? null : id));
  const moreActive = MORE.includes(interval);

  return (
    <div
      ref={barRef}
      className="relative z-20 flex h-11 shrink-0 items-center gap-1.5 border-b border-chart-border bg-chart-panel px-3 text-control text-chart-text"
    >
      <button
        type="button"
        onClick={() => setPickerOpen(true)}
        title="Symbol search"
        className="flex h-8 w-36 items-center gap-2 rounded-md bg-chart-hover px-3 text-left hover:brightness-125"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0 text-chart-muted">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" strokeLinecap="round" />
        </svg>
        <span className="truncate font-semibold">{baseAsset(symbol)}</span>
      </button>

      <Sep />

      <div className="flex items-center">
        {PINNED.map((iv) => (
          <IntervalBtn key={iv} active={interval === iv} onClick={() => onIntervalChange(iv)}>
            {intervalLabel(iv)}
          </IntervalBtn>
        ))}
        {moreActive && (
          <IntervalBtn active onClick={() => toggleMenu("intervals")}>
            {intervalLabel(interval)}
          </IntervalBtn>
        )}
        <div className="relative">
          <button
            type="button"
            title="More intervals"
            onClick={() => toggleMenu("intervals")}
            className="flex h-8 w-6 items-center justify-center rounded text-chart-muted hover:bg-chart-hover hover:text-chart-text"
          >
            <Caret />
          </button>
          {menu === "intervals" && (
            <Menu className="w-32">
              {MORE.map((iv) => (
                <MenuRow
                  key={iv}
                  label={iv === "1w" ? "1 week" : "30 minutes"}
                  checked={interval === iv}
                  onClick={() => {
                    onIntervalChange(iv);
                    setMenu(null);
                  }}
                />
              ))}
            </Menu>
          )}
        </div>
      </div>

      <Sep />

      <div className="relative">
        <IconBtn label="Chart type" active={menu === "type"} onClick={() => toggleMenu("type")}>
          <CandlesIcon />
        </IconBtn>
        {menu === "type" && (
          <Menu>
            {CHART_TYPES.map((type) => (
              <MenuRow
                key={type.id}
                label={type.label}
                checked={chartType === type.id}
                onClick={() => {
                  onChartTypeChange(type.id);
                  setMenu(null);
                }}
              />
            ))}
          </Menu>
        )}
      </div>

      <Sep />

      <div className="relative">
        <button
          type="button"
          onClick={() => toggleMenu("indicators")}
          className={`flex h-8 items-center gap-1.5 rounded-md px-2.5 font-semibold ${
            menu === "indicators" ? "bg-chart-hover text-chart-text" : "text-chart-text hover:bg-chart-hover"
          }`}
        >
          <IndicatorsIcon />
          Indicators
          <span className="text-chart-muted">
            <Caret />
          </span>
        </button>
        {menu === "indicators" && (
          <Menu className="w-64">
            <MenuTitle>On the price chart</MenuTitle>
            {MAIN_INDICATORS.map((indicator) => (
              <MenuRow
                key={indicator.id}
                label={indicator.label}
                hint={`${indicator.short} ${indicator.params}`}
                checked={activeIndicators.includes(indicator.id)}
                onClick={() => onToggleIndicator(indicator.id)}
              />
            ))}
            <MenuTitle>In a separate pane</MenuTitle>
            {SUB_INDICATORS.map((indicator) => (
              <MenuRow
                key={indicator.id}
                label={indicator.label}
                hint={`${indicator.short} ${indicator.params}`}
                checked={activeIndicators.includes(indicator.id)}
                onClick={() => onToggleIndicator(indicator.id)}
              />
            ))}
          </Menu>
        )}
      </div>

      <div className="ml-auto flex items-center gap-0.5">
        <IconBtn label="Take a snapshot" onClick={onSnapshot}>
          <path d="M4 8h3l2-2h6l2 2h3v11H4V8z" />
          <circle cx="12" cy="13" r="3.5" />
        </IconBtn>
        <IconBtn label={fullscreen ? "Exit fullscreen" : "Fullscreen"} active={fullscreen} onClick={onToggleFullscreen}>
          {fullscreen ? (
            <path d="M9 3v6H3M15 3v6h6M9 21v-6H3M15 21v-6h6" />
          ) : (
            <path d="M8 3H4v4M16 3h4v4M8 21H4v-4M16 21h4v-4" />
          )}
        </IconBtn>
      </div>

      <MarketPicker open={pickerOpen} onClose={() => setPickerOpen(false)} />
    </div>
  );
}

function IntervalBtn({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`h-8 min-w-8 rounded-md px-2 font-semibold transition-colors ${
        active ? "text-chart-accent" : "text-chart-muted hover:bg-chart-hover hover:text-chart-text"
      }`}
    >
      {children}
    </button>
  );
}

function Menu({ className = "w-56", children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={`absolute left-0 top-full z-30 mt-1 overflow-hidden rounded-md border border-chart-border bg-chart-panel py-1 shadow-xl shadow-black/50 ${className}`}
    >
      {children}
    </div>
  );
}

function MenuTitle({ children }: { children: ReactNode }) {
  return (
    <div className="px-3 pb-1 pt-1.5 text-micro font-semibold uppercase tracking-wide text-chart-muted">{children}</div>
  );
}

function MenuRow({
  label,
  hint,
  checked,
  onClick,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={checked}
      className={`flex w-full items-center gap-2 px-3 py-2 text-left text-body ${
        checked ? "bg-chart-hover text-chart-text" : "text-chart-muted hover:bg-chart-hover hover:text-chart-text"
      }`}
    >
      <span className="w-3 shrink-0 text-chart-accent">{checked ? "✓" : ""}</span>
      <span className="flex-1">{label}</span>
      {hint && <span className="font-mono text-micro opacity-60">{hint}</span>}
    </button>
  );
}

function Sep() {
  return <div className="mx-1.5 h-6 w-px bg-chart-border" />;
}

function Caret() {
  return (
    <svg width="9" height="9" viewBox="0 0 10 10" fill="currentColor" aria-hidden>
      <path d="M1 3h8L5 8z" />
    </svg>
  );
}

function IconBtn({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={`flex size-8 items-center justify-center rounded-md ${
        active ? "bg-chart-hover text-chart-text" : "text-chart-text/80 hover:bg-chart-hover hover:text-chart-text"
      }`}
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {children}
      </svg>
    </button>
  );
}

function CandlesIcon() {
  return (
    <>
      <rect x="5" y="7" width="4" height="10" rx="0.5" fill="currentColor" stroke="none" />
      <path d="M7 4v3M7 17v3" />
      <rect x="15" y="5" width="4" height="10" rx="0.5" fill="currentColor" stroke="none" />
      <path d="M17 3v2M17 15v5" />
    </>
  );
}

function IndicatorsIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 20V10M9 20V6M14 20v-8M19 20V4" />
      <path d="M3 13l5-5 5 4 7-7" className="text-chart-muted" />
    </svg>
  );
}
