// "Everything a trader needs": the bento grid. Each card carries a small animated illustration built from
// CSS and inline SVG, gated on the card's scroll reveal (the wrapper's .is-in) so it plays when seen.
import { useMemo, type MouseEvent, type ReactNode } from "react";
import { cssVars, ema, fmt, genCandles, useCountUp, useInView } from "./hooks";

/** Writes the cursor position into --mx / --my so .lp-card's spotlight follows it. */
function spotlight(e: MouseEvent<HTMLElement>) {
  const el = e.currentTarget;
  const r = el.getBoundingClientRect();
  el.style.setProperty("--mx", `${e.clientX - r.left}px`);
  el.style.setProperty("--my", `${e.clientY - r.top}px`);
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="text-[12px] font-semibold uppercase tracking-[0.16em] text-[var(--lp-cyan)]">{children}</p>;
}

export function SectionHead({ eyebrow, title, body, align = "center" }: { eyebrow: string; title: ReactNode; body: string; align?: "center" | "left" }) {
  const centered = align === "center";
  return (
    <div className={`${centered ? "mx-auto text-center" : ""} max-w-[760px]`}>
      <div data-reveal>
        <Eyebrow>{eyebrow}</Eyebrow>
      </div>
      <h2 data-reveal className="lp-display mt-4 text-[clamp(2rem,4.6vw,3.6rem)] font-bold leading-[1.02] text-[var(--lp-text)]" style={cssVars({ "--d": "0.08s" })}>
        {title}
      </h2>
      <p data-reveal className={`${centered ? "mx-auto" : ""} mt-5 max-w-[58ch] text-[16px] leading-relaxed text-[var(--lp-muted)]`} style={cssVars({ "--d": "0.16s" })}>
        {body}
      </p>
    </div>
  );
}

function Card({ eyebrow, title, body, children, className = "" }: { eyebrow: string; title: string; body: string; children: ReactNode; className?: string }) {
  return (
    <article className={`lp-card flex h-full flex-col ${className}`} onMouseMove={spotlight}>
      <div className="relative z-[1] p-6 sm:p-7">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--lp-cyan)]">{eyebrow}</p>
        <h3 className="lp-display mt-2 text-[22px] font-semibold leading-tight text-[var(--lp-text)]">{title}</h3>
        <p className="mt-2 max-w-[50ch] text-[14px] leading-relaxed text-[var(--lp-muted)]">{body}</p>
      </div>
      <div className="relative z-[1] mt-auto">{children}</div>
    </article>
  );
}

export function Features() {
  return (
    <section id="features" className="relative scroll-mt-20 px-5 py-24 sm:px-8 sm:py-32">
      <div className="lp-orb" style={{ width: 600, height: 600, left: "-12%", top: "20%", background: "radial-gradient(circle, rgba(41,98,255,0.4), transparent 60%)" }} />
      <div className="relative mx-auto max-w-[1200px]">
        <SectionHead
          eyebrow="The platform"
          title={
            <>
              Everything a trader needs.
              <br />
              <span className="lp-grad-text">Nothing you&rsquo;d regret.</span>
            </>
          }
          body="A full charting terminal, a paper account with a real ledger, a backtesting lab and an AI analyst. One screen, one login, zero real money."
        />
        <div className="mt-14 grid gap-4 md:grid-cols-6">
          <div data-reveal className="min-w-0 md:col-span-4">
            <TerminalCard />
          </div>
          <div data-reveal className="min-w-0 md:col-span-2" style={cssVars({ "--d": "0.1s" })}>
            <PaperCard />
          </div>
          <div data-reveal className="min-w-0 md:col-span-2">
            <BacktestCard />
          </div>
          <div data-reveal className="min-w-0 md:col-span-2" style={cssVars({ "--d": "0.1s" })}>
            <AiCard />
          </div>
          <div data-reveal className="min-w-0 md:col-span-2" style={cssVars({ "--d": "0.2s" })}>
            <CalendarCard />
          </div>
          <div data-reveal className="min-w-0 md:col-span-3">
            <ScriptCard />
          </div>
          <div data-reveal className="min-w-0 md:col-span-3" style={cssVars({ "--d": "0.1s" })}>
            <PanelsCard />
          </div>
        </div>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- terminal */
const TW = 560;
const TH = 190;
function TerminalCard() {
  const candles = useMemo(() => genCandles(44, 3, 100, 0.012), []);
  const geo = useMemo(() => {
    const hi = Math.max(...candles.map((k) => k.h));
    const lo = Math.min(...candles.map((k) => k.l));
    const span = hi - lo || 1;
    const y = (v: number) => 10 + ((hi - v) / span) * (TH - 24);
    const step = TW / candles.length;
    const x = (i: number) => i * step + step / 2;
    const line = ema(
      candles.map((k) => k.c),
      9,
    );
    const path = line.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    return { y, x, step, path };
  }, [candles]);
  const chips = ["EMA 9", "RSI 14", "VWAP", "Bollinger", "Ichimoku", "Supertrend", "Fib retracement", "Pitchfork"];
  return (
    <Card eyebrow="Terminal" title="Charts that feel like the pros&rsquo; desk." body="Candles, 29 indicators, 70+ drawing tools, multi-chart layouts, depth, heatmaps, a screener and alerts. Keyboard-first, with a command palette.">
      <div className="px-6 pb-2 sm:px-7">
        <div className="flex flex-wrap gap-1.5">
          {chips.map((c, i) => (
            <span key={c} className="lp-line-in rounded-full bg-[var(--lp-panel-2)] px-2.5 py-1 text-[11px] text-[var(--lp-text)] shadow-[inset_0_0_0_1px_var(--lp-line)]" style={cssVars({ "--i": i })}>
              {c}
            </span>
          ))}
        </div>
      </div>
      <svg viewBox={`0 0 ${TW} ${TH}`} className="block w-full" style={{ aspectRatio: `${TW} / ${TH}` }} aria-hidden>
        <defs>
          <linearGradient id="lpEma2" x1="0" x2="1">
            <stop offset="0" stopColor="#2962ff" />
            <stop offset="1" stopColor="#22d3ee" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={0} x2={TW} y1={TH * f} y2={TH * f} stroke="rgba(255,255,255,0.05)" />
        ))}
        {candles.map((k, i) => {
          const x = geo.x(i);
          const color = k.c >= k.o ? "#10c39e" : "#ff4d5e";
          const yO = geo.y(k.o);
          const yC = geo.y(k.c);
          return (
            <g key={k.id} className="lp-candle-on" style={cssVars({ "--i": i })}>
              <line x1={x} x2={x} y1={geo.y(k.h)} y2={geo.y(k.l)} stroke={color} strokeWidth={1.1} />
              <rect x={x - geo.step * 0.3} y={Math.min(yO, yC)} width={geo.step * 0.6} height={Math.max(1.5, Math.abs(yO - yC))} fill={color} rx={0.8} />
            </g>
          );
        })}
        <path d={geo.path} pathLength={1} className="lp-draw-on" fill="none" stroke="url(#lpEma2)" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
        <g className="lp-fill-on">
          <line x1={0} x2={0} y1={0} y2={TH} stroke="rgba(255,255,255,0.35)" strokeDasharray="2 3">
            <animate attributeName="x1" values={`40;${TW - 40};40`} dur="11s" repeatCount="indefinite" calcMode="spline" keySplines="0.4 0 0.2 1;0.4 0 0.2 1" />
            <animate attributeName="x2" values={`40;${TW - 40};40`} dur="11s" repeatCount="indefinite" calcMode="spline" keySplines="0.4 0 0.2 1;0.4 0 0.2 1" />
          </line>
        </g>
      </svg>
    </Card>
  );
}

/* ---------------------------------------------------------------- paper trading */
function PaperCard() {
  const [ref, inView] = useInView<HTMLDivElement>(0.25);
  const equity = useCountUp(100000, inView, 2000);
  const ledger = [
    ["BUY", "0.25 BTC @ 95,120.00", "up"],
    ["SELL", "2.00 ETH @ 3,480.00", "down"],
    ["P&L", "+412.60 USDT realised", "up"],
  ] as const;
  return (
    <Card eyebrow="Paper trading" title="A virtual balance in a real ledger." body="100,000 USDT to start. Market and limit orders fill against live prices and land in an append-only ledger you can audit line by line.">
      <div ref={ref} className="px-6 pb-6 sm:px-7">
        <div className="rounded-2xl bg-[var(--lp-bg)] p-4 shadow-[inset_0_0_0_1px_var(--lp-line)]">
          <div className="text-[10px] uppercase tracking-wider text-[var(--lp-muted)]">Equity</div>
          <div className="lp-mono lp-grad-text mt-1 text-[26px] font-semibold leading-none">{fmt(equity, 2)}</div>
          <div className="mt-1 text-[11px] text-[var(--lp-muted)]">USDT · paper</div>
          <div className="mt-4 space-y-1.5">
            {ledger.map(([k, v, dir], i) => (
              <div key={k} className="lp-line-in lp-mono flex items-center gap-2 text-[11px]" style={cssVars({ "--i": i + 2 })}>
                <span className={`w-9 rounded px-1 text-center text-[9.5px] font-semibold ${dir === "up" ? "bg-[rgba(16,195,158,0.15)] text-[var(--lp-up)]" : "bg-[rgba(255,77,94,0.15)] text-[var(--lp-down)]"}`}>{k}</span>
                <span className="text-[var(--lp-text)]">{v}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Card>
  );
}

/* ---------------------------------------------------------------- backtesting */
export function equityPath(n: number, seed: number, w: number, h: number, pad = 6): { line: string; area: string } {
  const candles = genCandles(n, seed, 100, 0.02);
  const vals = candles.map((k) => k.c);
  const hi = Math.max(...vals);
  const lo = Math.min(...vals);
  const span = hi - lo || 1;
  const pts = vals.map((v, i) => [(i / (n - 1)) * w, pad + ((hi - v) / span) * (h - pad * 2)] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return { line, area: `${line} L${w},${h} L0,${h} Z` };
}

function BacktestCard() {
  const p = useMemo(() => equityPath(70, 21, 320, 110), []);
  return (
    <Card eyebrow="Backtesting" title="Replay history bar by bar." body="Trade any past range as if it were live, lock the result, then study the journal and analytics.">
      <div className="px-6 pb-6 sm:px-7">
        <div className="flex gap-2">
          {[
            ["Win rate", "58%"],
            ["Profit factor", "1.92"],
          ].map(([k, v], i) => (
            <div key={k} className="lp-line-in flex-1 rounded-xl bg-[var(--lp-bg)] px-3 py-2 shadow-[inset_0_0_0_1px_var(--lp-line)]" style={cssVars({ "--i": i })}>
              <div className="text-[10px] text-[var(--lp-muted)]">{k}</div>
              <div className="lp-mono text-[16px] font-semibold text-[var(--lp-text)]">{v}</div>
            </div>
          ))}
        </div>
        <svg viewBox="0 0 320 110" className="mt-3 block w-full" aria-hidden>
          <defs>
            <linearGradient id="lpEq" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#4fd08a" stopOpacity="0.35" />
              <stop offset="1" stopColor="#4fd08a" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={p.area} fill="url(#lpEq)" className="lp-fill-on" />
          <path d={p.line} pathLength={1} className="lp-draw-on" fill="none" stroke="#4fd08a" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
    </Card>
  );
}

/* ---------------------------------------------------------------- ai */
function AiCard() {
  return (
    <Card eyebrow="AI analyst" title="An analyst who has read the tape." body="Ask about any chart. It pulls candles, indicators, news and the calendar, streams its reasoning and draws charts inline.">
      <div className="space-y-2 px-6 pb-6 sm:px-7">
        <div className="lp-line-in ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-md bg-[var(--lp-panel-2)] px-3.5 py-2 text-[13px] text-[var(--lp-text)]" style={cssVars({ "--i": 0 })}>
          Why did SOL sell off at 14:00?
        </div>
        <div className="lp-line-in flex flex-wrap gap-1.5" style={cssVars({ "--i": 1 })}>
          {["get_candles SOLUSDT 15m", "news · 13:45–14:15"].map((t) => (
            <span key={t} className="lp-mono rounded-md bg-[rgba(41,98,255,0.14)] px-2 py-0.5 text-[10.5px] text-[#8fb6ff]">
              {t}
            </span>
          ))}
        </div>
        <div className="lp-line-in w-fit max-w-[92%] rounded-2xl rounded-bl-md bg-[var(--lp-bg)] px-3.5 py-2.5 text-[13px] leading-relaxed text-[var(--lp-text)] shadow-[inset_0_0_0_1px_var(--lp-line)]" style={cssVars({ "--i": 2 })}>
          Volume spiked 4× on the 14:00 candle right after the ETF headline. Price lost the session VWAP and
          <span className="lp-typing ml-1.5 inline-flex gap-0.5 align-middle">
            <span />
            <span />
            <span />
          </span>
        </div>
      </div>
    </Card>
  );
}

/* ---------------------------------------------------------------- calendar */
function CalendarCard() {
  const events: Record<number, string> = { 3: "#f7a600", 8: "#ff4d5e", 12: "#f7a600", 17: "#ff4d5e", 18: "#f7a600", 24: "#22d3ee", 26: "#f7a600" };
  return (
    <Card eyebrow="Calendar & news" title="Events that follow your chart." body="Economic releases, earnings and Forex, Indian and crypto news, grouped by day and filtered to what you're trading.">
      <div className="px-6 pb-6 sm:px-7">
        <div className="rounded-2xl bg-[var(--lp-bg)] p-3 shadow-[inset_0_0_0_1px_var(--lp-line)]">
          <div className="mb-2 grid grid-cols-7 text-center text-[9px] uppercase tracking-wider text-[var(--lp-muted)]">
            {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
              <span key={i}>{d}</span>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {Array.from({ length: 28 }, (_, i) => {
              const c = events[i];
              const today = i === 17;
              return (
                <div
                  key={i}
                  className={`lp-line-in relative flex h-7 items-center justify-center rounded-md text-[10px] ${today ? "bg-[rgba(34,211,238,0.14)] text-[var(--lp-cyan)] shadow-[inset_0_0_0_1px_rgba(34,211,238,0.5)]" : "text-[var(--lp-muted)]"}`}
                  style={cssVars({ "--i": i * 0.25 })}
                >
                  {i + 1}
                  {c && <span className="lp-dot absolute bottom-0.5 right-0.5" style={cssVars({ width: 5, height: 5, "--c": c })} />}
                </div>
              );
            })}
          </div>
          <div className="lp-line-in mt-3 flex items-center justify-between rounded-lg bg-[var(--lp-panel)] px-2.5 py-1.5 text-[11px]" style={cssVars({ "--i": 9 })}>
            <span className="text-[var(--lp-text)]">RBI policy decision</span>
            <span className="lp-mono text-[var(--lp-amber)]">10:00 IST</span>
          </div>
        </div>
      </div>
    </Card>
  );
}

/* ---------------------------------------------------------------- script */
function ScriptCard() {
  const lines: ReactNode[] = [
    <>
      <span className="c">{"//@name EMA Trend Strategy"}</span>
    </>,
    <>
      fast = <span className="f">ema</span>(close, <span className="f">input.int</span>(<span className="s">"Fast EMA"</span>, <span className="n">9</span>))
    </>,
    <>
      slow = <span className="f">ema</span>(close, <span className="f">input.int</span>(<span className="s">"Slow EMA"</span>, <span className="n">21</span>))
    </>,
    <>
      trend = <span className="f">ema</span>(close, <span className="n">200</span>)
    </>,
    <>
      longOk = <span className="f">crossover</span>(fast, slow) <span className="k">and</span> close &gt; trend
    </>,
    <>
      <span className="f">strategy.entry</span>(<span className="s">"L"</span>, <span className="s">"long"</span>, longOk)
    </>,
    <>
      <span className="f">strategy.close</span>(<span className="s">"L"</span>, <span className="f">crossunder</span>(fast, slow))
    </>,
  ];
  return (
    <Card eyebrow="Strategy script" title="Write a strategy in seven lines." body="A Pine-style script language with inputs, plots, fills, signals, alerts and strategy calls. Run it in the Tester, then replay it live in a backtest session.">
      <div className="px-6 pb-6 sm:px-7">
        <div className="lp-code lp-mono overflow-x-auto rounded-2xl bg-[var(--lp-bg)] p-4 text-[12px] leading-[1.7] text-[#cdd3e0] shadow-[inset_0_0_0_1px_var(--lp-line)]">
          <div className="mb-2 flex items-center gap-1.5">
            <span className="size-2.5 rounded-full bg-[#ff5f57]" />
            <span className="size-2.5 rounded-full bg-[#febc2e]" />
            <span className="size-2.5 rounded-full bg-[#28c840]" />
            <span className="ml-2 text-[10px] text-[var(--lp-muted)]">ema-trend.script</span>
          </div>
          {lines.map((l, i) => (
            <div key={i} className={`lp-line-in whitespace-nowrap ${i === lines.length - 1 ? "lp-caret" : ""}`} style={cssVars({ "--i": i })}>
              <span className="mr-3 inline-block w-4 select-none text-right text-[var(--lp-muted)] opacity-60">{i + 1}</span>
              {l}
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}

/* ---------------------------------------------------------------- panels */
const PANELS = ["Watchlist", "Depth", "Heatmap", "Screener", "Alerts", "Options", "Portfolio", "Journal", "News", "Calendar", "Research", "Tester", "Script", "Builder", "Console", "Objects", "Details", "Paper", "Trade", "AI"];
function PanelsCard() {
  const row = (items: string[], reverse: boolean, key: string) => (
    <div className="lp-marquee-mask overflow-hidden" key={key}>
      <div className={`lp-marquee ${reverse ? "is-reverse" : ""}`} style={cssVars({ "--dur": reverse ? "34s" : "40s" })}>
        {[0, 1].map((n) => (
          <ul key={n} className="flex shrink-0 gap-2 pr-2">
            {items.map((p) => (
              <li key={p} className="flex items-center gap-2 whitespace-nowrap rounded-full bg-[var(--lp-panel-2)] px-3 py-1.5 text-[12px] text-[var(--lp-text)] shadow-[inset_0_0_0_1px_var(--lp-line)]">
                <span className="size-1.5 rounded-full bg-gradient-to-r from-[var(--lp-blue)] to-[var(--lp-cyan)]" />
                {p}
              </li>
            ))}
          </ul>
        ))}
      </div>
    </div>
  );
  return (
    <Card eyebrow="Workspace" title="Twenty panels. Your layout." body="Dock, split and save layouts of every panel in the terminal. Switch between them with the command palette, and your workspace follows you to the next session.">
      <div className="space-y-2 pb-7">
        {row(PANELS.slice(0, 10), false, "a")}
        {row(PANELS.slice(10), true, "b")}
      </div>
    </Card>
  );
}
