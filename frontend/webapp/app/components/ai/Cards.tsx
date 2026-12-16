// Cards for the structured blocks of an answer. The server builds them from tool results, so they show
// observed values; here they are only drawn. Ported from app/src/components/ai/Ai*Card.tsx.
import { useMemo, useState } from "react";
import { saveStrategyDraft } from "../../lib/ai/api";
import { describeAiError } from "../../lib/ai/api";
import { terminalKey } from "../../lib/ai/actions";
import { EquityChart } from "../charts/EquityChart";

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown) => (v == null || v === "" ? NaN : Number(v));
const dash = "—";
const signed = (v: number, digits = 2) => (Number.isFinite(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(digits)}%` : dash);
const tone = (v: number) => (!Number.isFinite(v) ? "" : v >= 0 ? "text-ex-up" : "text-ex-down");
const terminalHref = (exchange: string, symbol: string) => `/terminal/?symbol=${encodeURIComponent(terminalKey(exchange, symbol))}`;

function Card({ children, href, label }: { children: React.ReactNode; href?: string; label?: string }) {
  const cls = "block rounded-2xl border border-ex-border bg-ex-panel p-4 text-left shadow-card";
  return href ? (
    <a href={href} aria-label={label} className={`${cls} hover:border-ex-border-strong hover:bg-ex-panel-2`}>
      {children}
    </a>
  ) : (
    <div className={cls}>{children}</div>
  );
}

const Stat = ({ label, value, className = "" }: { label: string; value: string; className?: string }) => (
  <div className="min-w-0">
    <div className="text-micro font-medium text-ex-muted">{label}</div>
    <div className={`mt-0.5 truncate text-body font-semibold text-ex-text ${className}`}>{value}</div>
  </div>
);

export function TickerCard({ data }: { data: Obj }) {
  if (!isObj(data) || !data.symbol) return null;
  const change = num(data.priceChangePercent);
  return (
    <Card href={terminalHref(String(data.exchange), String(data.symbol))} label={`Open ${data.symbol} in the terminal`}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-control font-semibold text-ex-text">{data.symbol}</div>
          <div className="text-micro text-ex-muted">{data.exchange}</div>
        </div>
        <div className="text-right">
          <div className="text-control font-semibold tabular-nums text-ex-text">{data.lastPrice}</div>
          <div className={`text-label font-semibold tabular-nums ${tone(change)}`}>{signed(change)}</div>
        </div>
      </div>
    </Card>
  );
}

export function MarketListCard({ title, data }: { title: string; data: Obj[] }) {
  const rows = (Array.isArray(data) ? data : []).filter((t) => isObj(t) && t.symbol).slice(0, 8);
  if (!rows.length) return null;
  return (
    <Card>
      <div className="mb-1 text-control font-semibold text-ex-text">{title}</div>
      {rows.map((t) => {
        const change = num(t.priceChangePercent);
        return (
          <a key={`${t.exchange}:${t.symbol}`} href={terminalHref(String(t.exchange), String(t.symbol))} className="flex items-center gap-3 border-t border-ex-border py-1.5 text-body first:border-t-0 hover:text-ex-accent-soft">
            <span className="flex-1 truncate font-medium text-ex-text">{t.symbol}</span>
            <span className="tabular-nums text-ex-muted">{t.lastPrice}</span>
            <span className={`w-16 text-right font-semibold tabular-nums ${tone(change)}`}>{signed(change)}</span>
          </a>
        );
      })}
    </Card>
  );
}

export function AnalysisCard({ data }: { data: Obj }) {
  if (!isObj(data) || !data.symbol) return null;
  const change = num(data.changePercent);
  const p = (v: unknown) => (Number.isFinite(num(v)) ? String(num(v)) : dash);
  return (
    <Card href={terminalHref(String(data.exchange), String(data.symbol))} label={`Open ${data.symbol} in the terminal`}>
      <div className="text-control font-semibold text-ex-text">
        {data.symbol} <span className="font-normal text-ex-muted">· {data.timeframe}</span>
      </div>
      <div className="text-micro text-ex-muted">{data.trend ? `Trend: ${data.trend}` : data.exchange}</div>
      <div className="mt-2.5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Last" value={p(data.lastClose)} />
        <Stat label="Change" value={signed(change)} className={tone(change)} />
        <Stat label="RSI" value={Number.isFinite(num(data.rsi14)) ? `${num(data.rsi14).toFixed(1)}${data.rsiState ? ` (${data.rsiState})` : ""}` : dash} />
        <Stat label="Support / resistance" value={`${p(data.support)} / ${p(data.resistance)}`} />
      </div>
    </Card>
  );
}

const LINE_COLORS: Record<string, string> = { SMA20: "#f7a21b", SMA50: "#9c4dcc", EMA20: "#5b8cff" };
const W = 640;
const H = 240;

/** Candles drawn from the real bars the assistant read, plus its overlay lines and support/resistance levels. */
export function ChartCard({ data }: { data: Obj }) {
  const candles: number[][] = Array.isArray(data?.candles) ? data.candles.filter((c: unknown) => Array.isArray(c) && c.length >= 5) : [];
  const geo = useMemo(() => {
    if (candles.length < 2) return null;
    const levels: Obj[] = Array.isArray(data.levels) ? data.levels : [];
    const prices = candles.flatMap((c) => [c[2]!, c[3]!]).concat(levels.map((l) => Number(l.price)).filter(Number.isFinite));
    const lo = Math.min(...prices);
    const hi = Math.max(...prices);
    const pad = (hi - lo || 1) * 0.06;
    const top = 8, bottom = 20, right = 56;
    const x = (i: number) => 6 + ((i + 0.5) / candles.length) * (W - 6 - right);
    const y = (v: number) => top + (1 - (v - (lo - pad)) / (hi - lo + 2 * pad)) * (H - top - bottom);
    return { x, y, levels, step: (W - 6 - right) / candles.length, lo, hi, right };
  }, [candles, data?.levels]);
  if (!geo || !isObj(data)) return null;
  const { x, y, levels, step } = geo;
  const line = data.chartType === "line";
  const digits = Math.max(0, Math.min(8, Number(data.pricePrecision) || 2));
  const px = (v: number) => v.toFixed(digits);
  const change = num(data.changePercent);
  const lines: Obj[] = Array.isArray(data.lines) ? data.lines : [];
  const ticks = [0, 1, 2, 3].map((i) => geo.lo + ((geo.hi - geo.lo) * i) / 3);
  const label = `${data.symbol} ${data.timeframe} chart, ${candles.length} candles, last close ${px(Number(data.lastClose))}`;

  return (
    <Card href={terminalHref(String(data.exchange), String(data.symbol))} label={`${label}. Open in the terminal`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-control font-semibold text-ex-text">
            {data.symbol} <span className="font-normal text-ex-muted">· {data.timeframe}</span>
          </div>
          <div className="text-micro text-ex-muted">{data.exchange} · {candles.length} candles</div>
        </div>
        <div className="text-right">
          <div className="text-control font-semibold tabular-nums text-ex-text">{px(Number(data.lastClose))}</div>
          <div className={`text-label font-semibold tabular-nums ${tone(change)}`}>{signed(change)}</div>
        </div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={label} className="mt-2 block">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={6} x2={W - geo.right} y1={y(t)} y2={y(t)} stroke="var(--color-ex-grid)" />
            <text x={W - geo.right + 4} y={y(t) + 3} fontSize="10" className="fill-ex-muted">{px(t)}</text>
          </g>
        ))}
        {line ? (
          <polyline fill="none" stroke="var(--color-ex-accent-soft)" strokeWidth="1.8" points={candles.map((c, i) => `${x(i).toFixed(1)},${y(c[4]!).toFixed(1)}`).join(" ")} />
        ) : (
          candles.map((c, i) => {
            const up = c[4]! >= c[1]!;
            const color = up ? "var(--color-ex-up)" : "var(--color-ex-down)";
            const bw = Math.max(1.5, step * 0.62);
            const top = y(Math.max(c[1]!, c[4]!));
            return (
              <g key={i}>
                <line x1={x(i)} x2={x(i)} y1={y(c[2]!)} y2={y(c[3]!)} stroke={color} />
                <rect x={x(i) - bw / 2} y={top} width={bw} height={Math.max(1, y(Math.min(c[1]!, c[4]!)) - top)} fill={color} />
              </g>
            );
          })
        )}
        {lines.map((l) => {
          const pts = (Array.isArray(l.values) ? l.values : []).flatMap((v: number | null, i: number) => (v == null ? [] : [`${x(i).toFixed(1)},${y(v).toFixed(1)}`]));
          return pts.length > 1 ? <polyline key={l.id} fill="none" stroke={LINE_COLORS[l.id] ?? "#999"} strokeWidth="1.4" points={pts.join(" ")} /> : null;
        })}
        {levels.map((l) => (
          <line key={l.label} x1={6} x2={W - geo.right} y1={y(Number(l.price))} y2={y(Number(l.price))} stroke={l.kind === "support" ? "var(--color-ex-up)" : "var(--color-ex-down)"} strokeDasharray="5 4" />
        ))}
      </svg>
      {(lines.length > 0 || levels.length > 0) && (
        <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-micro text-ex-muted">
          {lines.map((l) => (
            <span key={l.id} className="flex items-center gap-1">
              <span className="inline-block h-0.5 w-3" style={{ background: LINE_COLORS[l.id] ?? "#999" }} />
              {l.label}
            </span>
          ))}
          {levels.map((l) => (
            <span key={l.label}>{l.label}: {px(Number(l.price))}</span>
          ))}
        </div>
      )}
    </Card>
  );
}

export function StrategyDraftCard({ block, conversationId, messageId }: { block: Obj; conversationId: string; messageId: string }) {
  const [saved, setSaved] = useState<string | null>(typeof block.savedStrategyId === "string" ? block.savedStrategyId : null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const summary: string[] = Array.isArray(block.summary) ? block.summary.filter((s: unknown) => typeof s === "string") : [];
  const name = isObj(block.draft) && typeof block.draft.name === "string" ? block.draft.name : "Strategy draft";
  const canSave = !messageId.startsWith("local-");
  const save = async () => {
    setPending(true);
    setError(null);
    try {
      const r = await saveStrategyDraft(conversationId, messageId, String(block.draftId));
      setSaved(r.strategyId);
    } catch (err) {
      setError(describeAiError(err));
    } finally {
      setPending(false);
    }
  };
  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-control font-semibold text-ex-text">{name}</div>
          <div className="text-micro text-ex-muted">{saved ? "Saved to your strategies" : "Ready to save"}</div>
        </div>
        {!saved && canSave && (
          <button type="button" onClick={() => void save()} disabled={pending} className="h-8 shrink-0 rounded-full bg-ex-accent px-3.5 text-body font-medium text-white hover:bg-ex-accent-hover disabled:opacity-60">
            {pending ? "Saving…" : "Save strategy"}
          </button>
        )}
      </div>
      <ul className="mt-2 space-y-1 text-body text-ex-text">
        {summary.map((line, i) => (
          <li key={i} className="flex gap-2">
            <span className="text-ex-muted">•</span>
            <span>{line}</span>
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="mt-2 text-body text-ex-down">{error}</p>}
    </Card>
  );
}

const fmtMetric = (v: unknown, suffix = "") => (v == null || v === "" || !Number.isFinite(Number(v)) ? dash : `${Number(v)}${suffix}`);

export function BacktestCard({ data }: { data: Obj }) {
  if (!isObj(data) || !isObj(data.market) || !isObj(data.metrics)) return null;
  const m = data.metrics;
  const curve = (Array.isArray(data.equityCurve) ? data.equityCurve : []).flatMap((p: Obj) => (isObj(p) && Number.isFinite(Number(p.time)) && Number.isFinite(Number(p.equity)) ? [{ time: Number(p.time), equity: Number(p.equity) }] : []));
  const trades: Obj[] = (Array.isArray(data.trades) ? data.trades : []).slice(0, 8);
  const ret = num(m.totalReturnPercent);
  const warnings: Obj[] = Array.isArray(data.warnings) ? data.warnings : [];
  const date = (ms: unknown) => (Number.isFinite(Number(ms)) && Number(ms) > 0 ? new Date(Number(ms)).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "2-digit" }) : dash);
  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-control font-semibold text-ex-text">
            Backtest · {data.market.symbol} <span className="font-normal text-ex-muted">{data.market.timeframe}</span>
          </div>
          <div className="text-micro text-ex-muted">{date(data.range?.start)} – {date(data.range?.end)} · {data.saved ? "saved" : "preview, not saved"}</div>
        </div>
        <div className={`text-control font-semibold tabular-nums ${tone(ret)}`}>{signed(ret)}</div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Trades" value={fmtMetric(m.totalTrades)} />
        <Stat label="Win rate" value={fmtMetric(m.winRatePercent, "%")} />
        <Stat label="Max drawdown" value={fmtMetric(m.maxDrawdownPercent, "%")} />
        <Stat label="Profit factor" value={fmtMetric(m.profitFactor)} />
      </div>
      {curve.length > 1 && <div className="mt-3"><EquityChart points={curve} height={150} /></div>}
      {trades.length > 0 && (
        <div className="mt-3 overflow-x-auto rounded-lg border border-ex-border">
          <table className="w-full text-body tabular-nums">
            <thead>
              <tr className="bg-ex-panel-2 text-micro uppercase tracking-wide text-ex-muted">
                <th className="px-2.5 py-1.5 text-left font-medium">Side</th>
                <th className="px-2.5 py-1.5 text-left font-medium">Entry</th>
                <th className="px-2.5 py-1.5 text-right font-medium">Entry px</th>
                <th className="px-2.5 py-1.5 text-right font-medium">Exit px</th>
                <th className="px-2.5 py-1.5 text-right font-medium">P&amp;L</th>
              </tr>
            </thead>
            <tbody>
              {trades.map((t, i) => (
                <tr key={i} className="border-t border-ex-border">
                  <td className="px-2.5 py-1.5">{t.side ?? dash}</td>
                  <td className="px-2.5 py-1.5 text-ex-muted">{date(t.entryTime)}</td>
                  <td className="px-2.5 py-1.5 text-right">{t.entryPrice ?? dash}</td>
                  <td className="px-2.5 py-1.5 text-right">{t.exitPrice ?? dash}</td>
                  <td className={`px-2.5 py-1.5 text-right font-medium ${tone(num(t.profit))}`}>{t.profitPercent ? `${t.profitPercent}%` : (t.profit ?? dash)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {warnings.map((w, i) => (
        <p key={i} className="mt-2 text-micro text-ex-muted">⚠ {String(w.message)}</p>
      ))}
    </Card>
  );
}

export function ResearchRunCard({ data }: { data: Obj }) {
  if (!isObj(data)) return null;
  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 truncate text-control font-semibold text-ex-text">{String(data.title ?? "Research run")}</div>
        <span className="shrink-0 rounded-full bg-ex-panel-2 px-2 py-0.5 text-micro font-medium text-ex-muted">{String(data.status ?? "")}</span>
      </div>
      {data.message && <p className="mt-1.5 text-body text-ex-muted">{String(data.message)}</p>}
    </Card>
  );
}
