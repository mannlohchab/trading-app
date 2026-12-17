// What a pair is for the replay simulator: how it is sized (lots or units), what a pip is, and how
// profit in the quote currency becomes profit in the session's account currency.
import { isForexExchange } from "../api/market";
import { marketAssets } from "../marketAssets";

/** How quote-currency P&L converts to the account currency. */
export type Conversion =
  /** The quote currency is the account currency (EURUSD in USD, BTCUSDT in USDT). */
  | { kind: "none" }
  /** The base currency is the account currency (USDJPY in USD): divide by this pair's own price. */
  | { kind: "self" }
  /** A cross (EURJPY in USD): convert with another pair's price, divided when `invert` (USDJPY). */
  | { kind: "pair"; symbol: string; invert: boolean };

export interface ContractSpec {
  symbol: string;
  exchange: string;
  base: string;
  quote: string;
  /** Currency the balance and P&L are counted in. */
  currency: string;
  conversion: Conversion;
  /** Trade size is entered in lots (forex, metals) or in units of the base asset. */
  sizeUnit: "lots" | "units";
  /** Units of the base asset in one lot (1 when sized in units). */
  lotSize: number;
  /** Price distance of one pip; null where pips are not used. */
  pipSize: number | null;
  /** Smallest size step in `sizeUnit`. */
  sizeStep: number;
}

const USD_LIKE = new Set(["USD", "USDT", "USDC"]);
/** Pairs quoted the usual way round against the dollar, for converting a cross's quote currency. */
const DIRECT_USD = new Set(["EUR", "GBP", "AUD", "NZD"]);

/**
 * `available` says whether a pair can be loaded (it is in the market list); a cross whose conversion
 * pair is missing keeps its quote currency as the account currency rather than guess a rate.
 */
export function contractSpec(symbol: string, exchange: string, available: (symbol: string) => boolean = () => true): ContractSpec {
  if (isForexExchange(exchange) && symbol.length === 6) {
    const base = symbol.slice(0, 3);
    const quote = symbol.slice(3);
    const metal = base === "XAU" || base === "XAG";
    const sizing = {
      sizeUnit: "lots" as const,
      lotSize: base === "XAU" ? 100 : base === "XAG" ? 5000 : 100_000,
      pipSize: metal ? (base === "XAU" ? 0.1 : 0.01) : quote === "JPY" || quote === "INR" ? 0.01 : 0.0001,
      sizeStep: 0.01,
    };
    const common = { symbol, exchange, base, quote, ...sizing };
    if (USD_LIKE.has(quote)) return { ...common, currency: quote, conversion: { kind: "none" } };
    if (base === "USD") return { ...common, currency: "USD", conversion: { kind: "self" } };
    const direct = DIRECT_USD.has(quote);
    const pair = direct ? `${quote}USD` : `USD${quote}`;
    if (exchange === "FOREX" && available(pair)) return { ...common, currency: "USD", conversion: { kind: "pair", symbol: pair, invert: !direct } };
    return { ...common, currency: quote, conversion: { kind: "none" } };
  }
  if (exchange === "NSE") {
    return { symbol, exchange, base: symbol, quote: "INR", currency: "INR", conversion: { kind: "none" }, sizeUnit: "units", lotSize: 1, pipSize: null, sizeStep: 1 };
  }
  const [base, quote] = marketAssets(symbol) ?? [symbol, "USDT"];
  return { symbol, exchange, base, quote, currency: quote, conversion: { kind: "none" }, sizeUnit: "units", lotSize: 1, pipSize: null, sizeStep: 0.00001 };
}

/** Quote → account currency rate, given this pair's price and (for a cross) the conversion pair's. */
export function conversionRate(conversion: Conversion, price: number, pairPrice: number | null): number {
  switch (conversion.kind) {
    case "none":
      return 1;
    case "self":
      return price > 0 ? 1 / price : NaN;
    case "pair":
      if (pairPrice === null || !(pairPrice > 0)) return NaN;
      return conversion.invert ? 1 / pairPrice : pairPrice;
  }
}

/** Size as typed (lots or units) → units of the base asset. */
export const toQuantity = (size: number, spec: ContractSpec) => size * spec.lotSize;
export const fromQuantity = (quantity: number, spec: ContractSpec) => quantity / spec.lotSize;

/** Rounds a size down to the pair's step, so the ticket never asks for 0.123456 lots. */
export function floorSize(size: number, spec: ContractSpec): number {
  if (!Number.isFinite(size) || size <= 0) return 0;
  const steps = Math.floor(size / spec.sizeStep + 1e-9);
  return Number((steps * spec.sizeStep).toFixed(8));
}

export function formatSize(quantity: number, spec: ContractSpec): string {
  const size = fromQuantity(quantity, spec);
  const text = size.toLocaleString("en-US", { maximumFractionDigits: spec.sizeUnit === "lots" ? 2 : 6 });
  return spec.sizeUnit === "lots" ? `${text} lot${size === 1 ? "" : "s"}` : `${text} ${spec.base}`;
}

/** A price distance in pips ("42.5 pips"), or as a percentage of the price where pips are not used. */
export function formatDistance(distance: number, price: number, spec: ContractSpec): string {
  if (!Number.isFinite(distance)) return "—";
  if (spec.pipSize) return `${(Math.abs(distance) / spec.pipSize).toFixed(1)} pips`;
  return price > 0 ? `${((Math.abs(distance) / price) * 100).toFixed(2)}%` : "—";
}
