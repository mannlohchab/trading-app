import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { humanizeApiError } from "../lib/api/client";
import { exchangeOf } from "../lib/api/market";
import { accountOrderIssue, fetchPaperInstrument, MARKET_BUFFER, moneyUnit, type PaperInstrument } from "../lib/api/paper";
import { formatPrice, formatQty, formatUsd } from "../lib/format";
import { defaultStopDistance, entryFor, entryMisplaced, mirrorPrice, movedLevel, protectionLevel } from "../lib/order-plan";
import { baseAsset } from "../lib/marketAssets";
import { setOrderDraft, useOrderDraft } from "../lib/order-draft";
import {
  costsPerUnit, moneyAtPrice, onStep, orderEffect, positiveDecimal, priceAtTick, protectionPrice, sizeByRisk,
  type ProtectionUnit,
} from "../lib/paper-sizing";
import { stepDecimals } from "../lib/pricePrecision";
import { useTerminal } from "../lib/terminal-bridge/bridge";
import { useQuote, useTradingStore, type ActionResult } from "../lib/trading-store";
import type { OrderType, PaperExchange, Side, TimeInForce } from "../lib/types";
import { AccountSelect } from "./AccountSelect";
import { AccountMargin, MarginCallNotice } from "./portfolio/AccountMargin";
import { Caret, CloseIcon } from "./ui/Icon";
import { IconButton } from "./ui/IconButton";
import { useToast } from "./ui/Toast";

const TYPE_LABEL: Record<OrderType, string> = {
  market: "Market", limit: "Limit", stop: "Stop", "stop-limit": "Stop limit",
};
const TIF_LABEL: Record<TimeInForce, string> = {
  GTC: "Good till canceled (GTC)", DAY: "Day (5 p.m. New York)", GTD: "Until a date",
  IOC: "Fill now, cancel the rest (IOC)", FOK: "Fill all now or cancel (FOK)",
};
/** Percent of the balance put at risk by one press. */
const RISK_PRESETS = ["0.5", "0.75", "1", "2", "3", "5"];
const SELECT = "h-9 w-full rounded border border-ex-field bg-ex-bg px-2 text-body text-ex-text focus:border-ex-accent";
const SEGMENTS = "flex overflow-hidden rounded-lg border border-ex-border";
const NOTICE = "rounded-lg border border-ex-border bg-ex-panel-2 px-3 py-2 text-body text-ex-text";
const quoteMaxAge = (exchange: PaperExchange) => exchange === "FOREX" ? 60_000 : 15_000;

function usePaperInstrument(accountId: string | undefined, symbol: string, exchange: PaperExchange | null, settings: string) {
  const [snapshot, setSnapshot] = useState<{
    key: string; instrument?: PaperInstrument; error?: string; checkedAt: number;
  }>();
  const key = `${accountId}:${exchange}:${symbol}:${settings}`;
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!accountId || !exchange) return;
    const abort = new AbortController();
    let pending = false;
    const load = async () => {
      if (pending || document.visibilityState === "hidden") return;
      pending = true;
      try {
        const instrument = await fetchPaperInstrument(accountId, symbol, exchange, abort.signal);
        if (!abort.signal.aborted) setSnapshot({ key, instrument, checkedAt: Date.now() });
      } catch (err) {
        if (!abort.signal.aborted) setSnapshot((prev) => ({
          key, instrument: prev?.key === key ? prev.instrument : undefined,
          checkedAt: prev?.key === key ? prev.checkedAt : 0, error: humanizeApiError(err),
        }));
      } finally {
        pending = false;
      }
    };
    void load();
    const timer = window.setInterval(load, 15_000);
    document.addEventListener("visibilitychange", load);
    return () => {
      abort.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [accountId, exchange, key, symbol, retry]);
  return { ...(snapshot?.key === key ? snapshot : undefined), reload: () => setRetry((n) => n + 1) };
}

export function OrderForm({ onClose }: { onClose?: () => void }) {
  const { symbol } = useTradingStore();
  const exchange = exchangeOf(symbol);
  // Not keyed by account: a typed order stays when the trader switches accounts.
  return <OrderTicket key={`${exchange}:${symbol}`} exchange={exchange} onClose={onClose} />;
}

function OrderTicket({ exchange: market, onClose }: { exchange: string; onClose?: () => void }) {
  const { symbol, account, accounts, accountId, accountError, accountStale, placeOrder, orderSideFocus, setOrderSideFocus } = useTradingStore();
  const { ticker } = useQuote();
  const { toast } = useToast();
  const terminal = useTerminal();
  const exchange = market === "FOREX" || market === "BINANCE" ? market : null;
  const settings = `${account?.accountType}:${account?.forexLeverage}:${account?.cryptoLeverage}`;
  const { instrument, error: instrumentError, checkedAt = 0, reload } = usePaperInstrument(account?.id, symbol, exchange, settings);
  const [side, setSide] = useState<Side>(orderSideFocus);
  const [type, setType] = useState<OrderType>("market");
  const [amount, setAmount] = useState("");
  const [limitPrice, setLimitPrice] = useState("");
  const [stopPrice, setStopPrice] = useState("");
  const [reduceOnly, setReduceOnly] = useState(false);
  const [stopOn, setStopOn] = useState(false);
  const [targetOn, setTargetOn] = useState(false);
  const [trailOn, setTrailOn] = useState(false);
  const [stopLoss, setStopLoss] = useState("");
  const [takeProfit, setTakeProfit] = useState("");
  const [stopUnit, setStopUnit] = useState<ProtectionUnit>("price");
  const [targetUnit, setTargetUnit] = useState<ProtectionUnit>("price");
  const [trailing, setTrailing] = useState("");
  /** Size worked out from the risk and the stop loss, instead of typed. */
  const [byRisk, setByRisk] = useState(false);
  const [risk, setRisk] = useState("1");
  const [riskUnit, setRiskUnit] = useState<"percent" | "money">("percent");
  const [basis, setBasis] = useState<"initial" | "current">("initial");
  const [moreOpen, setMoreOpen] = useState(false);
  const [costsOpen, setCostsOpen] = useState(false);
  const [tif, setTif] = useState<TimeInForce>("GTC");
  const [expiry, setExpiry] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [serverError, setServerError] = useState<Extract<ActionResult, { ok: false }> | null>(null);
  const [closedRequest, setClosedRequest] = useState<{ at: number; nextOpen?: string }>();
  const [submitting, setSubmitting] = useState(false);
  const sending = useRef(false);
  const errorsId = useId();
  const draft = useOrderDraft();

  // Buy / Sell pressed elsewhere, such as on the chart. A draft below sets both itself.
  useEffect(() => { if (orderSideFocus !== side) changeSide(orderSideFocus); }, [orderSideFocus]);
  // What the server said was about the other account.
  useEffect(() => { setServerError(null); setClosedRequest(undefined); }, [accountId]);
  useEffect(() => {
    if (!draft || draft.symbol !== symbol) return;
    setSide(draft.side);
    setOrderSideFocus(draft.side);
    setType(draft.type);
    setTif("GTC");
    if (draft.price && draft.type === "limit") setLimitPrice(draft.price);
    if (draft.price && draft.type === "stop") setStopPrice(draft.price);
    const held = account?.positions.find((p) => p.symbol === symbol && (p.exchange ?? "BINANCE") === exchange);
    if (draft.suggested && orderEffect(draft.side, 0, held, false).opposite) {
      clearExits();
    } else if (draft.stopLoss && draft.takeProfit) {
      setReduceOnly(false);
      setStopOn(true);
      setStopUnit("price");
      setStopLoss(draft.stopLoss);
      setTargetOn(true);
      setTargetUnit("price");
      setTakeProfit(draft.takeProfit);
      // The stop makes sizing by risk possible; a size already typed stays.
      if (!amount) {
        setByRisk(true);
        if (!positiveDecimal(risk)) setRisk("1");
      }
    } else {
      moveExits(draft.side, fillAt(draft.side, Number(draft.price) || undefined, draft.type === "limit"));
    }
    setServerError(null);
    setOrderDraft(null);
  }, [draft, symbol, setOrderSideFocus]);

  const tick = instrument?.tickSize ?? "0.01";
  const quantityStep = instrument?.quantityStep ?? "1";
  const precision = instrument ? stepDecimals(tick) : ticker.pricePrecision;
  const base = instrument?.baseAsset ?? baseAsset(symbol);
  const currency = moneyUnit(instrument?.accountCurrency ?? account?.currency);
  const priceUnit = instrument ? moneyUnit(instrument.quoteAsset) : undefined;
  const contract = Number(instrument?.contractSize);
  const pip = Number(instrument?.pipSize);
  const rate = Number(instrument?.conversionRate);
  const free = account?.available ?? 0;
  const showMoney = (value: number | null | undefined) => value == null ? "—" : `${formatUsd(value, 2)} ${currency}`;

  const current = ticker.symbol === symbol;
  const last = current ? ticker.last : 0;
  const liveBid = current ? ticker.bid : 0;
  const liveAsk = current ? ticker.ask : 0;
  const typicalSpread = Number(instrument?.typicalSpread);
  const indicative = market === "FOREX" && !(liveBid > 0 && liveAsk > liveBid) && typicalSpread > 0 && last > 0;
  const bid = liveBid || (market === "FOREX" ? last : 0);
  // The account pays at least its typical spread, even when the market's own is tighter.
  const ask = market === "FOREX" && bid > 0 && typicalSpread > 0 ? Math.max(liveAsk, bid + typicalSpread) : liveAsk;
  const fresh = last > 0 && exchange && (!ticker.time || Date.now() - ticker.time <= quoteMaxAge(exchange));
  const recentlyRejected = closedRequest && checkedAt <= closedRequest.at;
  const closed = instrument?.marketOpen === false || !!recentlyRejected;
  const nextOpen = (recentlyRejected && closedRequest.nextOpen) || instrument?.nextOpen;
  const reopening = nextOpen && Number.isFinite(Date.parse(nextOpen))
    ? new Date(nextOpen).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    : null;

  const hasLimit = type === "limit" || type === "stop-limit";
  const hasTrigger = type === "stop" || type === "stop-limit";
  const limit = positiveDecimal(limitPrice);
  const trigger = positiveDecimal(stopPrice);
  const touch = (side === "buy" ? ask : bid) || last;
  const reference = hasLimit ? limit : hasTrigger ? trigger : touch;
  const slippage = (instrument?.slippageBps ?? 0) / 10_000;
  const direction = side === "buy" ? 1 : -1;
  /** The fill to expect at a price: a limit's own, else with slippage. Without a price, at the market. */
  const fillAt = (of: Side, price = (of === "buy" ? ask : bid) || last, exact = false) => {
    if (!(price > 0) || exact) return price;
    return Number(priceAtTick(price * (1 + slippage * (of === "buy" ? 1 : -1)), tick, of));
  };
  const entry = fillAt(side, reference, hasLimit);
  const position = account?.positions.find((p) => p.symbol === symbol && (p.exchange ?? "BINANCE") === exchange);
  const { opposite } = orderEffect(side, 0, position, reduceOnly);
  const pricing = {
    price: reference,
    conversionRate: rate,
    leverage: (!opposite && position?.leverage) || instrument?.leverage || 1,
    commissionPercent: Number(instrument?.commissionPercent ?? 0),
    commissionPerLot: Number(instrument?.commissionPerLot ?? 0),
    contractSize: contract,
  };
  const cost = costsPerUnit(pricing);
  const reservation = costsPerUnit({ ...pricing, price: reference * (hasLimit ? 1 : 1 + MARKET_BUFFER) });

  const stop = protectionPrice(positiveDecimal(stopLoss), stopUnit, entry, pip, tick, side, "stop");
  const target = protectionPrice(positiveDecimal(takeProfit), targetUnit, entry, pip, tick, side, "target");
  const trail = priceAtTick(positiveDecimal(trailing) * (pip || 1), tick);
  const stopWrong = !Number(stop) || Number(stop) <= 0 || direction * (entry - Number(stop)) <= 0;
  const targetWrong = !Number(target) || Number(target) <= 0 || direction * (Number(target) - entry) <= 0;
  const riskValue = positiveDecimal(risk);
  const balance = (basis === "initial" ? account?.startingBalance : account?.cashBalance) ?? 0;
  const riskBudget = riskUnit === "percent" ? balance * riskValue / 100 : riskValue;
  const automatic = byRisk && !reduceOnly;
  const sized = automatic && !stopWrong && rate > 0 && reference > 0
    ? sizeByRisk({
        ...pricing, price: reference * (hasLimit ? 1 : 1 + MARKET_BUFFER),
        entry, stop: Number(stop), risk: riskBudget, freeMargin: free, step: quantityStep,
        closingQuantity: opposite?.size, maxQuantity: instrument?.maxQuantity == null ? undefined : Number(instrument.maxQuantity),
      })
    : null;
  const units = automatic ? sized?.units ?? 0 : positiveDecimal(amount) * (contract || 1);
  const quantity = units.toFixed(stepDecimals(quantityStep)).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  const effect = orderEffect(side, Number(quantity), position, reduceOnly);
  const estimatedFee = cost.commission * (effect.opening + effect.closing);
  const needed = reservation.margin * effect.opening + (reduceOnly ? 0 : reservation.commission * units);
  const ratio = !stopWrong && !targetWrong ? Math.abs(Number(target) - entry) / Math.abs(entry - Number(stop)) : 0;
  const loss = !stopWrong ? moneyAtPrice(entry, Number(stop), effect.opening, rate) : 0;
  const reward = !targetWrong ? moneyAtPrice(entry, Number(target), effect.opening, rate) : 0;

  const validation: Record<string, string> = {};
  if (hasLimit && (!limit || !onStep(limit, tick))) validation.price = `Enter a positive limit price in steps of ${tick}.`;
  if (hasTrigger && (!trigger || !onStep(trigger, tick))) {
    validation.stopPrice = `Enter a positive trigger price in steps of ${tick}.`;
  } else if (hasTrigger && !closed && fresh && direction * (trigger - last) <= 0) {
    validation.stopPrice = side === "buy" ? "A buy stop must be above the current price." : "A sell stop must be below the current price.";
  }
  if (stopOn && stopWrong) validation.stopLoss = !stopLoss ? "Enter a stop loss, or switch it off." : `Use a stop loss ${side === "buy" ? "below" : "above"} the entry price.`;
  if (targetOn && targetWrong) validation.takeProfit = !takeProfit ? "Enter a take profit, or switch it off." : `Use a take profit ${side === "buy" ? "above" : "below"} the entry price.`;
  if (trailOn && !(Number(trail) > 0)) validation.trailingDistance = "Enter a distance of at least one price step.";
  if (automatic && (!riskValue || (riskUnit === "percent" && (riskValue > 100 || !(balance > 0))))) {
    validation.risk = riskUnit === "percent" ? "Enter a percent above 0, up to 100. The account needs a balance." : "Enter a positive risk amount.";
  }
  if (automatic && stopWrong) validation.stopLoss = validation.stopLoss ?? "Set a stop loss to calculate size.";
  if (reduceOnly && !opposite) validation.quantity = "Reduce only needs an opposite position.";
  else if (reduceOnly && units > (opposite?.size ?? 0)) validation.quantity = "Size exceeds the position you can reduce.";
  else if (!Number.isFinite(units) || units <= 0 || units < Number(instrument?.minQuantity) || !onStep(units, quantityStep)) {
    validation.quantity = automatic ? "The risk amount or free margin is too low for the minimum size."
      : contract ? "Enter at least 0.01 lots, in steps of 0.01." : `Enter a positive size in steps of ${quantityStep} ${base}.`;
  } else if (instrument?.maxQuantity != null && units > Number(instrument.maxQuantity)) {
    validation.quantity = `The maximum size is ${formatQty(Number(instrument.maxQuantity) / (contract || 1))} ${contract ? "lots" : base}.`;
  } else if (reference > 0 && units * reference < Number(instrument?.minNotional)) {
    validation.quantity = `The order value must be at least ${instrument?.minNotional} ${priceUnit}.`;
  } else if (needed > free + 1e-8 && account && instrument) {
    validation.quantity = "There is not enough free margin for this order.";
  }
  if (!reduceOnly && (stopOn || targetOn || trailOn) && units > 0 && effect.opening === 0) {
    validation.stopLoss = "Protection needs an order that opens or adds to a position.";
  }
  const expires = Date.parse(expiry);
  if (type !== "market" && tif === "GTD" && !(expires > Date.now())) validation.expiresAt = "Choose a date and time in the future.";

  const selected = accounts.find((a) => a.id === account?.id);
  const accountName = account?.name ?? selected?.name;
  const accountIssue = account && accountOrderIssue({
    name: accountName, status: account.status ?? selected?.status, limits: account.limits,
  }, !!position, reduceOnly);
  const immediate = type === "market" || tif === "IOC" || tif === "FOK";
  const blocked = !exchange ? "Paper trading is available for forex, gold and crypto."
    : !account ? accountError || "Loading your paper account…"
    : accountIssue ? accountIssue
    : !instrument ? instrumentError || "Loading trading rules…"
    : accountStale ? "Waiting for updated account balances."
    : closed && immediate ? "Choose an order that can wait for the market to reopen."
    : immediate && !fresh ? "Waiting for a fresh price."
    : !rate ? `Waiting for the ${instrument.quoteAsset} to ${currency} conversion rate.` : null;

  const knownFields = new Set(["price", "stopPrice", "quantity", "stopLoss", "takeProfit", "trailingDistance", "expiresAt", "timeInForce"]);
  const otherErrors = Object.entries(serverError?.fields ?? {}).filter(([field]) => !knownFields.has(field));
  const fieldError = (name: string, show = attempted) => serverError?.fields?.[name] ?? (show ? validation[name] : undefined);
  const serverMessage = serverError?.code === "MARKET_CLOSED"
    ? (closed ? "The market closed before this order could be placed." : "The market was closed. Submit again to retry.")
    : serverError?.error;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAttempted(true);
    setServerError(null);
    if (!exchange || blocked || sending.current) return;
    if (Object.keys(validation).length) {
      if (validation.expiresAt || validation.risk) setMoreOpen(true);
      const form = event.currentTarget;
      requestAnimationFrame(() => form.querySelector<HTMLElement>('[aria-invalid="true"]:not(:disabled)')?.focus());
      return;
    }
    sending.current = true;
    setSubmitting(true);
    try {
      const result = await placeOrder({
        exchange, side, type, quantity, reduceOnly,
        price: hasLimit ? priceAtTick(limit, tick) : undefined,
        stopPrice: hasTrigger ? priceAtTick(trigger, tick) : undefined,
        timeInForce: type === "market" ? undefined : tif,
        expiresAt: type !== "market" && tif === "GTD" ? new Date(expires).toISOString() : undefined,
        stopLoss: !reduceOnly && stopOn ? stop : undefined,
        takeProfit: !reduceOnly && targetOn ? target : undefined,
        trailingDistance: !reduceOnly && trailOn ? trail : undefined,
      });
      const onAccount = accounts.length > 1 && accountName ? ` on ${accountName}` : "";
      if (!result.ok) {
        if (onAccount) toast({ tone: "error", title: `Order rejected${onAccount}`, description: result.error });
        setServerError(result);
        if (result.fields?.timeInForce || result.fields?.expiresAt) setMoreOpen(true);
        if (result.code === "MARKET_CLOSED") {
          setClosedRequest({ at: Date.now(), nextOpen: result.nextOpen });
          reload();
        }
        return;
      }
      toast({ tone: "success", title: (result.order?.status === "filled" ? "Order filled"
        : result.order?.rawStatus === "PARTIALLY_FILLED" ? "Order partly filled" : "Order placed") + onAccount });
      setAmount("");
      setByRisk(false);
      clearExits();
      setAttempted(false);
    } finally {
      sending.current = false;
      setSubmitting(false);
    }
  }

  function clearExits() {
    setStopOn(false); setStopLoss("");
    setTargetOn(false); setTakeProfit("");
    setTrailOn(false); setTrailing("");
  }

  /** Keeps stop loss and take profit as far from the entry as they were, on the right side of it. */
  function moveExits(nextSide: Side, nextEntry: number) {
    if (!(entry > 0 && nextEntry > 0)) return;
    const move = (level: string) => movedLevel(level, entry, nextEntry, nextSide !== side, tick);
    if (stopLoss && stopUnit === "price") setStopLoss(move(stopLoss));
    if (takeProfit && targetUnit === "price") setTakeProfit(move(takeProfit));
  }

  function changeSide(next: Side) {
    if (next === side) return;
    let nextEntry = fillAt(next);
    if (type !== "market") {
      // An entry that waited on the right side of the price for the old side is on the wrong one for the new.
      const flip = last > 0 && reference > 0 && entryMisplaced(next, hasTrigger ? trigger : limit, last, hasTrigger);
      const turn = (price: number) => priceAtTick(mirrorPrice(price, last), tick);
      if (flip && limit) setLimitPrice(turn(limit));
      if (flip && trigger) setStopPrice(turn(trigger));
      nextEntry = fillAt(next, flip ? Number(turn(reference)) : reference, hasLimit);
    }
    moveExits(next, nextEntry);
    setSide(next);
    setOrderSideFocus(next);
    setServerError(null);
  }

  /** The average candle range on the chart decides how far away a first stop or entry is put. */
  function firstDistance() {
    const cell = terminal?.activeCell;
    const bars = cell?.ins?.symbol === symbol ? cell.chart.raw : null;
    return defaultStopDistance(bars, Number(tick), last) + Math.max(0, ask - bid);
  }

  function changeType(next: OrderType) {
    if (next === type) return;
    setType(next);
    if (next === "market" || (next !== "limit" && (tif === "IOC" || tif === "FOK"))) setTif("GTC");
    setServerError(null);
    if (!instrument || !last) return;
    if (next === "market") return moveExits(side, fillAt(side));
    const price = entryFor(side, next !== "limit", last, firstDistance() / 2, tick);
    setLimitPrice(next === "stop" ? "" : price);
    setStopPrice(next === "limit" ? "" : price);
    moveExits(side, fillAt(side, Number(price), next !== "stop"));
  }

  function toggleStop(on: boolean) {
    setStopOn(on);
    setStopUnit("price");
    setStopLoss(on && instrument && entry > 0 ? protectionLevel(side, "stop", entry, firstDistance(), tick) : "");
    if (!on && byRisk) { setByRisk(false); setAmount(""); }
    setServerError(null);
  }

  function toggleTarget(on: boolean) {
    // Twice the stop's distance: a 1:2 plan to start from.
    const distance = stopOn && !stopWrong ? Math.abs(entry - Number(stop)) : firstDistance();
    setTargetOn(on);
    setTargetUnit("price");
    setTakeProfit(on && instrument && entry > 0 ? protectionLevel(side, "target", entry, distance * 2, tick) : "");
    setServerError(null);
  }

  function riskPercent(percent: string) {
    setByRisk(true);
    setRiskUnit("percent");
    setRisk(percent);
    if (!stopOn) toggleStop(true);   // the size is worked out from the distance to the stop
    setServerError(null);
  }

  const sizeText = units > 0 ? String(Number((units / (contract || 1)).toFixed(12))) : "";

  return (
    <form id="paper-order-ticket" onSubmit={onSubmit} onKeyDown={keepEnterFromSubmitting} onClickCapture={releaseFocus} onChange={() => setServerError(null)} noValidate className="flex h-full min-h-0 flex-col bg-ex-panel" aria-label="Order ticket">
      <header className="flex h-[38px] shrink-0 items-center gap-2.5 border-b border-ex-border pl-3 pr-1.5">
        <span className="text-control font-semibold text-ex-text">{symbol}</span>
        <span className="font-mono text-body text-ex-muted">{last > 0 ? formatUsd(last, precision) : "—"}</span>
        <span className="ml-auto text-label text-ex-muted">Paper</span>
        {onClose && <IconButton label="Close trade panel" shortcut="Shift+T" onClick={onClose} autoFocus><CloseIcon /></IconButton>}
      </header>

      <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-3">
        <div className="space-y-1 text-label text-ex-muted">
          <span aria-hidden>Account</span>
          <AccountSelect disabled={submitting} />
        </div>
        {exchange && <>
          <div className={SEGMENTS} role="group" aria-label="Order side">
            <SideButton label="Sell" price={bid} precision={precision} active={side === "sell"} fill="bg-ex-down-strong" onClick={() => changeSide("sell")} />
            <SideButton label="Buy" price={ask} precision={precision} active={side === "buy"} fill="bg-ex-buy" onClick={() => changeSide("buy")} />
          </div>
          {closed && <p className={NOTICE} role="status">Market closed. {reopening ? `Reopens ${reopening} (your local time).` : "Reopening time is unavailable."}</p>}
          {!costsOpen && account && <MarginCallNotice account={account} />}

          {!reduceOnly && <>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-body text-ex-text" role="radiogroup" aria-label="Balance the risk is a percentage of">
              {(["initial", "current"] as const).map((value) => <label key={value} className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap">
                <input type="radio" name={`${errorsId}-basis`} checked={basis === value} onChange={() => setBasis(value)} className="size-4 accent-ex-accent" />
                {value === "initial" ? "Initial balance" : "Current balance"}
              </label>)}
            </div>
            <div className="space-y-1">
              <p className="text-label text-ex-muted">Set risk percentage</p>
              <div className="flex gap-1.5" role="group" aria-label="Risk percentage">
                {RISK_PRESETS.map((n) => <button key={n} type="button" aria-pressed={byRisk && riskUnit === "percent" && Number(risk) === Number(n)}
                  onClick={() => riskPercent(n)}
                  className="h-8 min-w-0 flex-1 rounded-md border border-ex-border text-label text-ex-text hover:bg-ex-panel-2 aria-pressed:border-ex-accent aria-pressed:font-semibold aria-pressed:text-ex-accent-soft">{n}%</button>)}
              </div>
            </div>
            <dl className="flex justify-between gap-2 rounded-lg border border-ex-border bg-ex-bg px-3 py-2">
              <Estimate label="Est. loss" value={loss > 0 ? showMoney(loss) : "—"} tone="text-ex-down" />
              <Estimate label="Est. profit" value={reward > 0 ? showMoney(reward) : "—"} tone="text-ex-up" />
              <Estimate label="R:R ratio" value={ratio > 0 ? `1:${ratio.toFixed(2)}` : "—"} tone="text-ex-text" end />
            </dl>
          </>}

          <div className="space-y-1">
            <p className="text-label text-ex-muted">Type</p>
            <div className={SEGMENTS} role="group" aria-label="Order type">
              {(Object.keys(TYPE_LABEL) as OrderType[]).map((value) => <button key={value} type="button" aria-pressed={type === value} onClick={() => changeType(value)}
                className="h-8 min-w-0 flex-1 whitespace-nowrap text-label text-ex-muted hover:text-ex-text aria-pressed:bg-ex-hover aria-pressed:font-semibold aria-pressed:text-ex-text">{TYPE_LABEL[value]}</button>)}
            </div>
          </div>

          <div className="space-y-1">
            <div className="grid grid-cols-2 items-start gap-2">
              <Field label={contract ? "Lots" : `Units (${base})`} value={automatic ? sizeText : amount}
                onChange={(value) => { setByRisk(false); setAmount(value); }} error={fieldError("quantity", attempted || (!automatic && !!amount))} />
              {hasTrigger
                ? <Field label={hasLimit ? "Trigger price" : "Entry price"} value={stopPrice} onChange={setStopPrice} error={fieldError("stopPrice", attempted || !!stopPrice)} />
                : hasLimit
                  ? <Field label="Entry price" value={limitPrice} onChange={setLimitPrice} error={fieldError("price", attempted || !!limitPrice)} />
                  : <Field label="Entry price" value={touch > 0 ? priceAtTick(touch, tick) : ""} onChange={() => {}} disabled />}
            </div>
            {type === "stop-limit" && <Field label="Limit price" value={limitPrice} onChange={setLimitPrice} error={fieldError("price", attempted || !!limitPrice)} />}
            {contract > 0 && units > 0 && <p className="text-label text-ex-muted">{formatQty(Number(quantity))} {base === "XAU" ? "oz of gold" : `${base} units`}</p>}
            {sized?.marginLimited && sized.units > 0 && <p className="text-label text-ex-muted">Size reduced to fit your free margin.</p>}
            {(position || reduceOnly) && <p className="text-label text-ex-text">{effect.label}</p>}
          </div>

          {!reduceOnly && <div className="space-y-1.5">
            <p className="text-label text-ex-muted">Exits</p>
            <ExitCard label="Stop loss" on={stopOn} onToggle={toggleStop} error={fieldError("stopLoss", attempted || !!stopLoss)}>
              <ProtectionField label="Stop loss" value={stopLoss} unit={stopUnit} setValue={setStopLoss} setUnit={setStopUnit}
                pip={pip} price={stop} currency={priceUnit} error={fieldError("stopLoss", attempted || !!stopLoss)} />
            </ExitCard>
            <ExitCard label="Take profit" on={targetOn} onToggle={toggleTarget} error={fieldError("takeProfit", attempted || !!takeProfit)}>
              <ProtectionField label="Take profit" value={takeProfit} unit={targetUnit} setValue={setTakeProfit} setUnit={setTargetUnit}
                pip={pip} price={target} currency={priceUnit} error={fieldError("takeProfit", attempted || !!takeProfit)} />
            </ExitCard>
            <ExitCard label="Trailing stop" on={trailOn} onToggle={(on) => { setTrailOn(on); setTrailing(""); setServerError(null); }} error={fieldError("trailingDistance")}>
              <Field label={`Distance (${pip ? "pips" : priceUnit ?? "price"})`} value={trailing} onChange={setTrailing}
                error={fieldError("trailingDistance", attempted || !!trailing)} />
            </ExitCard>
          </div>}

          <Disclosure label="More options" open={moreOpen} onOpen={setMoreOpen}>
            <label className="flex cursor-pointer items-center gap-2.5 text-body text-ex-text">
              <Switch checked={reduceOnly} onChange={(on) => {
                setReduceOnly(on);
                if (on) { setByRisk(false); clearExits(); }
              }} />
              Reduce only
            </label>
            {!reduceOnly && <div className="grid grid-cols-2 items-start gap-2">
              <Field label="Custom risk" value={byRisk ? risk : ""} error={fieldError("risk", byRisk)}
                onChange={(value) => { setRisk(value); setByRisk(!!value); if (value && !stopOn) toggleStop(true); }} />
              <Choice label="Risk in" value={riskUnit} onChange={setRiskUnit} options={{ percent: "% of balance", money: currency }} />
            </div>}
            {type !== "market" && <Choice label="Time in force" value={tif} onChange={setTif} error={fieldError("timeInForce")}
              options={type === "limit" ? TIF_LABEL : { GTC: TIF_LABEL.GTC, DAY: TIF_LABEL.DAY, GTD: TIF_LABEL.GTD }} />}
            {type !== "market" && tif === "GTD" && <Field label="Expires (local time)" type="datetime-local" value={expiry} onChange={setExpiry} error={fieldError("expiresAt")} />}
          </Disclosure>

          <Disclosure label="Costs and margin" open={costsOpen} onOpen={setCostsOpen}>
            <dl className="space-y-1">
              <InfoRow label={pip ? "Spread (pips)" : "Spread"} value={ask > 0 && bid > 0 && ask >= bid ? formatPrice((ask - bid) / (pip || 1), pip ? 1 : precision) : "—"} />
              {pip > 0 && <InfoRow label="Value of 1 pip per lot" value={rate ? showMoney(pip * contract * rate) : "—"} />}
              {pip > 0 && units > 0 && rate > 0 && <InfoRow label="Value of 1 pip at this size" value={showMoney(pip * units * rate)} />}
              <InfoRow label="Margin needed" value={units > 0 && rate && reference ? showMoney(cost.margin * effect.opening) : "—"} />
              <InfoRow label="Commission" value={units > 0 && rate && reference ? showMoney(estimatedFee) : "—"} />
              {type === "market" || type === "stop" ? <InfoRow label="Reserved on placement" value={units > 0 && rate && reference ? showMoney(needed) : "—"} /> : null}
              {account?.limits && <>
                <InfoRow label="Open positions" value={`${account.limits.openPositions} / ${account.limits.maxOpenPositions}`} />
                <InfoRow label="Open orders" value={`${account.limits.openOrders} / ${account.limits.maxOpenOrders}`} />
              </>}
            </dl>
            <p className="text-label text-ex-muted">{indicative ? "Estimated ask uses the typical spread. " : ""}Estimated loss and profit are before fees. The actual fill price can change them.</p>
            {account && <AccountMargin account={account} />}
          </Disclosure>
        </>}
      </div>

      <div className="shrink-0 space-y-2 border-t border-ex-border p-3">
        {blocked && <p id={errorsId} className="text-body text-ex-muted" role="status">{blocked}</p>}
        {instrumentError && <button type="button" onClick={reload} className="text-body text-ex-accent-soft underline">Retry trading rules</button>}
        {serverMessage && <div role="alert" className="rounded border border-ex-down/40 px-3 py-2 text-body text-ex-down">
          <p>{serverMessage}</p>
          {otherErrors.map(([name, message]) => message !== serverMessage && <p key={name}>{message}</p>)}
        </div>}
        {exchange && <button
          type="submit"
          disabled={submitting || !!blocked}
          aria-describedby={blocked ? errorsId : undefined}
          className={`press h-10 w-full truncate rounded-lg px-3 text-control font-semibold text-white disabled:opacity-50 ${side === "buy" ? "bg-ex-buy" : "bg-ex-down-strong"}`}
        >
          {submitting ? "Submitting…" : `${side === "buy" ? "Buy" : "Sell"} ${sizeText && `${sizeText}${contract ? " lots" : ""} `}${symbol}`}
        </button>}
      </div>
    </form>
  );
}

/** Only the order button places the order: Enter in a field must not submit, and a held Enter presses once. */
function keepEnterFromSubmitting(event: KeyboardEvent<HTMLFormElement>) {
  if (event.key === "Enter" && (event.repeat || (event.target as HTMLElement).tagName === "INPUT")) event.preventDefault();
}

/** A clicked toggle or radio lets go of the keyboard, so a later arrow or Space can't change the order. */
function releaseFocus(event: MouseEvent<HTMLFormElement>) {
  if (!event.detail) return;   // pressed from the keyboard: focus stays
  setTimeout(() => {
    const el = document.activeElement;
    if (el instanceof HTMLElement && el.matches('button, input[type="checkbox"], input[type="radio"]')) el.blur();
  });
}

function Choice<T extends string>({ label, shortLabel, value, options, onChange, error }: {
  label: string; shortLabel?: string; value: T; options: Partial<Record<T, string>>; onChange: (value: T) => void; error?: string;
}) {
  const id = useId();
  return <label className="block min-w-0 space-y-1 text-label text-ex-muted">
    <span>{shortLabel ?? label}</span>
    <select aria-label={shortLabel ? label : undefined} value={value} onChange={(e) => onChange(e.target.value as T)} className={SELECT} aria-invalid={!!error}
      aria-describedby={error ? id : undefined}>
      {Object.entries(options).map(([key, text]) => <option key={key} value={key}>{String(text)}</option>)}
    </select>
    {error && <span id={id} className="block text-label text-ex-down">{error}</span>}
  </label>;
}

function ProtectionField({ label, value, unit, setValue, setUnit, pip, price, currency, error }: {
  label: string; value: string; unit: ProtectionUnit; setValue: (value: string) => void;
  setUnit: (unit: ProtectionUnit) => void; pip: number; price: string; currency?: string; error?: string;
}) {
  const options: Partial<Record<ProtectionUnit, string>> = pip ? { price: "Price", pips: "Pips" } : { price: "Price", percent: "Percent" };
  return <div>
    <div className="grid grid-cols-[minmax(0,1fr)_5.5rem] items-start gap-2">
      <Field label={`${label} ${unit}`} value={value} onChange={setValue} error={error} />
      <Choice label={`${label} unit`} shortLabel="Unit" value={unit} onChange={(next) => { setUnit(next); setValue(""); }} options={options} />
    </div>
    {unit !== "price" && price && Number(price) > 0 && !error && <p className="text-label text-ex-muted">Price {price} {currency}</p>}
  </div>;
}

function SideButton({ label, price, precision, active, fill, onClick }: {
  label: string; price: number; precision: number; active: boolean; fill: string; onClick: () => void;
}) {
  return (
    <button type="button" aria-pressed={active} onClick={onClick}
      className={`flex h-9 min-w-0 flex-1 items-center justify-center gap-1.5 text-body ${active ? `${fill} font-semibold text-white` : "text-ex-muted hover:text-ex-text"}`}>
      {label}
      <span className="truncate font-mono text-label font-normal">{price > 0 ? formatUsd(price, precision) : "—"}</span>
    </button>
  );
}

function Estimate({ label, value, tone, end }: { label: string; value: string; tone: string; end?: boolean }) {
  return <div className={`min-w-0 ${end ? "text-right" : ""}`}>
    <dt className="text-label text-ex-muted">{label}</dt>
    <dd className={`text-label font-semibold tabular-nums ${value === "—" ? "text-ex-muted" : tone}`}>{value}</dd>
  </div>;
}

function Switch({ checked, onChange }: { checked: boolean; onChange: (on: boolean) => void }) {
  return <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)}
    className="relative h-[18px] w-[34px] shrink-0 cursor-pointer appearance-none rounded-full bg-ex-field transition-colors after:absolute after:left-0.5 after:top-0.5 after:size-3.5 after:rounded-full after:bg-white after:transition-transform checked:bg-ex-accent checked:after:translate-x-4" />;
}

/** One way out of the trade: a switch, and its price once on. An error with the switch off still shows. */
function ExitCard({ label, on, onToggle, error, children }: {
  label: string; on: boolean; onToggle: (on: boolean) => void; error?: string; children: ReactNode;
}) {
  return <div className="rounded-lg border border-ex-border px-3 py-2">
    <label className="flex cursor-pointer items-center gap-2.5 text-body text-ex-text">
      <Switch checked={on} onChange={onToggle} />
      {label}
    </label>
    {on ? <div className="mt-2">{children}</div> : error && <p className="mt-1 text-label text-ex-down">{error}</p>}
  </div>;
}

function Disclosure({ label, open, onOpen, children }: { label: string; open: boolean; onOpen: (open: boolean) => void; children: ReactNode }) {
  return <section className="border-t border-ex-border pt-2.5">
    <button type="button" aria-expanded={open} onClick={() => onOpen(!open)} className="flex w-full items-center justify-between text-body text-ex-muted hover:text-ex-text">
      {label}
      <span className={open ? "rotate-180" : ""}><Caret /></span>
    </button>
    {open && <div className="mt-2.5 space-y-3">{children}</div>}
  </section>;
}

function Field({
  label,
  value,
  onChange,
  onBlur,
  placeholder,
  suffix,
  error = null,
  type = "text",
  disabled,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  suffix?: ReactNode;
  error?: string | null;
  type?: "text" | "datetime-local";
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-1">
      <label htmlFor={id} className="block text-label text-ex-muted">
        {label}
      </label>
      <div className={`flex h-9 overflow-hidden rounded-md border focus-within:border-ex-accent ${error ? "border-ex-down" : "border-ex-field"}`}>
        <input
          id={id}
          value={value}
          type={type}
          disabled={disabled}
          inputMode={type === "text" ? "decimal" : undefined}
          autoComplete="off"
          placeholder={placeholder}
          aria-invalid={error !== null}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => onChange(e.target.value.replace(",", "."))}
          onBlur={onBlur}
          className="min-w-0 flex-1 bg-transparent px-3 font-mono text-control text-ex-text outline-none placeholder:text-ex-muted focus-visible:outline-none disabled:opacity-60"
        />
        {typeof suffix === "string" ? <span className="flex items-center px-3 text-body text-ex-muted">{suffix}</span> : suffix}
      </div>
      {error && (
        <p id={`${id}-error`} className="text-label text-ex-down">
          {error}
        </p>
      )}
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between text-body">
      <dt className="text-ex-muted">{label}</dt>
      <dd className="font-mono font-semibold text-ex-text">{value}</dd>
    </div>
  );
}
