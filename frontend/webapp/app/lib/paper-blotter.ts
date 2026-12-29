import { fetchPaperInstrument } from "./api/paper";
import { priceAtTick } from "./paper-sizing";
import type { Order } from "./types";

export function triggerPriceOf(order: Order) {
  return order.stopPrice ?? (order.type === "stop" ? order.price : null);
}

export function decimalText(value: number) {
  return value.toFixed(12).replace(/\.?0+$/, "");
}

export function snapQuantity(quantity: number, step: number) {
  return priceAtTick(quantity, decimalText(step));
}

export type PaperTradeRules = {
  tickSize: number;
  quantityStep: number;
  minQuantity: number;
  contractSize: number | null;
  pipSize: number | null;
  conversionRate: number | null;
  typicalSpread: number | null;
};

const rules = new Map<string, { until: number; result: Promise<PaperTradeRules> }>();

export function paperTradeRules(accountId: string, exchange: string, symbol: string): Promise<PaperTradeRules> {
  if (exchange !== "BINANCE" && exchange !== "FOREX") return Promise.reject(new Error("This market has no paper trading size rules."));
  const key = `${accountId}:${exchange}:${symbol}`;
  const cached = rules.get(key);
  if (cached && cached.until > Date.now()) return cached.result;
  const result = fetchPaperInstrument(accountId, symbol, exchange).then((value) => ({
    tickSize: Number(value.tickSize),
    quantityStep: Number(value.quantityStep),
    minQuantity: Number(value.minQuantity),
    contractSize: value.contractSize == null ? null : Number(value.contractSize),
    pipSize: value.pipSize == null ? null : Number(value.pipSize),
    conversionRate: value.conversionRate == null ? null : Number(value.conversionRate),
    typicalSpread: value.typicalSpread == null ? null : Number(value.typicalSpread),
  }));
  const entry = { until: Date.now() + 15_000, result };
  rules.set(key, entry);
  void result.catch(() => { if (rules.get(key) === entry) rules.delete(key); });
  return result;
}
