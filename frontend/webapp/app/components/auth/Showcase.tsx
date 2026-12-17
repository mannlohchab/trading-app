// The right half of the sign-in pages: what TradingGurukul does, shown rather than told. A sample EUR/USD
// chart with the support level the AI drew, the AI's steps beside it, and a line from the landing
// site's manifesto. Everything here is illustrative and marked "Sample".

import { Logo } from "../Logo";

const PAIR = "EUR/USD";
const SUPPORT = 1.079;
// Hourly closes: two tests of support, then the move up.
const CLOSES = [
  1.0812, 1.0818, 1.0809, 1.0801, 1.0794, 1.0791, 1.0799, 1.0806, 1.0803, 1.0795, 1.079, 1.0793, 1.0802, 1.0811,
  1.0808, 1.0798, 1.0792, 1.0797, 1.0809, 1.0818, 1.0815, 1.0824, 1.0831, 1.0826, 1.0834, 1.0839, 1.0836, 1.0842,
];

const W = 420;
const H = 140;
const LO = 1.0778;
const HI = 1.0852;
const x = (i: number) => 6 + (i / (CLOSES.length - 1)) * (W - 18);
const y = (p: number) => 8 + (1 - (p - LO) / (HI - LO)) * (H - 16);

const LINE = CLOSES.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p).toFixed(1)}`).join(" ");
const AREA = `${LINE} L${x(CLOSES.length - 1).toFixed(1)} ${H} L${x(0).toFixed(1)} ${H} Z`;
const LAST = CLOSES[CLOSES.length - 1];
const CHANGE = ((LAST - CLOSES[0]) / CLOSES[0]) * 100;

const STEPS: { time: string; text: string; tone: "text" | "hi" | "accent" }[] = [
  { time: "09:41", text: `You: where's support on ${PAIR}?`, tone: "text" },
  { time: "09:41", text: `Found 3 touches at ${SUPPORT.toFixed(4)} on the 1H`, tone: "hi" },
  { time: "09:42", text: "Drew the support line on your chart", tone: "accent" },
  { time: "09:42", text: "Added RSI (14) below the price", tone: "accent" },
];

export function Showcase() {
  return (
    <aside className="au__show" aria-label="What TradingGurukul does">
      <div className="au__stage">
        <p className="au__pill au-rise" style={{ "--d": "250ms" } as React.CSSProperties}>
          <span className="au__live" aria-hidden />
          AI research lab for trading
          <i aria-hidden>·</i>
          <span>Paper trading only</span>
        </p>

        <div className="au__cards">
          <figure className="au__panel au__chart au-rise" style={{ "--d": "380ms" } as React.CSSProperties}>
            <figcaption className="au__chart-head">
              <span className="au__mono-label">
                {PAIR} · 1H <em className="au__sim">Sample</em>
              </span>
              <span className="au__legend" aria-hidden>
                <span>
                  <i className="au__sw au__sw--line" /> Price
                </span>
                <span>
                  <i className="au__sw au__sw--dash" /> AI support
                </span>
              </span>
            </figcaption>
            <div className="au__price">
              <strong>{LAST.toFixed(4)}</strong>
              <span className="au__chg">
                {CHANGE >= 0 ? "+" : "−"}
                {Math.abs(CHANGE).toFixed(2)}%
              </span>
            </div>
            <div className="au__plot">
              <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="au__svg" role="img" aria-label={`Sample ${PAIR} hourly chart rising from support at ${SUPPORT.toFixed(4)} to ${LAST.toFixed(4)}`}>
                <defs>
                  <linearGradient id="au-area" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.2" />
                    <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
                  </linearGradient>
                </defs>
                {[0.25, 0.5, 0.75].map((k) => (
                  <line key={k} x1="0" x2={W} y1={H * k} y2={H * k} className="au__grid" vectorEffect="non-scaling-stroke" />
                ))}
                <path d={AREA} fill="url(#au-area)" className="au__area" />
                <line x1="0" x2={W} y1={y(SUPPORT)} y2={y(SUPPORT)} className="au__support" vectorEffect="non-scaling-stroke" />
                <path d={LINE} pathLength={1} className="au__line" vectorEffect="non-scaling-stroke" />
              </svg>
              <span className="au__level" style={{ top: `${(y(SUPPORT) / H) * 100}%` }}>
                {SUPPORT.toFixed(4)}
              </span>
              <span className="au__end" style={{ left: `${(x(CLOSES.length - 1) / W) * 100}%`, top: `${(y(LAST) / H) * 100}%` }} aria-hidden />
            </div>
          </figure>

          <section className="au__panel au__ai au-rise" style={{ "--d": "620ms" } as React.CSSProperties} aria-label="TradingGurukul AI steps">
            <header className="au__ai-head">
              <span>TradingGurukul AI · {PAIR}</span>
              <span className="au__tag">Applied</span>
            </header>
            <ol className="au__steps">
              {STEPS.map((s, i) => (
                <li key={i} className="au-rise" style={{ "--d": `${1000 + i * 320}ms` } as React.CSSProperties}>
                  <span className={`au__dot au__dot--${s.tone}`} aria-hidden />
                  <time>{s.time}</time>
                  <span>{s.text}</span>
                </li>
              ))}
            </ol>
          </section>
        </div>

        <figure className="au__quote au-rise" style={{ "--d": "800ms" } as React.CSSProperties}>
          <span className="au__qmark" aria-hidden>
            “
          </span>
          <blockquote>
            Most models are built to impress a backtest. Ours are built to <em>survive a market.</em>
          </blockquote>
          <figcaption className="au__by">
            <Logo title="" />
            <span>
              <b>TradingGurukul</b>
              <small>From our manifesto</small>
            </span>
          </figcaption>
        </figure>
      </div>
    </aside>
  );
}
