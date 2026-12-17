// The replay's order ticket: buy or sell at the replay's price (or rest a limit / stop order), sized
// either directly or by how much of the balance the trade may lose, with a stop loss and a take
// profit. It shows the risk, the reward and their ratio before anything is placed.
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { formatUsd } from "../../lib/format";
import { orderProblem, quantityForRisk, type OrderKind, type Side } from "../../lib/replay/engine";
import { money } from "../../lib/replay/format";
import { floorSize, formatDistance, formatSize, fromQuantity, toQuantity } from "../../lib/replay/instrument";
import type { ReplaySessionStore, ReplaySnapshot } from "../../lib/replay/session-store";
import { CloseIcon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { Tabs } from "../ui/Tabs";
import { useToast } from "../ui/Toast";

type SizeMode = "risk" | "size";

const TYPES: { id: OrderKind; label: string }[] = [
  { id: "market", label: "Market" },
  { id: "limit", label: "Limit" },
  { id: "stop", label: "Stop" },
];

const parse = (text: string) => (text.trim() === "" ? NaN : Number(text));

export function OrderTicket({ store, snapshot, side, onSideChange, onClose }: { store: ReplaySessionStore; snapshot: ReplaySnapshot; side: Side; onSideChange: (side: Side) => void; onClose: () => void }) {
  const { toast } = useToast();
  const spec = snapshot.spec!;
  const session = snapshot.session!;
  const { price, precision, balance } = snapshot;
  const long = side === "long";

  const [type, setType] = useState<OrderKind>("market");
  const [entryText, setEntryText] = useState("");
  const [sizeMode, setSizeMode] = useState<SizeMode>("risk");
  const [riskText, setRiskText] = useState("1");
  const [sizeText, setSizeText] = useState(spec.sizeUnit === "lots" ? "0.10" : "");
  const [slOn, setSlOn] = useState(true);
  const [slText, setSlText] = useState("");
  const [tpOn, setTpOn] = useState(true);
  const [tpText, setTpText] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** The stop and the target are suggested and follow the price, until the user sets one by hand. */
  const [auto, setAuto] = useState(true);

  const fix = (value: number) => value.toFixed(precision);
  const entry = type === "market" ? (price ?? NaN) : parse(entryText);
  const stopLoss = slOn ? parse(slText) : null;
  const takeProfit = tpOn ? parse(tpText) : null;
  const rate = Number.isFinite(entry) && entry > 0 ? store.rate(entry) : NaN;

  /** A stop 1.5 average candles away and a target twice as far: a starting point, not advice. */
  const suggest = (forSide: Side, from: number) => {
    const range = store.averageRange() ?? from * 0.002;
    const distance = Math.max(range * 1.5, 1 / 10 ** precision);
    const sign = forSide === "long" ? 1 : -1;
    setSlText(fix(from - sign * distance));
    setTpText(fix(from + sign * distance * 2));
  };

  // While the levels are automatic they follow the entry: each new candle moves the stop and the
  // target with the price, so a market order is always sized against a sensible stop. Typing a level
  // (or picking 1R / 2R / 3R) takes over; "Auto" hands them back.
  useEffect(() => {
    if (!auto || !Number.isFinite(entry) || !(entry > 0)) return;
    suggest(side, entry);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, side, entry]);

  // Flipping the side mirrors hand-set levels around the entry.
  const lastSide = useRef(side);
  useEffect(() => {
    if (lastSide.current === side) return;
    lastSide.current = side;
    setError(null);
    if (auto || !Number.isFinite(entry)) return;
    const sl = parse(slText);
    const tp = parse(tpText);
    if (Number.isFinite(sl)) setSlText(fix(2 * entry - sl));
    if (Number.isFinite(tp)) setTpText(fix(2 * entry - tp));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [side]);

  // A resting order needs an entry on the right side of the price: seed one a candle away, once per
  // order type and direction (clearing the field to type a price must not refill it).
  const seededEntryFor = useRef("");
  useEffect(() => {
    if (type === "market") {
      seededEntryFor.current = "";
      return;
    }
    const key = `${type}:${side}`;
    if (price === null || seededEntryFor.current === key) return;
    seededEntryFor.current = key;
    const range = store.averageRange() ?? price * 0.002;
    const below = (type === "limit") === long;
    const seededEntry = price + (below ? -1 : 1) * range;
    setEntryText(fix(seededEntry));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, side, price]);

  const quantity = useMemo(() => {
    if (sizeMode === "size") {
      const size = parse(sizeText);
      return Number.isFinite(size) && size > 0 ? toQuantity(size, spec) : 0;
    }
    if (stopLoss === null || !Number.isFinite(stopLoss) || !Number.isFinite(entry) || !Number.isFinite(rate)) return 0;
    const raw = quantityForRisk({ balance, riskPct: parse(riskText), entry, stop: stopLoss, rate });
    return toQuantity(floorSize(fromQuantity(raw, spec), spec), spec);
  }, [sizeMode, sizeText, riskText, stopLoss, entry, rate, balance, spec]);

  const valid = (level: number | null): level is number => level !== null && Number.isFinite(level) && level > 0;
  const riskAmount = valid(stopLoss) && Number.isFinite(entry) && Number.isFinite(rate) ? Math.abs(entry - stopLoss) * quantity * rate : null;
  const rewardAmount = valid(takeProfit) && Number.isFinite(entry) && Number.isFinite(rate) ? Math.abs(takeProfit - entry) * quantity * rate : null;
  const ratio = riskAmount && rewardAmount ? rewardAmount / riskAmount : null;
  const riskPctOfBalance = riskAmount !== null && balance > 0 ? (riskAmount / balance) * 100 : null;

  const draftProblem =
    price === null
      ? null
      : sizeMode === "risk" && !valid(stopLoss)
        ? "Sizing by risk needs a stop loss."
        : sizeMode === "risk" && quantity === 0 && valid(stopLoss)
          ? "That risk is too small for one step of this pair. Raise the risk or tighten the stop."
          : orderProblem({ side, type, price: entry, quantity, stopLoss: slOn ? (stopLoss ?? NaN) : null, takeProfit: tpOn ? (takeProfit ?? NaN) : null }, price);

  const setTargetAt = (multiple: number) => {
    if (!valid(stopLoss) || !Number.isFinite(entry)) return;
    setAuto(false);
    setTpOn(true);
    setTpText(fix(entry + (long ? 1 : -1) * Math.abs(entry - stopLoss) * multiple));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (draftProblem) return setError(draftProblem);
    const problem = store.placeOrder({ side, type, price: type === "market" ? undefined : entry, quantity, stopLoss: slOn ? stopLoss : null, takeProfit: tpOn ? takeProfit : null });
    if (problem) return setError(problem);
    setError(null);
    // The next ticket starts from suggested levels again.
    setAuto(true);
    toast({
      id: "replay-order",
      tone: "success",
      title: type === "market" ? `${long ? "Bought" : "Sold"} ${formatSize(quantity, spec)}` : `${long ? "Buy" : "Sell"} ${type} placed`,
      description: `${session.symbol} at ${formatUsd(entry, precision)}${riskAmount !== null ? ` · risk ${money(riskAmount)} ${session.currency}` : ""}`,
    });
  };

  const blown = balance <= 0;
  const unit = spec.sizeUnit === "lots" ? "lots" : spec.base;

  return (
    <form onSubmit={submit} noValidate className="flex h-full min-h-0 flex-col bg-ex-panel" aria-label="Order ticket">
      <header className="flex h-[42px] shrink-0 items-center gap-2 border-b border-ex-border pl-4 pr-1.5">
        <h2 className="text-control font-semibold text-ex-text">Order</h2>
        <span className="font-mono text-label text-ex-muted">{price === null ? "—" : formatUsd(price, precision)}</span>
        <IconButton label="Hide the order ticket" className="ml-auto" onClick={onClose}>
          <CloseIcon />
        </IconButton>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <div className="grid grid-cols-2 overflow-hidden rounded-lg border border-ex-border" role="group" aria-label="Direction">
          {(["short", "long"] as const).map((s) => {
            const buy = s === "long";
            const active = side === s;
            return (
              <button
                key={s}
                type="button"
                aria-pressed={active}
                onClick={() => onSideChange(s)}
                className={`press press--soft flex flex-col px-3 py-2 ${buy ? "items-end text-right" : "items-start text-left"} ${
                  active ? (buy ? "bg-ex-up-dim text-ex-up" : "bg-ex-down-dim text-ex-down") : "bg-ex-bg text-ex-text hover:bg-ex-panel-2"
                }`}
              >
                <span className="text-control font-semibold">{buy ? "Buy" : "Sell"}</span>
                <span className="text-micro opacity-80">{buy ? "Long" : "Short"}</span>
              </button>
            );
          })}
        </div>

        <Tabs
          label="Order type"
          items={TYPES}
          value={type}
          onChange={(next) => {
            setType(next);
            setError(null);
          }}
        />

        {type !== "market" && (
          <Field
            label={type === "limit" ? (long ? "Limit price (below the price)" : "Limit price (above the price)") : long ? "Stop price (above the price)" : "Stop price (below the price)"}
            value={entryText}
            onChange={setEntryText}
            onBlur={() => Number.isFinite(parse(entryText)) && setEntryText(fix(parse(entryText)))}
            suffix={spec.quote}
          />
        )}

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-body text-ex-muted">Size</span>
            <div role="group" aria-label="How to size the trade" className="flex rounded-md bg-fg/[0.06] p-0.5 text-micro font-medium">
              {(["risk", "size"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={sizeMode === mode}
                  onClick={() => {
                    // Switching to a fixed size keeps what the risk rule had worked out.
                    if (mode === "size" && quantity > 0) setSizeText(String(Number(fromQuantity(quantity, spec).toFixed(6))));
                    setSizeMode(mode);
                  }}
                  className={`rounded px-2 py-0.5 ${sizeMode === mode ? "bg-ex-raised text-ex-text" : "text-ex-muted hover:text-ex-text"}`}
                >
                  {mode === "risk" ? "Risk %" : spec.sizeUnit === "lots" ? "Lots" : "Units"}
                </button>
              ))}
            </div>
          </div>
          {sizeMode === "risk" ? (
            <>
              <Field label="Risk per trade" hideLabel value={riskText} onChange={setRiskText} suffix="% of balance" />
              <div className="grid grid-cols-4 gap-1" role="group" aria-label="Risk presets">
                {["0.5", "1", "2", "3"].map((pct) => (
                  <button key={pct} type="button" onClick={() => setRiskText(pct)} className={`h-7 rounded border text-label ${riskText === pct ? "border-ex-accent-soft text-ex-text" : "border-ex-border text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text"}`}>
                    {pct}%
                  </button>
                ))}
              </div>
              <p className="font-mono text-label text-ex-muted">{quantity > 0 ? `= ${formatSize(quantity, spec)}` : "Set a stop loss to size the trade"}</p>
            </>
          ) : (
            <Field label="Size" hideLabel value={sizeText} onChange={setSizeText} placeholder={spec.sizeUnit === "lots" ? "0.10" : "0.00"} suffix={unit} />
          )}
        </div>

        <Level
          label="Stop loss"
          on={slOn}
          onToggle={setSlOn}
          value={slText}
          onChange={(v) => {
            setAuto(false);
            setSlText(v);
          }}
          onBlur={() => Number.isFinite(parse(slText)) && setSlText(fix(parse(slText)))}
          suffix={spec.quote}
          note={valid(stopLoss) && Number.isFinite(entry) ? `${formatDistance(entry - stopLoss, entry, spec)}${riskAmount !== null ? ` · lose ${money(riskAmount)} ${session.currency}` : ""}` : "Where the trade is wrong"}
          tone="down"
        />

        <Level
          label="Take profit"
          on={tpOn}
          onToggle={setTpOn}
          value={tpText}
          onChange={(v) => {
            setAuto(false);
            setTpText(v);
          }}
          onBlur={() => Number.isFinite(parse(tpText)) && setTpText(fix(parse(tpText)))}
          suffix={spec.quote}
          note={valid(takeProfit) && Number.isFinite(entry) ? `${formatDistance(takeProfit - entry, entry, spec)}${rewardAmount !== null ? ` · make ${money(rewardAmount)} ${session.currency}` : ""}` : "Where the profit is taken"}
          tone="up"
          extra={
            <div className="grid grid-cols-4 gap-1" role="group" aria-label="Target as a multiple of the risk">
              {[1, 2, 3].map((multiple) => (
                <button key={multiple} type="button" disabled={!valid(stopLoss)} onClick={() => setTargetAt(multiple)} className="h-7 rounded border border-ex-border text-label text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text disabled:opacity-40">
                  {multiple}R
                </button>
              ))}
              <button
                type="button"
                aria-pressed={auto}
                disabled={price === null}
                onClick={() => setAuto(true)}
                title="A stop 1.5 average candles away and a target twice as far, following the price"
                className={`h-7 rounded border text-label disabled:opacity-40 ${auto ? "border-ex-accent-soft text-ex-text" : "border-ex-border text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text"}`}
              >
                Auto
              </button>
            </div>
          }
        />

        <dl className="space-y-1.5 rounded-lg bg-ex-well px-3 py-2.5">
          <Row label="Entry" value={Number.isFinite(entry) ? formatUsd(entry, precision) : "—"} />
          <Row label="Risk" value={riskAmount === null ? "No stop loss" : `${money(riskAmount)} ${session.currency}${riskPctOfBalance !== null ? ` · ${riskPctOfBalance.toFixed(2)}%` : ""}`} valueClass={riskAmount === null ? "text-ex-star" : "text-ex-text"} />
          <Row label="Reward" value={rewardAmount === null ? "—" : `${money(rewardAmount)} ${session.currency}`} />
          <Row label="Reward : risk" value={ratio === null ? "—" : `${ratio.toFixed(2)} : 1`} valueClass={ratio !== null && ratio < 1 ? "text-ex-star" : "text-ex-text"} />
        </dl>

        {snapshot.conversionMissing && (
          <p className="rounded border border-ex-star/40 bg-ex-star/10 px-3 py-2 text-label text-ex-text" role="status">
            The rate that converts {spec.quote} to {session.currency} could not be loaded, so trades cannot be valued right now. Reload the page to try again.
          </p>
        )}
        {blown && (
          <p className="rounded border border-ex-down/40 bg-ex-down/10 px-3 py-2 text-label text-ex-text" role="status">
            The balance is used up. Reset the session from the Analytics view to practise again.
          </p>
        )}
        {error && (
          <p className="rounded border border-ex-down/40 bg-ex-down/10 px-3 py-2 text-body text-ex-down" role="alert">
            {error}
          </p>
        )}
      </div>

      <div className="shrink-0 border-t border-ex-border p-4">
        <button
          type="submit"
          disabled={price === null || blown}
          className={`press press--soft sheen flex w-full flex-col items-center rounded-lg bg-gradient-to-b from-white/[0.1] to-transparent py-2.5 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_1px_2px_color-mix(in_srgb,var(--color-ex-shade)_40%,transparent)] disabled:opacity-50 ${
            long ? "bg-ex-up-strong hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_10px_28px_-10px_rgba(48,209,88,0.7)]" : "bg-ex-down-strong hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_10px_28px_-10px_rgba(255,69,58,0.75)]"
          }`}
        >
          <span className="text-control font-bold leading-tight">
            {long ? "Buy" : "Sell"} {session.symbol}
          </span>
          <span className="font-mono text-label font-medium">
            {quantity > 0 ? formatSize(quantity, spec) : "—"} · {type === "market" ? "at the replay price" : `${type} order`}
          </span>
        </button>
        {draftProblem && !error && <p className="mt-2 text-center text-label text-ex-muted">{draftProblem}</p>}
      </div>
    </form>
  );
}

function Field({
  label,
  hideLabel = false,
  value,
  onChange,
  onBlur,
  placeholder,
  suffix,
  disabled = false,
}: {
  label: string;
  hideLabel?: boolean;
  value: string;
  onChange: (v: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  suffix: ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className={hideLabel ? "sr-only" : "block text-body text-ex-muted"}>
        {label}
      </label>
      <div className={`flex h-9 overflow-hidden rounded border border-ex-field focus-within:border-ex-accent ${disabled ? "opacity-50" : ""}`}>
        <input
          id={id}
          value={value}
          disabled={disabled}
          inputMode="decimal"
          autoComplete="off"
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value.replace(",", ".").replace(/[^0-9.]/g, ""))}
          onBlur={onBlur}
          className="min-w-0 flex-1 bg-transparent px-3 font-mono text-control text-ex-text outline-none placeholder:text-ex-muted"
        />
        <span className="flex items-center whitespace-nowrap px-3 text-label text-ex-muted">{suffix}</span>
      </div>
    </div>
  );
}

function Level({
  label,
  on,
  onToggle,
  value,
  onChange,
  onBlur,
  suffix,
  note,
  tone,
  extra,
}: {
  label: string;
  on: boolean;
  onToggle: (on: boolean) => void;
  value: string;
  onChange: (v: string) => void;
  onBlur: () => void;
  suffix: string;
  note: string;
  tone: "up" | "down";
  extra?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <label htmlFor={id} className="flex cursor-pointer items-center gap-2 text-body text-ex-muted">
          <input id={id} type="checkbox" checked={on} onChange={(e) => onToggle(e.target.checked)} className="size-3.5 accent-[var(--color-ex-accent)]" />
          <span className="flex items-center gap-1.5">
            <span aria-hidden className={`size-1.5 rounded-full ${tone === "up" ? "bg-ex-up" : "bg-ex-down"}`} />
            {label}
          </span>
        </label>
      </div>
      {on && (
        <>
          <Field label={`${label} price`} hideLabel value={value} onChange={onChange} onBlur={onBlur} suffix={suffix} />
          <p className="font-mono text-label text-ex-muted">{note}</p>
          {extra}
        </>
      )}
    </div>
  );
}

function Row({ label, value, valueClass = "text-ex-text" }: { label: string; value: string; valueClass?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 text-body">
      <dt className="text-ex-muted">{label}</dt>
      <dd className={`text-right font-mono font-medium ${valueClass}`}>{value}</dd>
    </div>
  );
}
