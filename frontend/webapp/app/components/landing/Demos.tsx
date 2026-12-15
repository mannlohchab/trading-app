// Two deep-dive sections: the backtesting lab (sample session card) and the AI analyst (a scripted,
// clearly labelled demo conversation that types itself out when scrolled into view).
import { useEffect, useMemo, useState } from "react";
import { Eyebrow, equityPath } from "./Features";
import { cssVars, fmt, prefersReducedMotion, useCountUp, useInView, useTypewriter } from "./hooks";

function Check() {
  return (
    <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-[rgba(79,208,138,0.14)] text-[var(--lp-mint)]">
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M5 12l5 5L20 7" />
      </svg>
    </span>
  );
}

/* ---------------------------------------------------------------- backtesting */
const BT_POINTS = [
  ["Sessions with a lifecycle", "create, start, finish, lock. Results can't be quietly rewritten afterwards."],
  ["Bar-by-bar replay", "trade the past in the real terminal, with the same panels, tools and order ticket."],
  ["A trader's journal", "notes, tags and playbook checklists on every trade, plus CSV export."],
  ["Analytics that answer questions", "win rate, profit factor, drawdown and breakdowns by setup, session and day."],
  ["Share a session", "a public read-only link for a mentor, a friend or your future self."],
];

export function BacktestDemo() {
  const [ref, inView] = useInView<HTMLDivElement>(0.3);
  const win = useCountUp(58.3, inView);
  const pf = useCountUp(1.92, inView);
  const dd = useCountUp(7.4, inView);
  const trades = useCountUp(142, inView);
  const eq = useMemo(() => equityPath(140, 11, 600, 180, 10), []);
  const checks = ["Higher-timeframe trend aligned", "Entry at retest, not breakout", "Stop beyond structure", "Risk ≤ 1% of equity"];

  return (
    <section id="backtesting" className="relative scroll-mt-20 px-5 py-24 sm:px-8 sm:py-32">
      <div className="lp-orb" style={{ width: 560, height: 560, right: "-14%", top: "5%", background: "radial-gradient(circle, rgba(124,92,255,0.45), transparent 60%)", ["--d" as string]: "-8s" }} />
      <div className="relative mx-auto grid max-w-[1200px] items-center gap-12 lg:grid-cols-[1fr_1.2fr] lg:gap-16">
        <div>
          <div data-reveal="left">
            <Eyebrow>Backtesting lab</Eyebrow>
            <h2 className="lp-display mt-4 text-[clamp(2rem,4.4vw,3.4rem)] font-bold leading-[1.02] text-[var(--lp-text)]">
              Replay the past.
              <br />
              <span className="lp-grad-text">Rehearse the future.</span>
            </h2>
            <p className="mt-5 max-w-[52ch] text-[16px] leading-relaxed text-[var(--lp-muted)]">
              Pick an instrument and a date range, then trade it candle by candle as if it were live. When the session ends it locks, and the numbers tell you the truth about your edge.
            </p>
          </div>
          <ul className="mt-8 space-y-3.5">
            {BT_POINTS.map(([t, b], i) => (
              <li key={t} data-reveal className="flex gap-3 text-[15px] leading-relaxed" style={cssVars({ "--d": `${0.15 + i * 0.07}s` })}>
                <Check />
                <span>
                  <b className="font-medium text-[var(--lp-text)]">{t}:</b> <span className="text-[var(--lp-muted)]">{b}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div data-reveal="right">
          <div ref={ref} className="lp-beam rounded-[26px] bg-[#0a0c11] p-4 shadow-[inset_0_0_0_1px_var(--lp-line-strong),0_50px_120px_-50px_rgba(0,0,0,0.9)] sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-[var(--lp-text)]">BTC/USDT · 1h</span>
                <span className="text-[var(--lp-muted)]">6 Jan – 28 Mar 2026</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="rounded-full bg-[rgba(79,208,138,0.14)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--lp-mint)]">Finished · locked</span>
                <span className="rounded-full bg-[rgba(247,166,0,0.12)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--lp-amber)]">Sample</span>
              </div>
            </div>

            <svg viewBox="0 0 600 180" className="mt-4 block w-full" aria-hidden>
              <defs>
                <linearGradient id="lpEq2" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="#22d3ee" stopOpacity="0.35" />
                  <stop offset="1" stopColor="#22d3ee" stopOpacity="0" />
                </linearGradient>
                <linearGradient id="lpEqLine" x1="0" x2="1">
                  <stop offset="0" stopColor="#2962ff" />
                  <stop offset="0.6" stopColor="#22d3ee" />
                  <stop offset="1" stopColor="#4fd08a" />
                </linearGradient>
              </defs>
              {[0.25, 0.5, 0.75].map((f) => (
                <line key={f} x1={0} x2={600} y1={180 * f} y2={180 * f} stroke="rgba(255,255,255,0.05)" />
              ))}
              <line x1={0} x2={600} y1={120} y2={120} stroke="rgba(255,255,255,0.18)" strokeDasharray="3 4" />
              <text x={4} y={116} fill="#8d91a0" fontSize="9" fontFamily="var(--lp-mono)">
                start 100,000
              </text>
              <path d={eq.area} fill="url(#lpEq2)" className="lp-fill-on" />
              <path d={eq.line} pathLength={1} className="lp-draw-on" fill="none" stroke="url(#lpEqLine)" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
            </svg>

            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                ["Win rate", `${fmt(win, 1)}%`, "text-[var(--lp-text)]"],
                ["Profit factor", fmt(pf, 2), "text-[var(--lp-text)]"],
                ["Max drawdown", `−${fmt(dd, 1)}%`, "text-[var(--lp-down)]"],
                ["Trades", fmt(trades, 0), "text-[var(--lp-text)]"],
              ].map(([k, v, cls]) => (
                <div key={k} className="rounded-xl bg-[var(--lp-panel)] px-3 py-2.5 shadow-[inset_0_0_0_1px_var(--lp-line)]">
                  <div className="text-[10px] uppercase tracking-wider text-[var(--lp-muted)]">{k}</div>
                  <div className={`lp-mono mt-0.5 text-[18px] font-semibold ${cls}`}>{v}</div>
                </div>
              ))}
            </div>

            <div className="mt-5">
              <div className="mb-2 flex items-center justify-between text-[11px] text-[var(--lp-muted)]">
                <span className="flex items-center gap-1.5">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                    <path d="M7 4l12 8-12 8z" />
                  </svg>
                  Replay
                </span>
                <span className="lp-mono">1h · 1,968 bars</span>
              </div>
              <div className="lp-scrub" />
            </div>

            <div className="mt-5 rounded-2xl bg-[var(--lp-panel)] p-3.5 shadow-[inset_0_0_0_1px_var(--lp-line)]">
              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                <span className="lp-mono text-[var(--lp-muted)]">#87</span>
                <span className="font-medium text-[var(--lp-text)]">Long · breakout retest</span>
                <span className="lp-mono ml-auto text-[var(--lp-up)]">+1.8R</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {["A+ setup", "Plan followed", "London open"].map((t) => (
                  <span key={t} className="rounded-full bg-[rgba(41,98,255,0.14)] px-2 py-0.5 text-[10.5px] text-[#8fb6ff]">
                    {t}
                  </span>
                ))}
              </div>
              <ul className="mt-3 grid gap-1.5 text-[12px] text-[var(--lp-muted)] sm:grid-cols-2">
                {checks.map((c, i) => (
                  <li key={c} className="lp-line-in flex items-center gap-2" style={cssVars({ "--i": i + 4 })}>
                    <Check />
                    {c}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- ai */
const QUESTION = "Is BTC overextended on the 4H? I'm paper-long from 93,400.";
const ANSWER =
  "On the 4H, BTC is 5.8% above its 200-EMA and RSI(14) is at 71.3, overbought for the first time since the breakout above 92,000. Stretched, but not a reversal signal by itself: the last three times RSI crossed 70 in this trend, price went sideways for two to four days instead of dropping. If you want to stay in, a trailing stop under the 4H swing low at 95,120 keeps you in the trend without guessing the top.";
const TOOLS = ["get_candles BTCUSDT 4h · 400", "rsi(14) · ema(200)", "find_swings · last 48 bars"];

export function AiDemo() {
  const [ref, inView] = useInView<HTMLDivElement>(0.35);
  const [stage, setStage] = useState(0);
  useEffect(() => {
    if (!inView) return;
    if (prefersReducedMotion()) {
      setStage(3);
      return;
    }
    const timers = [300, 1200, 2700].map((ms, i) => window.setTimeout(() => setStage(i + 1), ms));
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [inView]);
  const { shown, done } = useTypewriter(ANSWER, stage >= 3, 60);
  const spark = useMemo(() => equityPath(40, 5, 220, 48, 4), []);

  return (
    <section id="ai" className="relative scroll-mt-20 px-5 py-24 sm:px-8 sm:py-32">
      <div className="lp-orb" style={{ width: 560, height: 560, left: "-12%", bottom: "-10%", background: "radial-gradient(circle, rgba(34,211,238,0.35), transparent 60%)", ["--d" as string]: "-4s" }} />
      <div className="relative mx-auto grid max-w-[1200px] items-center gap-12 lg:grid-cols-[1.15fr_1fr] lg:gap-16">
        <div data-reveal="left" className="order-2 lg:order-1">
          <div ref={ref} className="lp-card !overflow-visible rounded-[26px]">
            <div className="flex items-center gap-3 border-b border-[var(--lp-line)] px-5 py-3.5">
              <img src="/terminal/img/icon.png" alt="" width={26} height={26} className="rounded-lg" />
              <div>
                <div className="text-[13px] font-semibold text-[var(--lp-text)]">AI analyst</div>
                <div className="text-[11px] text-[var(--lp-muted)]">Context: BTC/USDT · 4h · paper account</div>
              </div>
              <span className="ml-auto rounded-full bg-[rgba(247,166,0,0.12)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--lp-amber)]">Illustrative</span>
            </div>
            <div className="min-h-[360px] space-y-3 px-5 py-5 text-[14px] leading-relaxed">
              {stage >= 1 && (
                <div className="lp-fade-up ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-[var(--lp-panel-2)] px-4 py-2.5 text-[var(--lp-text)]" style={cssVars({ "--d": "0s" })}>
                  {QUESTION}
                </div>
              )}
              {stage >= 2 && (
                <div className="lp-fade-up space-y-2" style={cssVars({ "--d": "0s" })}>
                  <div className={`text-[12px] ${stage < 3 ? "lp-shimmer" : "text-[var(--lp-muted)]"}`}>{stage < 3 ? "Reading the tape…" : "Read 3 tools"}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {TOOLS.map((t, i) => (
                      <span key={t} className="lp-mono lp-fade-up rounded-md bg-[rgba(41,98,255,0.14)] px-2 py-0.5 text-[11px] text-[#8fb6ff]" style={cssVars({ "--d": `${i * 0.25}s` })}>
                        {t}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {stage >= 3 && (
                <div className="w-fit max-w-[95%] rounded-2xl rounded-bl-md bg-[var(--lp-bg)] px-4 py-3 text-[var(--lp-text)] shadow-[inset_0_0_0_1px_var(--lp-line)]">
                  <span className={done ? "" : "lp-caret"}>{shown}</span>
                  {done && (
                    <div className="lp-fade-up mt-3 rounded-xl bg-[var(--lp-panel)] p-3 shadow-[inset_0_0_0_1px_var(--lp-line)]" style={cssVars({ "--d": "0.1s" })}>
                      <div className="flex items-center justify-between text-[11px] text-[var(--lp-muted)]">
                        <span>BTC/USDT · 4h · distance to EMA 200</span>
                        <span className="lp-mono text-[var(--lp-up)]">+5.8%</span>
                      </div>
                      <svg viewBox="0 0 220 48" className="mt-1 block w-full" aria-hidden>
                        <path d={spark.area} fill="rgba(34,211,238,0.12)" />
                        <path d={spark.line} pathLength={1} className="lp-draw" style={cssVars({ "--d": "0s" })} fill="none" stroke="#22d3ee" strokeWidth={1.6} strokeLinecap="round" />
                      </svg>
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="px-5 pb-5">
              <div className="flex h-11 items-center gap-3 rounded-full bg-[var(--lp-bg)] px-4 text-[13px] text-[var(--lp-muted)] shadow-[inset_0_0_0_1px_var(--lp-line-strong)]">
                <span className="flex-1 truncate">Ask about any chart, strategy or backtest…</span>
                <span className="flex size-7 items-center justify-center rounded-full bg-gradient-to-br from-[var(--lp-blue)] to-[var(--lp-cyan)] text-white">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M12 19V5M5 12l7-7 7 7" />
                  </svg>
                </span>
              </div>
              <p className="mt-2.5 text-center text-[11px] text-[var(--lp-muted)]">Learning only. Not investment advice.</p>
            </div>
          </div>
        </div>

        <div data-reveal="right" className="order-1 lg:order-2">
          <Eyebrow>AI analyst</Eyebrow>
          <h2 className="lp-display mt-4 text-[clamp(2rem,4.4vw,3.4rem)] font-bold leading-[1.02] text-[var(--lp-text)]">
            Ask the market
            <br />
            <span className="lp-grad-text">anything.</span>
          </h2>
          <p className="mt-5 max-w-[50ch] text-[16px] leading-relaxed text-[var(--lp-muted)]">
            The analyst sees the same data you do. It fetches candles, computes indicators, reads the news and the calendar, then streams an answer you can interrogate, with the charts drawn inline.
          </p>
          <ul className="mt-7 space-y-3.5 text-[15px]">
            {[
              ["Grounded in tools", "every claim comes from a candle, an indicator or a headline it actually fetched."],
              ["Remembers you", "your instruments, timeframes and risk rules carry across conversations."],
              ["A morning brief", "a daily decode of what moved, what's scheduled and what to watch."],
            ].map(([t, b], i) => (
              <li key={t} data-reveal className="flex gap-3 leading-relaxed" style={cssVars({ "--d": `${0.15 + i * 0.07}s` })}>
                <Check />
                <span>
                  <b className="font-medium text-[var(--lp-text)]">{t}:</b> <span className="text-[var(--lp-muted)]">{b}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
