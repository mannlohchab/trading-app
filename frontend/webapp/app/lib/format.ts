/** Fixed-decimal number with thousands separators: 1234.5 → "1,234.50". */
export function formatUsd(n: number, digits = 2): string {
  return n.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/** Price with the given decimals, or decimals that suit its size (BTC → 2, PEPE → 8). */
export function formatPrice(n: number | null | undefined, precision?: number): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  const digits = precision ?? (abs >= 1 ? 2 : abs >= 0.01 ? 4 : 8);
  return formatUsd(n, digits);
}

export function formatPct(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const fixed = n.toFixed(2);
  // Values that round to zero show as 0.00%, not -0.00% or +0.00%.
  if (Number(fixed) === 0) return "0.00%";
  return `${n > 0 ? "+" : ""}${fixed}%`;
}

export function formatCompact(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}K`;
  return n.toFixed(2);
}

/** Quantity with up to 8 decimals and no trailing zeros. */
export function formatQty(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 8 });
}

export function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString("en-US", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/** "just now", "5m", "3h", "2d" — for feeds and journals. */
export function formatAgo(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86_400)}d`;
}

export function formatDateTime(ts: number): string {
  const d = new Date(ts);
  const sameDay = new Date().toDateString() === d.toDateString();
  return sameDay
    ? formatTime(ts)
    : `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })} ${formatTime(ts)}`;
}
