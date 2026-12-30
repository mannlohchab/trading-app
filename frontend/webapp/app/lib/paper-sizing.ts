import { formatPrice, formatQty } from "./format";
import { floorToStep, stepDecimals } from "./pricePrecision";
import type { Position, Side } from "./types";

export type ProtectionUnit = "price" | "pips" | "percent";

/** A typed price or size. A decimal comma becomes a point only where the locale writes it that way, so "65,000" is never read as 65 elsewhere. */
export function typedDecimal(text: string, locale?: string): string {
  return new Intl.NumberFormat(locale).format(1.5).includes(",") ? text.replace(",", ".") : text;
}

export function positiveDecimal(text: string): number {
  const value = Number(text);
  return /^(?:\d+\.?\d{0,12}|\.\d{1,12})$/.test(text.trim()) && Number.isFinite(value) && value > 0 ? value : 0;
}

export function onStep(value: number, step: string): boolean {
  const steps = value / Number(step);
  return Math.abs(steps - Math.round(steps)) <= Math.max(1e-8, Math.abs(steps) * Number.EPSILON * 2);
}

export function priceAtTick(price: number, tick: string, side?: Side): string {
  const steps = price / Number(tick);
  const nearest = Math.round(steps);
  const rounded = side && !onStep(price, tick) ? (side === "buy" ? Math.ceil(steps) : Math.floor(steps)) : nearest;
  return (rounded * Number(tick)).toFixed(stepDecimals(tick));
}

export function protectionPrice(
  value: number, unit: ProtectionUnit, entry: number, pipSize: number, tick: string, side: Side,
  kind: "stop" | "target",
): string {
  if (!value || !entry) return "";
  const distance = unit === "pips" ? value * pipSize : entry * value / 100;
  const sign = (side === "buy") === (kind === "target") ? 1 : -1;
  return priceAtTick(unit === "price" ? value : entry + sign * distance, tick);
}

export function orderEffect(side: Side, quantity: number, position: Position | undefined, reduceOnly: boolean) {
  const direction = side === "buy" ? "long" : "short";
  const opposite = position && position.side !== direction ? position : undefined;
  const closing = Math.min(opposite?.size ?? 0, quantity);
  const opening = reduceOnly ? 0 : Math.max(0, quantity - closing);
  let label: string;
  if (opposite) {
    label = opening > 0
      ? `Close the ${opposite.side} and open a ${direction}.`
      : quantity >= opposite.size ? `Close the ${opposite.side}.` : `Reduce the ${opposite.side}.`;
  } else if (reduceOnly) {
    label = `There is no ${side === "buy" ? "short" : "long"} to reduce.`;
  } else {
    label = position ? `Add to the ${direction}.` : `Open a ${direction}.`;
  }
  return { closing, opening, opposite, label };
}

export interface OrderCosts {
  price: number;
  conversionRate: number;
  leverage: number;
  commissionPercent: number;
  commissionPerLot: number;
  contractSize: number;
}

export function costsPerUnit(input: OrderCosts) {
  const notional = input.price * input.conversionRate;
  return {
    margin: notional / input.leverage,
    commission: notional * input.commissionPercent / 100
      + (input.contractSize > 0 ? input.commissionPerLot / input.contractSize : 0),
  };
}

export function moneyAtPrice(entry: number, exit: number, quantity: number, conversionRate: number) {
  return Math.abs(entry - exit) * quantity * conversionRate;
}

export function sizeByRisk(input: OrderCosts & {
  entry: number;
  stop: number;
  risk: number;
  freeMargin: number;
  step: string;
  maxQuantity?: number;
  closingQuantity?: number;
}) {
  const perUnit = moneyAtPrice(input.entry, input.stop, 1, input.conversionRate);
  const { margin, commission } = costsPerUnit(input);
  const closing = input.closingQuantity ?? 0;
  const budgetForOpening = Math.max(0, input.freeMargin - closing * commission);
  const byRisk = perUnit > 0 ? input.risk / perUnit : 0;
  const byMargin = margin + commission > 0 ? budgetForOpening / (margin + commission) : 0;
  const maximum = (input.maxQuantity ?? Infinity) - closing;
  const units = Number(floorToStep(closing + Math.min(byRisk, byMargin, maximum), input.step));
  if (!(units > closing && input.risk > 0)) return { units: 0, actualRisk: 0, marginLimited: byMargin < byRisk };
  return { units, actualRisk: (units - closing) * perUnit, marginLimited: byMargin < byRisk && byMargin <= maximum };
}

/** The portfolio API returns units. Its history omits exchange on older responses. */
export function formatPaperSize(units: number, symbol: string, exchange?: string): string {
  const contractSize = paperContractSize(symbol, exchange);
  return contractSize ? `${formatQty(units / contractSize)} lots` : formatQty(units);
}

export function paperContractSize(symbol: string, exchange?: string) {
  if (!isForex(symbol, exchange)) return null;
  return symbol.startsWith("XAU") ? 100 : 100_000;
}

function isForex(symbol: string, exchange?: string) {
  return exchange === undefined ? /^[A-Z]{6}$/.test(symbol) && !symbol.endsWith("USDT") : exchange === "FOREX";
}

export function formatPaperPrice(price: number | null, symbol: string, exchange?: string) {
  if (!isForex(symbol, exchange)) return formatPrice(price);
  const precision = symbol.startsWith("XAU") ? 2 : symbol.endsWith("JPY") ? 3 : symbol.endsWith("INR") ? 4 : 5;
  return formatPrice(price, precision);
}
