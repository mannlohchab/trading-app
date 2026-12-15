// The hero's "terminal": a live-looking sample chart, watchlist, order ticket and positions. Every number is
// generated locally (seeded random walk) and the frame is marked DEMO; nothing here talks to the backend.
import { useEffect, useMemo, useRef, useState } from "react";
import { cssVars, ema, fmt, fmtPrice, genCandles, mulberry32, prefersReducedMotion, signed, type Candle } from "./hooks";

const W = 640;
const H = 300;
const PAD = { l: 10, r: 64, t: 16, b: 20 };
const START = 97250;

interface Row {
  sym: string;
  tag: string;
  price: number;
  change: number;
  vol: number;
  dir: "up" | "down";
  flip: boolean;
}

const ROWS: Row[] = [
  { sym: "BTC/USDT", tag: "BINANCE", price: START, change: 2.14, vol: 0, dir: "up", flip: false },
  { sym: "ETH/USDT", tag: "BINANCE", price: 3421.8, change: 1.32, vol: 0.0016, dir: "up", flip: false },
  { sym: "SOL/USDT", tag: "BINANCE", price: 212.47, change: -0.86, vol: 0.0025, dir: "down", flip: false },
  { sym: "BNB/USDT", tag: "BINANCE", price: 702.3, change: 0.41, vol: 0.0014, dir: "up", flip: false },
  { sym: "NIFTY 50", tag: "NSE", price: 24318.2, change: 0.52, vol: 0.0005, dir: "up", flip: false },
  { sym: "EUR/USD", tag: "FX", price: 1.0864, change: -0.12, vol: 0.0003, dir: "down", flip: false },
  { sym: "RELIANCE", tag: "NSE", price: 2984.1, change: 1.08, vol: 0.0008, dir: "up", flip: false },
  { sym: "XRP/USDT", tag: "BINANCE", price: 2.31, change: 3.12, vol: 0.003, dir: "up", flip: false },
];

const up = "text-[var(--lp-up)]";
const down = "text-[var(--lp-down)]";

export function TerminalMock() {
  const [candles, setCandles] = useState<Candle[]>(() => genCandles(60, 7, START));
  const [rows, setRows] = useState<Row[]>(ROWS);
  const nextId = useRef(1000);
  const ticks = useRef(0);
  const prevClose = useRef(START);

  useEffect(() => {
    if (prefersReducedMotion()) return;
    const rnd = mulberry32(99);
    const id = window.setInterval(() => {
      ticks.current += 1;
      setCandles((prev) => {
        const next = prev.slice();
        const last = { ...next[next.length - 1] };
        prevClose.current = last.c;
        last.c = last.c + (rnd() - 0.47) * START * 0.0022;
        last.h = Math.max(last.h, last.c);
        last.l = Math.min(last.l, last.c);
        next[next.length - 1] = last;
        if (ticks.current % 10 === 0) {
          next.push({ id: nextId.current++, o: last.c, h: last.c, l: last.c, c: last.c, fresh: true });
          next.shift();
        }
        return next;
      });
      setRows((prev) =>
        prev.map((r, i) => {
          if (i === 0 || rnd() < 0.6) return r;
          const d = (rnd() - 0.5) * r.vol * 2;
          return { ...r, price: r.price * (1 + d), change: r.change + d * 100, dir: d >= 0 ? "up" : "down", flip: !r.flip };
        }),
      );
    }, 900);
    return () => window.clearInterval(id);
  }, []);

  const last = candles[candles.length - 1];
  const first = candles[0];
  const dayChange = ((last.c - first.o) / first.o) * 100;
  const lastUp = last.c >= prevClose.current;
  const lastColor = last.c >= last.o ? "#10c39e" : "#ff4d5e";

  const geo = useMemo(() => {
    const hi = Math.max(...candles.map((k) => k.h));
    const lo = Math.min(...candles.map((k) => k.l));
    const span = hi - lo || 1;
    const padY = span * 0.1;
    const y = (v: number) => PAD.t + ((hi + padY - v) / (span + padY * 2)) * (H - PAD.t - PAD.b);
    const step = (W - PAD.l - PAD.r) / candles.length;
    const x = (i: number) => PAD.l + i * step + step / 2;
    const line = ema(
      candles.map((k) => k.c),
      9,
    );
    const path = line.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    const grid = [0, 1, 2, 3, 4].map((i) => lo + (span * i) / 4);
    return { y, x, step, path, grid };
  }, [candles]);

  const ethPrice = rows[1].price;
  const positions = [
    { sym: "BTC/USDT", side: "Long", size: "0.25", entry: 95120, pnl: (last.c - 95120) * 0.25, pct: ((last.c - 95120) / 95120) * 100 },
    { sym: "ETH/USDT", side: "Short", size: "2.00", entry: 3480, pnl: (3480 - ethPrice) * 2, pct: ((3480 - ethPrice) / 3480) * 100 },
  ];
  const yLast = geo.y(last.c);
  const xLast = geo.x(candles.length - 1);
  const bw = Math.max(2, geo.step * 0.62);

  return (
    <div aria-hidden className="lp-scan flex flex-col overflow-hidden rounded-[24px] text-[11px] leading-4 text-[var(--lp-muted)]">
      {/* top bar */}
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-[var(--lp-line)] px-3">
        <div className="flex items-center gap-1">
          {["BTC/USDT", "ETH/USDT", "NIFTY 50"].map((s, i) => (
            <span key={s} className={`rounded-md px-2 py-1 ${i === 0 ? "bg-[var(--lp-panel-2)] text-[var(--lp-text)]" : "max-sm:hidden"}`}>
              {s}
            </span>
          ))}
        </div>
        <div className="mx-auto hidden items-center gap-0.5 sm:flex">
          {["5m", "15m", "1h", "4h", "1D"].map((t) => (
            <span key={t} className={`rounded px-1.5 py-0.5 ${t === "1h" ? "bg-[rgba(34,211,238,0.14)] text-[var(--lp-cyan)]" : ""}`}>
              {t}
            </span>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-1.5 sm:ml-0">
          <span className="hidden rounded bg-[var(--lp-panel-2)] px-1.5 py-0.5 text-[10px] sm:inline">EMA 9</span>
          <span className="hidden rounded bg-[var(--lp-panel-2)] px-1.5 py-0.5 text-[10px] sm:inline">VWAP</span>
          <span className="rounded bg-[rgba(247,166,0,0.12)] px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-[var(--lp-amber)]">DEMO</span>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-[168px_1fr] lg:grid-cols-[168px_1fr_196px]">
        {/* watchlist */}
        <aside className="hidden border-r border-[var(--lp-line)] md:block">
          <div className="flex items-center justify-between px-3 py-2 text-[10px] uppercase tracking-wider">
            <span>Watchlist</span>
            <span className="lp-dot" style={{ width: 6, height: 6 }} />
          </div>
          {rows.map((r, i) => {
            const price = i === 0 ? last.c : r.price;
            const change = i === 0 ? dayChange : r.change;
            const dir = i === 0 ? (lastUp ? "up" : "down") : r.dir;
            const flip = i === 0 ? ticks.current % 2 === 1 : r.flip;
            return (
              <div key={r.sym} className={`flex items-center justify-between px-3 py-1.5 lp-flash-${dir}${flip ? "-alt" : ""}`}>
                <div>
                  <div className="font-medium text-[var(--lp-text)]">{r.sym}</div>
                  <div className="text-[9px] tracking-wider">{r.tag}</div>
                </div>
                <div className="lp-mono text-right">
                  <div className="text-[var(--lp-text)]">{fmtPrice(price)}</div>
                  <div className={change >= 0 ? up : down}>{signed(change, 2, "%")}</div>
                </div>
              </div>
            );
          })}
        </aside>

        {/* chart */}
        <div className="relative min-w-0">
          <div className="flex items-end gap-3 px-4 pt-3">
            <div>
              <div className="text-[10px] uppercase tracking-wider">BTC / USDT · Binance · 1h</div>
              <div className="lp-mono text-[22px] font-semibold leading-7 text-[var(--lp-text)]">{fmt(last.c, 2)}</div>
            </div>
            <div
              className={`lp-mono mb-1 rounded px-1.5 py-0.5 ${dayChange >= 0 ? "bg-[rgba(16,195,158,0.14)] text-[var(--lp-up)]" : "bg-[rgba(255,77,94,0.14)] text-[var(--lp-down)]"}`}
            >
              {signed(dayChange, 2, "%")}
            </div>
            <div className="lp-mono ml-auto hidden gap-3 text-[10px] sm:flex">
              <span>
                O <b className="font-medium text-[var(--lp-text)]">{fmt(last.o, 0)}</b>
              </span>
              <span>
                H <b className="font-medium text-[var(--lp-text)]">{fmt(last.h, 0)}</b>
              </span>
              <span>
                L <b className="font-medium text-[var(--lp-text)]">{fmt(last.l, 0)}</b>
              </span>
              <span>
                C <b className="font-medium text-[var(--lp-text)]">{fmt(last.c, 0)}</b>
              </span>
            </div>
          </div>
          <svg viewBox={`0 0 ${W} ${H}`} className="block w-full" style={{ aspectRatio: `${W} / ${H}` }}>
            <defs>
              <linearGradient id="lpEma" x1="0" x2="1">
                <stop offset="0" stopColor="#2962ff" />
                <stop offset="1" stopColor="#22d3ee" />
              </linearGradient>
              <linearGradient id="lpArea" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#22d3ee" stopOpacity="0.16" />
                <stop offset="1" stopColor="#22d3ee" stopOpacity="0" />
              </linearGradient>
            </defs>
            {geo.grid.map((t) => (
              <g key={t}>
                <line x1={PAD.l} x2={W - PAD.r} y1={geo.y(t)} y2={geo.y(t)} stroke="rgba(255,255,255,0.06)" />
                <text x={W - PAD.r + 8} y={geo.y(t) + 3.5} fill="#8d91a0" fontSize="9" fontFamily="var(--lp-mono)">
                  {fmt(t, 0)}
                </text>
              </g>
            ))}
            <path
              d={`${geo.path} L${xLast.toFixed(1)},${H - PAD.b} L${geo.x(0).toFixed(1)},${H - PAD.b} Z`}
              fill="url(#lpArea)"
              className="lp-fade-up"
              style={cssVars({ "--d": "1.8s" })}
            />
            {candles.map((k, i) => {
              const x = geo.x(i);
              const color = k.c >= k.o ? "#10c39e" : "#ff4d5e";
              const yO = geo.y(k.o);
              const yC = geo.y(k.c);
              const top = Math.min(yO, yC);
              const hgt = Math.max(1.5, Math.abs(yO - yC));
              return (
                <g key={k.id} className="lp-candle" style={cssVars({ "--i": k.fresh ? 0 : i })}>
                  <line x1={x} x2={x} y1={geo.y(k.h)} y2={geo.y(k.l)} stroke={color} strokeWidth={1.1} />
                  <rect x={x - bw / 2} y={top} width={bw} height={hgt} fill={color} rx={0.8} />
                </g>
              );
            })}
            <path d={geo.path} pathLength={1} className="lp-draw" fill="none" stroke="url(#lpEma)" strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" />
            <line x1={PAD.l} x2={W - PAD.r} y1={yLast} y2={yLast} stroke={lastColor} strokeDasharray="3 4" opacity={0.75} />
            <rect x={W - PAD.r + 3} y={yLast - 8} width={PAD.r - 6} height={16} rx={3} fill={lastColor} />
            <text x={W - PAD.r / 2} y={yLast + 3.5} textAnchor="middle" fill="#06070a" fontSize="9.5" fontWeight="600" fontFamily="var(--lp-mono)">
              {fmt(last.c, 0)}
            </text>
            <circle cx={xLast} cy={yLast} r={3} fill={lastColor} />
            <circle cx={xLast} cy={yLast} r={3} fill="none" stroke={lastColor}>
              <animate attributeName="r" from="3" to="14" dur="1.6s" repeatCount="indefinite" />
              <animate attributeName="opacity" from="0.8" to="0" dur="1.6s" repeatCount="indefinite" />
            </circle>
          </svg>
        </div>

        {/* order ticket */}
        <aside className="hidden border-l border-[var(--lp-line)] p-3 lg:block">
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-[var(--lp-panel)] p-1 text-center font-semibold">
            <span className="rounded-md bg-[var(--lp-up)] py-1.5 text-[#06070a]">Buy</span>
            <span className="py-1.5">Sell</span>
          </div>
          <Field label="Order type" value="Market" />
          <Field label="Amount" value="0.25 BTC" />
          <Field label="Cost" value={`${fmt(last.c * 0.25, 2)} USDT`} />
          <div className="mt-3 h-1 rounded bg-[var(--lp-panel-2)]">
            <div className="h-full w-[32%] rounded bg-gradient-to-r from-[var(--lp-blue)] to-[var(--lp-cyan)]" />
          </div>
          <div className="mt-1 flex justify-between text-[9px]">
            <span>0%</span>
            <span>25%</span>
            <span>50%</span>
            <span>75%</span>
            <span>100%</span>
          </div>
          <div className="mt-4 w-full rounded-lg bg-[var(--lp-up)] py-2 text-center text-[12px] font-semibold text-[#06070a]">Buy BTC/USDT</div>
          <div className="mt-3 flex justify-between text-[10px]">
            <span>Available</span>
            <span className="lp-mono text-[var(--lp-text)]">75,687.50 USDT</span>
          </div>
          <p className="mt-2 text-[9.5px] leading-[14px]">Paper order. Nothing is sent to an exchange.</p>
        </aside>
      </div>

      {/* positions */}
      <div className="border-t border-[var(--lp-line)]">
        <div className="grid grid-cols-[1.3fr_0.7fr_0.8fr_1.3fr] gap-2 px-4 py-1.5 text-[9.5px] uppercase tracking-wider sm:grid-cols-[1.3fr_0.7fr_0.8fr_0.9fr_1.3fr]">
          <span>Position</span>
          <span>Side</span>
          <span className="text-right">Size</span>
          <span className="hidden text-right sm:block">Entry</span>
          <span className="text-right">P&amp;L</span>
        </div>
        {positions.map((p) => (
          <div key={p.sym} className="grid grid-cols-[1.3fr_0.7fr_0.8fr_1.3fr] gap-2 border-t border-[var(--lp-line)] px-4 py-2 sm:grid-cols-[1.3fr_0.7fr_0.8fr_0.9fr_1.3fr]">
            <span className="font-medium text-[var(--lp-text)]">{p.sym}</span>
            <span className={p.side === "Long" ? up : down}>{p.side}</span>
            <span className="lp-mono text-right">{p.size}</span>
            <span className="lp-mono hidden text-right sm:block">{fmt(p.entry, 2)}</span>
            <span className={`lp-mono text-right ${p.pnl >= 0 ? up : down}`}>
              {signed(p.pnl, 2)} <span className="opacity-70">({signed(p.pct, 2, "%")})</span>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="mt-2.5 flex h-8 items-center justify-between rounded-lg bg-[var(--lp-panel)] px-2.5 shadow-[inset_0_0_0_1px_var(--lp-line)]">
      <span>{label}</span>
      <span className="lp-mono text-[var(--lp-text)]">{value}</span>
    </div>
  );
}
