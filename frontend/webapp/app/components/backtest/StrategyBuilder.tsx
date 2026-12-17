// The strategy builder in the Backtest space: market, direction, entry rules (all must hold), exit
// rules (any one exits), stop loss / take profit, position size, and the test settings. Controlled:
// the page owns the state so the assistant's drafts can be loaded into it.
import { useEffect, useId, useState, type ReactNode } from "react";
import {
  POPULAR_SYMBOLS,
  TIMEFRAMES,
  exchangeForSymbol,
  type Condition,
  type Indicator,
  type IndicatorType,
  type Operand,
  type Operator,
  type StrategyDefinition,
  type StrategySummary,
  type TestSettings,
  type Timeframe,
} from "../../lib/api/backtest";
import { Segmented } from "../shell/Page";
import { Button } from "../ui/Button";

// ---- Model ----------------------------------------------------------------------------------------

export type BuilderState = {
  name: string;
  symbol: string;
  timeframe: Timeframe;
  direction: "LONG" | "SHORT";
  entry: Condition[];
  exit: Condition[];
  stopLoss: string;
  takeProfit: string;
  size: string;
  /** Advanced fields from an AI draft that the form doesn't edit; kept as they are. */
  extra?: Pick<StrategyDefinition["exit"], "trailingStop" | "partialTakeProfits"> & { pyramiding?: number };
};

export type SettingsState = {
  mode: "candles" | "dates";
  candles: string;
  from: string;
  to: string;
  capital: string;
  commission: string;
  slippage: string;
};

export const DEFAULT_BUILDER: BuilderState = {
  name: "EMA trend follower",
  symbol: "BTCUSDT",
  timeframe: "1h",
  direction: "LONG",
  entry: [{ left: { type: "EMA", period: 20 }, operator: "CROSSES_ABOVE", right: { type: "EMA", period: 50 } }],
  exit: [{ left: { type: "EMA", period: 20 }, operator: "CROSSES_BELOW", right: { type: "EMA", period: 50 } }],
  stopLoss: "3",
  takeProfit: "6",
  size: "20",
};

export const DEFAULT_SETTINGS: SettingsState = { mode: "candles", candles: "1000", from: "", to: "", capital: "10000", commission: "0.1", slippage: "1" };

const INDICATORS: { id: IndicatorType; label: string }[] = [
  { id: "PRICE", label: "Price" },
  { id: "SMA", label: "SMA" },
  { id: "EMA", label: "EMA" },
  { id: "RSI", label: "RSI" },
  { id: "MACD", label: "MACD" },
  { id: "BOLLINGER", label: "Bollinger" },
  { id: "VOLUME", label: "Volume" },
];

const OPERATORS: { id: Operator; label: string }[] = [
  { id: "CROSSES_ABOVE", label: "crosses above" },
  { id: "CROSSES_BELOW", label: "crosses below" },
  { id: "GT", label: "is above" },
  { id: "LT", label: "is below" },
];

function defaultIndicator(type: IndicatorType | "VALUE"): Operand {
  switch (type) {
    case "SMA":
    case "EMA":
      return { type, period: 20 };
    case "RSI":
      return { type, period: 14 };
    case "MACD":
      return { type, fast: 12, slow: 26, signal: 9, line: "MACD" };
    case "BOLLINGER":
      return { type, period: 20, stdDev: 2, band: "LOWER" };
    case "VALUE":
      return { type, value: 30 };
    default:
      return { type };
  }
}

const num = (v: string) => (v.trim() === "" ? undefined : Number(v));

export function toDefinition(s: BuilderState): StrategyDefinition {
  const stopLossPercent = num(s.stopLoss);
  const takeProfitPercent = num(s.takeProfit);
  return {
    market: { exchange: exchangeForSymbol(s.symbol), symbol: s.symbol.toUpperCase().replace(/[^A-Z0-9]/g, ""), timeframe: s.timeframe },
    direction: s.direction,
    entry: { conditions: s.entry, ...(s.extra?.pyramiding ? { pyramiding: s.extra.pyramiding } : {}) },
    exit: {
      conditions: s.exit,
      ...(stopLossPercent !== undefined ? { stopLossPercent } : {}),
      ...(takeProfitPercent !== undefined ? { takeProfitPercent } : {}),
      ...(s.extra?.trailingStop ? { trailingStop: s.extra.trailingStop } : {}),
      ...(s.extra?.partialTakeProfits ? { partialTakeProfits: s.extra.partialTakeProfits } : {}),
    },
    risk: { positionSizePercent: num(s.size) ?? 10 },
  };
}

export function fromDefinition(name: string, d: StrategyDefinition): BuilderState {
  const extra = {
    ...(d.entry.pyramiding ? { pyramiding: d.entry.pyramiding } : {}),
    ...(d.exit.trailingStop ? { trailingStop: d.exit.trailingStop } : {}),
    ...(d.exit.partialTakeProfits ? { partialTakeProfits: d.exit.partialTakeProfits } : {}),
  };
  return {
    name,
    symbol: d.market.symbol,
    timeframe: d.market.timeframe,
    direction: d.direction,
    entry: d.entry.conditions,
    exit: d.exit.conditions,
    stopLoss: d.exit.stopLossPercent?.toString() ?? "",
    takeProfit: d.exit.takeProfitPercent?.toString() ?? "",
    size: String(d.risk.positionSizePercent),
    ...(Object.keys(extra).length ? { extra } : {}),
  };
}

/** UTC midnight of a yyyy-mm-dd date input. */
const dayStart = (date: string) => Date.parse(`${date}T00:00:00Z`);

export function toTestSettings(s: SettingsState): TestSettings | string {
  const base = {
    initialCapital: s.capital.trim() || undefined,
    commissionPercent: s.commission.trim() || undefined,
    slippageTicks: s.slippage.trim() === "" ? undefined : Math.round(Number(s.slippage)),
  };
  if (s.mode === "dates") {
    if (!s.from) return "Choose a start date.";
    const start = dayStart(s.from);
    // The end date is inclusive: the test runs to the following midnight, but never past now.
    const end = Math.min(s.to ? dayStart(s.to) + 86_400_000 : Date.now(), Date.now());
    if (!(end > start)) return "The end date must be after the start date.";
    return { ...base, range: { start, end } };
  }
  const candles = Math.round(Number(s.candles));
  if (!(candles >= 100 && candles <= 50_000)) return "Use between 100 and 50,000 candles.";
  return { ...base, candles };
}

/** Plain-language rule, for summaries and the AI prompt. */
export function describeOperand(o: Operand): string {
  switch (o.type) {
    case "VALUE":
      return String(o.value);
    case "PRICE":
      return "price";
    case "VOLUME":
      return "volume";
    case "SMA":
    case "EMA":
    case "RSI":
      return `${o.type}(${o.period})`;
    case "MACD":
      return `MACD ${o.line.toLowerCase()} (${o.fast}, ${o.slow}, ${o.signal})`;
    case "BOLLINGER":
      return `Bollinger ${o.band.toLowerCase()} (${o.period}, ${o.stdDev})`;
  }
}

export function describeCondition(c: Condition): string {
  return `${describeOperand(c.left)} ${OPERATORS.find((o) => o.id === c.operator)?.label ?? c.operator} ${describeOperand(c.right)}`;
}

// ---- Controls -------------------------------------------------------------------------------------

const fieldClass =
  "h-8 min-w-0 rounded-[7px] border border-ex-border-strong bg-fg/[0.03] px-2 text-body text-ex-text outline-none transition-colors hover:border-ex-field focus:border-ex-accent";

/** A labelled control: the wrapping <label> names the one input inside it. */
function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-label text-ex-muted">{label}</span>
      {children}
      {hint && <span className="text-micro text-ex-faint">{hint}</span>}
    </label>
  );
}

function NumberInput({ value, onChange, label, width = "w-14", suffix }: { value: number | string; onChange: (v: string) => void; label: string; width?: string; suffix?: string }) {
  // What is being typed is kept as text: bound straight to a number, "1." would snap back to "1"
  // and a decimal such as 1.0850 (or a minus sign) could never be entered.
  const [text, setText] = useState(String(value));
  useEffect(() => {
    // Only a change from outside replaces what is typed; an emptied field reads as 0 and stays empty.
    setText((current) => (Number(current) === Number(value) ? current : String(value)));
  }, [value]);
  return (
    <span className="relative inline-flex">
      <input
        aria-label={label}
        value={text}
        inputMode="decimal"
        onChange={(e) => {
          const next = e.target.value.replace(",", ".");
          setText(next);
          // Half-typed numbers ("-", "1e") wait; only something that reads as a number is passed on.
          if (next === "" || Number.isFinite(Number(next))) onChange(next);
        }}
        onBlur={() => setText(String(value))}
        className={`${fieldClass} ${width} font-mono ${suffix ? "pr-5" : ""}`}
      />
      {suffix && <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-micro text-ex-muted">{suffix}</span>}
    </span>
  );
}

function Select<T extends string>({ value, options, onChange, label, className = "" }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; label: string; className?: string }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)} className={`${fieldClass} pr-6 ${className}`}>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function OperandEditor({ value, onChange, allowValue, label }: { value: Operand; onChange: (v: Operand) => void; allowValue: boolean; label: string }) {
  const types = allowValue ? [{ id: "VALUE" as const, label: "Number" }, ...INDICATORS] : INDICATORS;
  const set = (patch: Record<string, unknown>) => onChange({ ...value, ...patch } as Operand);
  const n = (v: string) => (v === "" ? 0 : Number(v));
  return (
    <span className="flex flex-wrap items-center gap-1">
      <Select label={`${label} type`} value={value.type as IndicatorType | "VALUE"} options={types} onChange={(t) => onChange(defaultIndicator(t))} />
      {value.type === "VALUE" && <NumberInput label={`${label} value`} value={value.value} onChange={(v) => set({ value: n(v) })} width="w-16" />}
      {(value.type === "SMA" || value.type === "EMA" || value.type === "RSI" || value.type === "BOLLINGER") && (
        <NumberInput label={`${label} period`} value={value.period} onChange={(v) => set({ period: n(v) })} />
      )}
      {value.type === "BOLLINGER" && (
        <>
          <NumberInput label={`${label} standard deviations`} value={value.stdDev} onChange={(v) => set({ stdDev: n(v) })} width="w-12" />
          <Select label={`${label} band`} value={value.band} onChange={(band) => set({ band })} options={[{ id: "UPPER", label: "upper" }, { id: "MIDDLE", label: "middle" }, { id: "LOWER", label: "lower" }]} />
        </>
      )}
      {value.type === "MACD" && (
        <>
          <NumberInput label={`${label} fast`} value={value.fast} onChange={(v) => set({ fast: n(v) })} width="w-11" />
          <NumberInput label={`${label} slow`} value={value.slow} onChange={(v) => set({ slow: n(v) })} width="w-11" />
          <NumberInput label={`${label} signal`} value={value.signal} onChange={(v) => set({ signal: n(v) })} width="w-11" />
          <Select label={`${label} line`} value={value.line} onChange={(line) => set({ line })} options={[{ id: "MACD", label: "line" }, { id: "SIGNAL", label: "signal" }, { id: "HISTOGRAM", label: "histogram" }]} />
        </>
      )}
    </span>
  );
}

function ConditionList({
  title,
  hint,
  conditions,
  onChange,
  min,
}: {
  title: string;
  hint: string;
  conditions: Condition[];
  onChange: (c: Condition[]) => void;
  min: number;
}) {
  const update = (i: number, c: Condition) => onChange(conditions.map((x, k) => (k === i ? c : x)));
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-label font-semibold text-ex-text">{title}</span>
        <span className="text-micro text-ex-muted">{hint}</span>
      </div>
      {conditions.map((c, i) => (
        <div key={i} className="group relative space-y-1.5 rounded-xl border border-ex-border bg-fg/[0.02] p-2.5 pr-8">
          <OperandEditor label={`${title} ${i + 1} left`} value={c.left} allowValue={false} onChange={(left) => update(i, { ...c, left: left as Indicator })} />
          <Select label={`${title} ${i + 1} operator`} value={c.operator} options={OPERATORS} onChange={(operator) => update(i, { ...c, operator })} className="w-full" />
          <OperandEditor label={`${title} ${i + 1} right`} value={c.right} allowValue onChange={(right) => update(i, { ...c, right })} />
          {conditions.length > min && (
            <button
              type="button"
              aria-label={`Remove ${title.toLowerCase()} rule ${i + 1}`}
              onClick={() => onChange(conditions.filter((_, k) => k !== i))}
              className="press absolute right-1.5 top-1.5 grid size-6 place-items-center rounded-md text-ex-muted hover:bg-fg/[0.08] hover:text-ex-down"
            >
              <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          )}
        </div>
      ))}
      {conditions.length < 5 && (
        <button
          type="button"
          onClick={() => onChange([...conditions, { left: { type: "RSI", period: 14 }, operator: "LT", right: { type: "VALUE", value: 30 } }])}
          className="press w-full rounded-xl border border-dashed border-ex-border-strong py-1.5 text-label text-ex-muted hover:border-ex-field hover:text-ex-text"
        >
          + Add rule
        </button>
      )}
    </div>
  );
}

// ---- Builder --------------------------------------------------------------------------------------

export function StrategyBuilder({
  value,
  onChange,
  settings,
  onSettingsChange,
  strategies,
  onLoadStrategy,
  onRun,
  onAskAi,
  running,
  error,
  fromAi,
}: {
  value: BuilderState;
  onChange: (v: BuilderState) => void;
  settings: SettingsState;
  onSettingsChange: (v: SettingsState) => void;
  strategies: StrategySummary[];
  onLoadStrategy: (id: string) => void;
  onRun: () => void;
  onAskAi: () => void;
  running: boolean;
  error: string | null;
  /** Shown when the assistant's draft was just loaded. */
  fromAi: string | null;
}) {
  const set = (patch: Partial<BuilderState>) => onChange({ ...value, ...patch });
  const setS = (patch: Partial<SettingsState>) => onSettingsChange({ ...settings, ...patch });
  const exchange = exchangeForSymbol(value.symbol);
  const listId = useId();

  return (
    <div className="space-y-5">
      {fromAi && (
        <div className="pop-in flex items-start gap-2 rounded-xl border border-ex-accent/40 bg-ex-accent/10 px-3 py-2 text-label text-ex-text">
          <span aria-hidden className="mt-0.5 size-2 shrink-0 rounded-full bg-[var(--color-aurora-teal)] shadow-[0_0_8px_var(--color-aurora-teal)]" />
          <span>
            TradingGurukul AI loaded <b>{fromAi}</b> into the builder.
          </span>
        </div>
      )}

      {strategies.length > 0 && (
        <Field label="Saved strategies">
          <select aria-label="Load a saved strategy" value="" onChange={(e) => e.target.value && onLoadStrategy(e.target.value)} className={fieldClass}>
            <option value="">Load a saved strategy…</option>
            {strategies.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} · v{s.latestVersion}
              </option>
            ))}
          </select>
        </Field>
      )}

      <Field label="Name">
        <input value={value.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} className={fieldClass} />
      </Field>

      <div className="grid grid-cols-[1fr_auto] gap-2">
        <Field label="Market" hint={exchange === "FOREX" ? "Spot forex · weekend closures handled" : "Binance crypto spot"}>
          <input
            list={listId}
            value={value.symbol}
            onChange={(e) => set({ symbol: e.target.value.toUpperCase() })}
            className={`${fieldClass} font-mono uppercase`}
            spellCheck={false}
          />
        </Field>
        <datalist id={listId}>
          {POPULAR_SYMBOLS.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        <Field label="Timeframe">
          <Select label="Timeframe" value={value.timeframe} options={TIMEFRAMES.map((t) => ({ id: t, label: t }))} onChange={(timeframe) => set({ timeframe })} />
        </Field>
      </div>

      <div className="flex items-center justify-between gap-3">
        <span className="text-label text-ex-muted">Direction</span>
        <Segmented
          label="Direction"
          value={value.direction}
          options={[
            { id: "LONG", label: "Long" },
            { id: "SHORT", label: "Short" },
          ]}
          onChange={(direction) => set({ direction })}
        />
      </div>

      <ConditionList title="Entry" hint="all must be true" conditions={value.entry} min={1} onChange={(entry) => set({ entry })} />
      <ConditionList title="Exit" hint="any one exits" conditions={value.exit} min={0} onChange={(exit) => set({ exit })} />

      <div className="grid grid-cols-3 gap-2">
        <Field label="Stop loss">
          <NumberInput label="Stop loss percent" value={value.stopLoss} onChange={(stopLoss) => set({ stopLoss })} width="w-full" suffix="%" />
        </Field>
        <Field label="Take profit">
          <NumberInput label="Take profit percent" value={value.takeProfit} onChange={(takeProfit) => set({ takeProfit })} width="w-full" suffix="%" />
        </Field>
        <Field label="Size">
          <NumberInput label="Position size percent of equity" value={value.size} onChange={(size) => set({ size })} width="w-full" suffix="%" />
        </Field>
      </div>
      {value.extra && (
        <p className="text-micro text-ex-muted">
          Also keeps the draft's{" "}
          {[value.extra.pyramiding && `up to ${value.extra.pyramiding} entries`, value.extra.trailingStop && "trailing stop", value.extra.partialTakeProfits && "partial take profits"].filter(Boolean).join(", ")}.
        </p>
      )}

      <div className="space-y-3 border-t border-ex-border pt-4">
        <div className="flex items-center justify-between gap-3">
          <span className="text-label font-semibold text-ex-text">Test settings</span>
          <Segmented
            label="History"
            value={settings.mode}
            options={[
              { id: "candles", label: "Last candles" },
              { id: "dates", label: "Dates" },
            ]}
            onChange={(mode) => setS({ mode })}
          />
        </div>
        {settings.mode === "candles" ? (
          <Field label="Closed candles to test" hint="100 to 50,000, ending at the last closed candle">
            <NumberInput label="Candles" value={settings.candles} onChange={(candles) => setS({ candles })} width="w-full" />
          </Field>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <Field label="From (UTC)">
              <input type="date" value={settings.from} onChange={(e) => setS({ from: e.target.value })} className={fieldClass} />
            </Field>
            <Field label="To (UTC, inclusive)">
              <input type="date" value={settings.to} onChange={(e) => setS({ to: e.target.value })} className={fieldClass} />
            </Field>
          </div>
        )}
        <div className="grid grid-cols-3 gap-2">
          <Field label="Capital">
            <NumberInput label="Initial capital" value={settings.capital} onChange={(capital) => setS({ capital })} width="w-full" />
          </Field>
          <Field label="Commission">
            <NumberInput label="Commission percent per side" value={settings.commission} onChange={(commission) => setS({ commission })} width="w-full" suffix="%" />
          </Field>
          <Field label="Slippage">
            <NumberInput label="Slippage in ticks" value={settings.slippage} onChange={(slippage) => setS({ slippage })} width="w-full" suffix="t" />
          </Field>
        </div>
      </div>

      {error && (
        <p role="alert" className="rounded-lg bg-ex-down-dim px-3 py-2 text-label text-ex-down">
          {error}
        </p>
      )}

      <div className="flex gap-2">
        <Button variant="primary" size="lg" className="flex-1" onClick={onRun} disabled={running}>
          {running ? "Starting…" : "Run backtest"}
        </Button>
        <Button size="lg" onClick={onAskAi} title="Ask TradingGurukul AI to improve these rules and test them">
          Improve with AI
        </Button>
      </div>
    </div>
  );
}
