import { exchangeOf } from "./api/market";
import { formatQty } from "./format";
import type { Order, Position } from "./types";

// New account fields may be absent during rollout or on older rows.
type ProtectionFields = {
  stopLoss?: number | null;
  takeProfit?: number | null;
  trailingDistance?: number | null;
};

export type BlotterPosition = Position & ProtectionFields & {
  exchange?: string;
  leverage?: number;
  swap?: number | null;
  conversionRate?: number | null;
  quoteAsset?: string;
};

export type BlotterOrder = Order & ProtectionFields & {
  exchange?: string;
  stopPrice?: number | null;
  expiresAt?: string | number | null;
  parentOrderId?: string | null;
  rawType?: string;
  reduceOnly?: boolean;
  triggeredAt?: string | null;
};

export function contractSizeFor(symbol: string, exchange = exchangeOf(symbol)) {
  return exchange === "FOREX" ? (symbol.startsWith("XAU") ? 100 : 100_000) : null;
}

export function tradeSize(size: number, contractSize: number | null) {
  return contractSize ? `${formatQty(size / contractSize)} lots` : formatQty(size);
}

export function orderKind(order: BlotterOrder): "market" | "limit" | "stop" | "stop-limit" {
  const kind: string = order.type;
  if (kind === "stop-limit" || order.rawType === "STOP_LIMIT") return "stop-limit";
  return order.type;
}

export function triggerPriceOf(order: BlotterOrder) {
  return order.stopPrice ?? (orderKind(order) === "stop" ? order.price : null);
}

export function snapQuantity(quantity: number, step: number) {
  return decimalText(Math.round(quantity / step) * step);
}

export function decimalText(value: number) {
  return value.toFixed(12).replace(/\.?0+$/, "");
}

type Decimal = string | number | null;
type ResponseProtection = { stopLoss?: Decimal; takeProfit?: Decimal; trailingDistance?: Decimal };

const optionalNumber = (value: Decimal | undefined) => value == null ? null : Number(value);

function protectionFields(value: ResponseProtection): ProtectionFields {
  return {
    stopLoss: optionalNumber(value.stopLoss),
    takeProfit: optionalNumber(value.takeProfit),
    trailingDistance: optionalNumber(value.trailingDistance),
  };
}

export function positionDetails(value: ResponseProtection & {
  exchange: string; quoteAsset?: string; conversionRate?: Decimal; leverage?: number; swap?: Decimal;
}) {
  return {
    ...protectionFields(value),
    exchange: value.exchange,
    quoteAsset: value.quoteAsset,
    conversionRate: optionalNumber(value.conversionRate),
    leverage: value.leverage,
    swap: optionalNumber(value.swap),
  };
}

export function orderDetails(value: ResponseProtection & {
  exchange: string; type: string; stopPrice: Decimal; expiresAt?: string | null; parentOrderId?: string | null; reduceOnly?: boolean; triggeredAt?: string | null;
}) {
  return {
    ...protectionFields(value),
    exchange: value.exchange,
    rawType: value.type,
    stopPrice: optionalNumber(value.stopPrice),
    expiresAt: value.expiresAt,
    parentOrderId: value.parentOrderId,
    reduceOnly: value.reduceOnly,
    triggeredAt: value.triggeredAt,
  };
}
