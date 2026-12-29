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
