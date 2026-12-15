// The new-session form's pure half: validation that mirrors the backend's createReplaySessionSchema
// (elysia-backend/src/modules/replay/domain/replay-session.ts), the POST body, the date range and the
// stored-history notes. Ported from the terminal's public/terminal/js/app/replay-session.js, which the
// app bundle cannot import; the create form now lives here only.

export const MAX_SYMBOLS = 6;

export type Instrument = { key: string; exch?: string; symbol?: string; display?: string; name?: string };
/** Stored history per timeframe, unix SECONDS, as GET /terminal/history/coverage returns it. */
export type Coverage = Record<string, { from: number; to: number; bars?: number | null }> | null | undefined;

const UNIT: Record<string, number> = { s: 1, m: 60, H: 3600, D: 86400, W: 604800, M: 2592000 };
export function tfSeconds(tf: string | null | undefined) {
  const n = parseInt(String(tf), 10);
  const u = String(tf ?? "").slice(-1);
  return Number.isFinite(n) && UNIT[u] ? n * UNIT[u] : 0;
}

/** Quote currency of an instrument (INR for NSE, the quote leg for crypto / forex): the form's default currency. */
export function quoteCurrency(ins: Instrument | null | undefined) {
  const ex = ins?.exch;
  if (!ins) return "INR";
  if (ex === "BINANCE") {
    const nm = ins.name || "";
    if (nm.includes("/")) return nm.split("/").pop()!.trim().toUpperCase();
    for (const q of ["USDT", "USDC", "FDUSD", "BTC", "ETH"]) if ((ins.symbol || ins.display || "").toUpperCase().endsWith(q)) return q;
    return "USDT";
  }
  if (ex === "KRAKEN") {
    const s = ins.symbol || "";
    return s.includes("/") ? s.split("/").pop()!.toUpperCase() : (ins.display || "").slice(-3).toUpperCase() || "USD";
  }
  if (ex === "MT5" || ex === "FX") {
    const m = (ins.display || ins.symbol || "").toUpperCase().match(/^([A-Z]{3})([A-Z]{3})/);
    return m ? m[2]! : "USD";
  }
  return "INR";
}

// ------------------------------------------------------------------ history coverage
const ymdSec = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);
const ymdMs = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** 1m coverage when stored, else the smallest timeframe's. */
export function coverageInfo(cov: Coverage) {
  if (!cov || typeof cov !== "object") return null;
  const rows = Object.entries(cov).filter(([, v]) => v && Number.isFinite(v.from) && Number.isFinite(v.to));
  if (!rows.length) return null;
  const pick = rows.find(([tf]) => tf === "1m") || rows.slice().sort((a, b) => tfSeconds(a[0]) - tfSeconds(b[0]))[0]!;
  return { tf: pick[0], from: pick[1].from, to: pick[1].to, bars: pick[1].bars ?? null };
}

export function coverageMessage(cov: Coverage) {
  const i = coverageInfo(cov);
  return i ? `History available from ${ymdSec(i.from)} to ${ymdSec(i.to)}` : "No stored history - provider data only";
}

/** One line per symbol plus a non-blocking warning when the start is before stored history. */
export function coverageReport(symbols: { key: string; display?: string }[], coverages: Record<string, Coverage>, rangeStartMs: number | null) {
  const lines = symbols.map((s) => ({ key: s.key, display: s.display || s.key, text: coverageMessage(coverages[s.key]) }));
  const infos = symbols.map((s) => ({ s, i: coverageInfo(coverages[s.key]) })).filter((x): x is { s: (typeof symbols)[number]; i: NonNullable<ReturnType<typeof coverageInfo>> } => !!x.i);
  const from = infos.length ? Math.min(...infos.map((x) => x.i.from)) : null;
  const to = infos.length ? Math.max(...infos.map((x) => x.i.to)) : null;
  let warning: string | null = null;
  if (from != null && rangeStartMs != null && Number.isFinite(rangeStartMs)) {
    const startSec = Math.floor(rangeStartMs / 1000);
    const early = infos.filter((x) => startSec < x.i.from);
    if (early.length) {
      const first = Math.min(...early.map((x) => x.i.from));
      warning = `The chosen start (${ymdMs(rangeStartMs)}) is before stored history for ${early.map((x) => x.s.display || x.s.key).join(", ")} (from ${ymdSec(first)}); those charts open at the earliest available bar.`;
    }
  }
  return { lines, from, to, warning };
}

// ------------------------------------------------------------------ the form
type Num = number | string | null | undefined;
export type SessionForm = {
  name: string;
  mode: string;
  currency: string;
  starting_balance: Num;
  range_start: number | null | undefined;
  range_end: number | null | undefined;
  symbols: string[];
  costs: { spread?: Num; commissionPerLot?: Num; commissionPct?: Num };
  risk: { defaultRiskPct?: Num; autoBreakevenR?: Num };
  prop_rules: { profitTargetPct?: Num; maxDailyLossPct?: Num; maxTotalLossPct?: Num } | null;
};

export type SessionBody = {
  name: string;
  mode: "practice" | "prop";
  currency: string;
  starting_balance: number;
  range_start: number;
  range_end: number;
  symbols: string[];
  costs: { spread?: number; commissionPerLot?: number; commissionPct?: number };
  risk: { defaultRiskPct?: number; autoBreakevenR?: number };
  prop_rules: { profitTargetPct: number; maxDailyLossPct: number; maxTotalLossPct: number } | null;
};

const isBlank = (v: Num) => v === undefined || v === null || String(v).trim() === "";
/** Blank -> null (field omitted), unparseable -> NaN (invalid), else the number. */
const numOrNull = (v: Num) => (isBlank(v) ? null : Number(v));

/** Dates 'YYYY-MM-DD' -> inclusive unix ms range (local midnight .. end of day), or null when blank/unordered. */
export function rangeFromDates(start: string, end: string) {
  if (!start || !end) return null;
  const a = Date.parse(`${start}T00:00:00`);
  const b = Date.parse(`${end}T23:59:59.999`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return a < b ? { range_start: a, range_end: b } : null;
}

/** Client-side mirror of createReplaySessionSchema; errors are keyed like the backend's `fields`. */
export function validateSessionForm(v: SessionForm) {
  const e: Record<string, string> = {};
  const name = String(v.name ?? "").trim();
  if (!name) e.name = "Name is required.";
  else if (name.length > 100) e.name = "Name must be at most 100 characters.";
  if (!["practice", "prop"].includes(v.mode)) e.mode = "Choose practice or prop.";
  if (!/^[A-Z]{3,10}$/.test(String(v.currency ?? "").trim())) e.currency = "Use an uppercase currency code such as USD.";
  const bal = numOrNull(v.starting_balance);
  if (bal == null || !Number.isFinite(bal) || !(bal > 0)) e.starting_balance = "Starting balance must be greater than zero.";

  const syms = Array.isArray(v.symbols) ? v.symbols : [];
  if (syms.length < 1 || syms.length > MAX_SYMBOLS) e.symbols = `Choose 1 to ${MAX_SYMBOLS} symbols.`;
  else if (new Set(syms).size !== syms.length) e.symbols = "Symbols must be unique.";
  else if (syms.some((k) => typeof k !== "string" || k.length < 1 || k.length > 40)) e.symbols = `Choose 1 to ${MAX_SYMBOLS} symbols.`;

  const rs = v.range_start;
  const re = v.range_end;
  if (rs == null || !Number.isInteger(rs)) e.range_start = "Choose a start date.";
  if (re == null || !Number.isInteger(re)) e.range_end = "Choose an end date.";
  if (!e.range_start && !e.range_end && rs! >= re!) e.range_start = "The start date must be before the end date.";

  const costs: [keyof SessionForm["costs"], string][] = [["spread", "Spread"], ["commissionPerLot", "Commission per unit"], ["commissionPct", "Commission %"]];
  for (const [k, label] of costs) {
    const n = numOrNull(v.costs?.[k]);
    if (n == null) continue;
    if (!Number.isFinite(n) || n < 0) e[`costs.${k}`] = `${label} must be zero or more.`;
  }
  const drp = numOrNull(v.risk?.defaultRiskPct);
  if (drp != null && (!Number.isFinite(drp) || drp < 0 || drp > 100)) e["risk.defaultRiskPct"] = "Default risk must be between 0 and 100%.";
  const be = numOrNull(v.risk?.autoBreakevenR);
  if (be != null && (!Number.isFinite(be) || be < 0)) e["risk.autoBreakevenR"] = "Auto-breakeven R must be zero or more.";

  if (v.mode === "prop") {
    const rules: [keyof NonNullable<SessionForm["prop_rules"]>, string][] = [["profitTargetPct", "Profit target"], ["maxDailyLossPct", "Max daily loss"], ["maxTotalLossPct", "Max total loss"]];
    for (const [k, label] of rules) {
      const n = numOrNull(v.prop_rules?.[k]);
      if (n == null || !Number.isFinite(n) || !(n > 0)) e[`prop_rules.${k}`] = `${label} must be greater than zero.`;
    }
  }
  return { ok: Object.keys(e).length === 0, errors: e };
}

/** The POST /sessions body for a valid form (blank optional numbers are omitted). */
export function buildSessionBody(v: SessionForm): { ok: boolean; errors: Record<string, string>; body: SessionBody | null } {
  const { ok, errors } = validateSessionForm(v);
  if (!ok) return { ok, errors, body: null };
  const pick = <K extends string>(obj: Partial<Record<K, Num>> | null | undefined, keys: K[]) => {
    const out: Partial<Record<K, number>> = {};
    for (const k of keys) {
      const n = numOrNull(obj?.[k]);
      if (n != null && Number.isFinite(n)) out[k] = n;
    }
    return out;
  };
  const body: SessionBody = {
    name: String(v.name).trim(),
    mode: v.mode as SessionBody["mode"],
    currency: String(v.currency).trim(),
    starting_balance: Number(v.starting_balance),
    range_start: v.range_start!,
    range_end: v.range_end!,
    symbols: [...v.symbols],
    costs: pick(v.costs, ["spread", "commissionPerLot", "commissionPct"]),
    risk: pick(v.risk, ["defaultRiskPct", "autoBreakevenR"]),
    prop_rules: null,
  };
  if (v.mode === "prop") body.prop_rules = pick(v.prop_rules, ["profitTargetPct", "maxDailyLossPct", "maxTotalLossPct"]) as SessionBody["prop_rules"];
  return { ok: true, errors: {}, body };
}
