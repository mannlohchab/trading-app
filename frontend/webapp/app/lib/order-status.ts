// What the order tables say about whether an order has actually filled.
import { formatDateTime } from "./format";
import type { Order } from "./types";

const LABEL: Record<string, string> = {
  PENDING: "Pending", OPEN: "Pending", PARTIALLY_FILLED: "Partial", FILLED: "Filled",
  CANCELLED: "Cancelled", REJECTED: "Rejected", EXPIRED: "Expired",
};

export const orderStatusLabel = (o: Order) => LABEL[o.rawStatus] ?? o.rawStatus;

/** When the order filled. One that has not filled says so instead of showing any time. */
export function fillTimeLabel(o: Order) {
  if (o.filledAt) return formatDateTime(o.filledAt);
  return o.filledSize > 0 ? "Partly filled" : "Not filled";
}
