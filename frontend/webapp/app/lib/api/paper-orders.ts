// The API takes base-asset units and quote prices as decimal strings.
import { apiFetch } from "./client";

const PAPER = "/api/v1/paper";

export type Protection = {
  stopLoss: string | null;
  takeProfit: string | null;
  trailingDistance: string | null;
};

export type OrderEdit = Partial<Protection & {
  quantity: string;
  price: string;
  stopPrice: string;
  expiresAt: string | null;
}>;

export function editOrder(id: string, changes: OrderEdit) {
  return apiFetch(`${PAPER}/orders/${encodeURIComponent(id)}`, { method: "PATCH", body: changes });
}

export function setProtection(id: string, protection: Protection) {
  return apiFetch(`${PAPER}/positions/${encodeURIComponent(id)}/protection`, { method: "PUT", body: protection });
}

export async function closePosition(id: string, quantity?: string): Promise<void> {
  const response = await apiFetch<{ order?: { status: string; rejectReason?: string | null } }>(`${PAPER}/positions/${encodeURIComponent(id)}/close`, {
    method: "POST",
    ...(quantity === undefined ? {} : { body: { quantity, clientOrderId: crypto.randomUUID() } }),
  });
  if (response?.order?.status === "REJECTED") throw new Error(response.order.rejectReason || "The close order was rejected.");
}

export type PaperTradeRules = {
  tickSize: number;
  quantityStep: number;
  minQuantity: number;
  contractSize: number | null;
  pipSize: number | null;
  conversionRate: number | null;
  accountCurrency: string;
};

type DecimalRules = {
  [K in Exclude<keyof PaperTradeRules, "accountCurrency">]: string | number | null;
} & { accountCurrency: string };

const rules = new Map<string, { until: number; result: Promise<PaperTradeRules> }>();

export function paperTradeRules(accountId: string, exchange: string, symbol: string): Promise<PaperTradeRules> {
  const query = new URLSearchParams({ accountId, exchange });
  const path = `${PAPER}/instruments/${encodeURIComponent(symbol)}?${query}`;
  const cached = rules.get(path);
  if (cached && cached.until > Date.now()) return cached.result;
  const result = apiFetch<DecimalRules>(path).then((value) => ({
    tickSize: Number(value.tickSize),
    quantityStep: Number(value.quantityStep),
    minQuantity: Number(value.minQuantity),
    contractSize: value.contractSize == null ? null : Number(value.contractSize),
    pipSize: value.pipSize == null ? null : Number(value.pipSize),
    conversionRate: value.conversionRate == null ? null : Number(value.conversionRate),
    accountCurrency: value.accountCurrency,
  }));
  const entry = { until: Date.now() + 15_000, result };
  rules.set(path, entry);
  void result.catch(() => { if (rules.get(path) === entry) rules.delete(path); });
  return result;
}
