// Public landing page, shown at / to signed-out visitors (app-layout.tsx). Signed-in users never see it:
// / is their AI home. Everything here is static marketing plus local sample data; see the sibling files.
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import "./landing.css";
import { BacktestDemo, AiDemo } from "./Demos";
import { Features, Eyebrow, SectionHead } from "./Features";
import { useDisplayFonts } from "../../lib/fonts";
import { cssVars, useCountUp, useInView, usePointerParallax, useReveal, useScrollTilt } from "./hooks";
import { TerminalMock } from "./TerminalMock";
import { Ticker } from "./Ticker";

const NAV = [
  ["#features", "Features"],
  ["#backtesting", "Backtesting"],
  ["#ai", "AI analyst"],
  ["#how", "How it works"],
  ["#faq", "FAQ"],
] as const;

export function LandingPage() {
  const root = useReveal<HTMLDivElement>();
  useDisplayFonts();
  useEffect(() => {
    const prevTitle = document.title;
    const html = document.documentElement;
    const prevScroll = html.style.scrollBehavior;
    document.title = "TradingGurukul — Trade the future. Risk nothing today.";
    html.style.scrollBehavior = "smooth";
    return () => {
      document.title = prevTitle;
      html.style.scrollBehavior = prevScroll;
    };
  }, []);
  return (
    <div ref={root} className="lp">
      <Nav />
      <main>
        <Hero />
        <Ticker />
        <Features />
        <BacktestDemo />
        <Steps />
        <Stats />
        <AiDemo />
        <Faq />
        <Cta />
      </main>
      <Footer />
    </div>
  );
}

/* ---------------------------------------------------------------- nav */
function Nav() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 24);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  useEffect(() => {
    document.body.style.overflow = open ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [open]);
  return (
    <header className={`lp-nav ${scrolled || open ? "is-scrolled" : ""}`}>
      <div className="mx-auto flex h-16 w-full max-w-[1200px] items-center justify-between px-5 sm:px-8">
        <a href="#top" className="flex items-center gap-2.5 font-semibold tracking-tight text-[var(--lp-text)]" onClick={() => setOpen(false)}>
          <img src="/terminal/img/icon.png" alt="" width={28} height={28} className="rounded-lg" />
          <span className="lp-display text-[17px]">TradingGurukul</span>
        </a>
        <nav className="hidden items-center gap-7 text-[14px] md:flex" aria-label="Page sections">
          {NAV.map(([href, label]) => (
            <a key={href} href={href} className="lp-navlink">
              {label}
            </a>
          ))}
        </nav>
        <div className="hidden items-center gap-2 md:flex">
          <Link to="/login" className="lp-btn lp-btn-ghost lp-btn-sm">
            Log in
          </Link>
          <Link to="/signup" className="lp-btn lp-btn-primary lp-btn-sm">
            Get started
          </Link>
        </div>
        <button
          type="button"
          className={`lp-burger flex size-10 items-center justify-center rounded-full text-[var(--lp-text)] md:hidden ${open ? "is-open" : ""}`}
          aria-expanded={open}
          aria-label={open ? "Close menu" : "Open menu"}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="sr-only">Menu</span>
          <span aria-hidden className="block">
            <span />
            <span />
          </span>
        </button>
      </div>
      {open && (
        <div className="lp-menu fixed inset-x-0 top-16 bottom-0 z-40 flex flex-col bg-[rgba(5,6,8,0.92)] px-6 pt-6 backdrop-blur-xl md:hidden">
          {NAV.map(([href, label], i) => (
            <a key={href} href={href} onClick={() => setOpen(false)} className="lp-display border-b border-[var(--lp-line)] py-4 text-[26px] font-semibold text-[var(--lp-text)]" style={cssVars({ "--i": i })}>
              {label}
            </a>
          ))}
          <div className="lp-menu-item mt-auto flex flex-col gap-3 pb-10" style={cssVars({ "--i": NAV.length })}>
            <Link to="/signup" className="lp-btn lp-btn-primary">
              Start paper trading
            </Link>
            <Link to="/login" className="lp-btn lp-btn-ghost">
              Log in
            </Link>
          </div>
        </div>
      )}
    </header>
  );
}

/* ---------------------------------------------------------------- hero */
/** One word of the headline, masked and slid up. The gradient goes on the inner span: background-clip: text
 *  on a parent would not show through children that are transformed. */
function Word({ text, delay, className = "" }: { text: string; delay: number; className?: string }) {
  return (
    <span className="lp-word">
      <span className={className} style={cssVars({ "--d": `${delay}s` })}>
        {text}
      </span>
    </span>
  );
}

function Hero() {
  const section = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  usePointerParallax(section);
  useScrollTilt(stage, 12);
  const line1 = ["Trade", "the", "future."];
  const line2 = ["Risk", "nothing", "today."];
  return (
    <section id="top" ref={section} className="relative overflow-hidden pb-20 pt-32 sm:pt-40">
      <div className="lp-orb" style={{ width: 720, height: 720, left: "-14%", top: "-18%", background: "radial-gradient(circle, rgba(41,98,255,0.6), transparent 60%)" }} />
      <div className="lp-orb" style={{ width: 620, height: 620, right: "-12%", top: "4%", background: "radial-gradient(circle, rgba(34,211,238,0.42), transparent 60%)", ["--d" as string]: "-7s" }} />
      <div className="lp-orb" style={{ width: 520, height: 520, left: "30%", top: "40%", background: "radial-gradient(circle, rgba(124,92,255,0.3), transparent 60%)", ["--d" as string]: "-12s" }} />
      <div className="lp-grid" />
      <div className="lp-floor" />
      <div className="lp-noise" />

      <div className="relative mx-auto max-w-[1200px] px-5 text-center sm:px-8">
        <div className="lp-fade-up inline-flex items-center gap-2.5 rounded-full bg-[var(--lp-panel-2)] py-1.5 pl-3 pr-4 text-[13px] text-[var(--lp-text)] shadow-[inset_0_0_0_1px_var(--lp-line-strong)] backdrop-blur-md" style={cssVars({ "--d": "0.05s" })}>
          <span className="lp-dot" />
          Live crypto prices · 100,000 USDT paper account
        </div>
        <h1 className="lp-display mt-7 text-[clamp(2rem,8.6vw,6rem)] font-bold leading-[0.98] text-[var(--lp-text)]">
          <span className="block">
            {line1.map((w, i) => (
              <Word key={w} text={w} delay={0.1 + i * 0.08} />
            ))}
          </span>
          <span className="block">
            {line2.map((w, i) => (
              <Word key={w} text={w} delay={0.34 + i * 0.08} className="lp-grad-text" />
            ))}
          </span>
        </h1>
        <p className="lp-fade-up mx-auto mt-7 max-w-[640px] text-[16px] leading-relaxed text-[var(--lp-muted)] sm:text-[18px]" style={cssVars({ "--d": "0.6s" })}>
          A pro-grade terminal, a 100,000 USDT paper account, Pine-style strategy scripts, bar-by-bar backtest replays and an AI analyst that has read the tape. Learn crypto, NSE and forex without risking a rupee.
        </p>
        <div className="lp-fade-up mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row" style={cssVars({ "--d": "0.75s" })}>
          <Link to="/signup" className="lp-btn lp-btn-primary w-full sm:w-auto">
            Start paper trading
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M5 12h14M13 6l6 6-6 6" />
            </svg>
          </Link>
          <a href="#features" className="lp-btn lp-btn-ghost w-full sm:w-auto">
            Explore the platform
          </a>
        </div>
        <div className="lp-fade-up mt-7 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-[13px] text-[var(--lp-muted)]" style={cssVars({ "--d": "0.9s" })}>
          <span>No real money</span>
          <span className="hidden size-1 rounded-full bg-[var(--lp-line-strong)] sm:block" />
          <span>No broker account</span>
          <span className="hidden size-1 rounded-full bg-[var(--lp-line-strong)] sm:block" />
          <span>Crypto · NSE · Forex</span>
        </div>
      </div>

      <div ref={stage} className="lp-stage relative mx-auto mt-16 max-w-[1140px] px-3 sm:mt-20 sm:px-8">
        <div className="lp-coin w-[clamp(84px,13vw,170px)]" style={cssVars({ "--depth": 26, left: "-8%", top: "-17%", "--dur": "7.5s" })}>
          <img src="/landing/hero-btc.png" alt="" width={500} height={500} />
        </div>
        <div className="lp-coin w-[clamp(70px,11vw,140px)]" style={cssVars({ "--depth": -18, right: "-7%", top: "-19%", "--dur": "8.5s", "--d": "-2s" })}>
          <img src="/landing/hero-eth.png" alt="" width={500} height={500} />
        </div>
        <div className="lp-coin hidden w-[clamp(60px,9vw,120px)] sm:block" style={cssVars({ "--depth": 40, left: "-7%", bottom: "-13%", "--dur": "6.5s", "--d": "-4s" })}>
          <img src="/landing/hero-sol.png" alt="" width={500} height={500} />
        </div>
        <div className="lp-mock lp-beam lp-fade-up" style={cssVars({ "--d": "0.45s" })}>
          <TerminalMock />
        </div>
        <div className="lp-mock-glow" />
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- how it works */
const STEPS = [
  ["01", "Create your account", "Email, password and a phone OTP. Under a minute. No card, no broker paperwork, no KYC."],
  ["02", "Receive 100,000 USDT", "A virtual balance in a real, append-only ledger. Every fill and every P&L line is recorded and nothing can be edited after the fact."],
  ["03", "Trade, backtest, review", "Chart live markets, replay history bar by bar, script strategies, and let the AI analyst and your journal show you what actually works."],
] as const;

function Steps() {
  return (
    <section id="how" className="relative scroll-mt-20 px-5 py-24 sm:px-8 sm:py-32">
      <div className="mx-auto max-w-[1200px]">
        <SectionHead eyebrow="How it works" title={<>From sign-up to first trade<br className="hidden sm:block" /> in <span className="lp-grad-text">under two minutes.</span></>} body="No funding step, no approval queue. The only thing standing between you and the terminal is a phone code." />
        <div className="relative mt-16 grid gap-6 md:grid-cols-3">
          <div data-reveal="line" className="absolute left-[16%] right-[16%] top-9 hidden h-px bg-gradient-to-r from-[var(--lp-blue)] via-[var(--lp-cyan)] to-[var(--lp-mint)] md:block" />
          {STEPS.map(([n, t, b], i) => (
            <div key={n} data-reveal className="relative" style={cssVars({ "--d": `${0.15 + i * 0.12}s` })}>
              <div className="relative z-[1] inline-block bg-[var(--lp-bg)] pr-5">
                <span className="lp-display lp-step-num text-[64px] font-bold leading-none">{n}</span>
              </div>
              <h3 className="lp-display mt-4 text-[22px] font-semibold text-[var(--lp-text)]">{t}</h3>
              <p className="mt-2 max-w-[38ch] text-[15px] leading-relaxed text-[var(--lp-muted)]">{b}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- numbers */
function Stat({ value, suffix = "", label, go, digits = 0, prefix = "", warm = false }: { value: number; suffix?: string; label: string; go: boolean; digits?: number; prefix?: string; warm?: boolean }) {
  const v = useCountUp(value, go);
  return (
    <div className="px-6 py-7 text-center sm:py-9">
      <div className={`lp-display lp-mono text-[clamp(1.5rem,6.6vw,3.4rem)] font-bold leading-none sm:text-[clamp(1.6rem,3.6vw,3.4rem)] ${warm ? "lp-grad-text-warm" : "lp-grad-text"}`}>
        {prefix}
        {v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}
        {suffix}
      </div>
      <div className="mt-2.5 text-[13px] text-[var(--lp-muted)]">{label}</div>
    </div>
  );
}

function Stats() {
  const [ref, inView] = useInView<HTMLDivElement>(0.4);
  return (
    <section className="px-5 sm:px-8">
      <div ref={ref} data-reveal="scale" className="mx-auto grid max-w-[1200px] grid-cols-2 divide-[var(--lp-line)] rounded-[26px] bg-[var(--lp-panel)] shadow-[inset_0_0_0_1px_var(--lp-line)] max-sm:[&>*:nth-child(odd)]:border-r max-sm:[&>*:nth-child(n+3)]:border-t sm:grid-cols-4 sm:divide-x">
        <Stat value={100000} label="USDT paper balance, day one" go={inView} />
        <Stat value={29} label="technical indicators" go={inView} />
        <Stat value={70} suffix="+" label="drawing tools" go={inView} />
        <Stat value={0} prefix="₹" label="real money at risk, ever" go={inView} warm />
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- faq */
const FAQ = [
  ["Is this real money?", "No. TradingGurukul is a paper-trading simulator for learning. Your account holds virtual USDT, orders fill against live market prices, and nothing is ever sent to an exchange or a broker."],
  ["Is it free?", "Creating an account and paper trading is free. The AI analyst has a fair-use daily limit so it stays fast for everyone."],
  ["Which markets can I trade?", "Crypto spot pairs with live Binance prices, plus NSE equities and major forex pairs for charting, backtesting and news. Markets are added as data sources come online."],
  ["Do I need a broker or an exchange account?", "No. There is no KYC, no funding step and no API keys to paste. You sign up with an email and verify a phone number."],
  ["Can I use my own strategy?", "Yes. Write it in the Pine-style script language with inputs, plots, signals and strategy calls, run it in the Tester, then trade it bar by bar in a backtest session."],
  ["Is this investment advice?", "No. Everything here, including the AI analyst, is for education. Paper results do not predict live results, and you should never trade real money you cannot afford to lose."],
] as const;

function Faq() {
  const [open, setOpen] = useState(0);
  return (
    <section id="faq" className="relative scroll-mt-20 px-5 py-24 sm:px-8 sm:py-32">
      <div className="mx-auto grid max-w-[1200px] gap-10 lg:grid-cols-[1fr_1.4fr] lg:gap-16">
        <div data-reveal="left">
          <Eyebrow>FAQ</Eyebrow>
          <h2 className="lp-display mt-4 text-[clamp(2rem,4.4vw,3.4rem)] font-bold leading-[1.02] text-[var(--lp-text)]">
            Straight answers,
            <br />
            <span className="lp-grad-text">no fine print.</span>
          </h2>
          <p className="mt-5 max-w-[42ch] text-[16px] leading-relaxed text-[var(--lp-muted)]">If it isn&rsquo;t answered here, the AI analyst inside the app knows the product too.</p>
        </div>
        <div data-reveal="right" className="border-b border-[var(--lp-line)]">
          {FAQ.map(([q, a], i) => {
            const isOpen = open === i;
            return (
              <div key={q} className={`lp-faq ${isOpen ? "is-open" : ""}`}>
                <button type="button" onClick={() => setOpen(isOpen ? -1 : i)} aria-expanded={isOpen} className="flex w-full items-center justify-between gap-6 py-5 text-left">
                  <span className="lp-display text-[18px] font-semibold text-[var(--lp-text)] sm:text-[20px]">{q}</span>
                  <span className="lp-faq-icon flex size-8 shrink-0 items-center justify-center rounded-full text-[var(--lp-muted)] shadow-[inset_0_0_0_1px_var(--lp-line-strong)]">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
                      <path d="M12 5v14M5 12h14" />
                    </svg>
                  </span>
                </button>
                <div className="lp-faq-body">
                  <div>
                    <p className="max-w-[60ch] pb-6 text-[15px] leading-relaxed text-[var(--lp-muted)]">{a}</p>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- cta + footer */
function Cta() {
  return (
    <section className="relative px-5 pb-24 pt-4 sm:px-8 sm:pb-32">
      <div data-reveal="scale" className="lp-beam relative mx-auto max-w-[1040px] overflow-hidden rounded-[30px] bg-[#0a0d14] px-6 py-16 text-center shadow-[inset_0_0_0_1px_var(--lp-line-strong)] sm:px-12 sm:py-24">
        <div className="lp-orb" style={{ width: 520, height: 520, left: "-10%", top: "-40%", background: "radial-gradient(circle, rgba(41,98,255,0.55), transparent 60%)" }} />
        <div className="lp-orb" style={{ width: 460, height: 460, right: "-10%", bottom: "-50%", background: "radial-gradient(circle, rgba(79,208,138,0.4), transparent 60%)", ["--d" as string]: "-9s" }} />
        <div className="lp-grid" />
        <div className="relative">
          <h2 className="lp-display text-[clamp(2.1rem,5.2vw,4rem)] font-bold leading-[1.02] text-[var(--lp-text)]">
            Your first 100,000 USDT
            <br />
            <span className="lp-grad-text">is waiting.</span>
          </h2>
          <p className="mx-auto mt-5 max-w-[46ch] text-[16px] leading-relaxed text-[var(--lp-muted)] sm:text-[17px]">It&rsquo;s virtual. The discipline, the journal and the edge you build with it aren&rsquo;t.</p>
          <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Link to="/signup" className="lp-btn lp-btn-primary w-full sm:w-auto">
              Create your free account
            </Link>
            <Link to="/login" className="lp-btn lp-btn-ghost w-full sm:w-auto">
              I already have one
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

function Footer() {
  const cols = [
    ["Product", [["#features", "Terminal"], ["#backtesting", "Backtesting"], ["#ai", "AI analyst"], ["#features", "Calendar & news"]]],
    ["Account", [["/signup", "Create account"], ["/login", "Log in"]]],
    ["Learn", [["#how", "How it works"], ["#faq", "FAQ"]]],
  ] as const;
  return (
    <footer className="border-t border-[var(--lp-line)] px-5 py-14 sm:px-8">
      <div className="mx-auto grid max-w-[1200px] gap-10 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div>
          <div className="flex items-center gap-2.5 font-semibold text-[var(--lp-text)]">
            <img src="/terminal/img/icon.png" alt="" width={26} height={26} className="rounded-lg" />
            <span className="lp-display text-[16px]">TradingGurukul</span>
          </div>
          <p className="mt-4 max-w-[36ch] text-[13px] leading-relaxed text-[var(--lp-muted)]">A paper-trading terminal, backtesting lab and AI analyst for people who want to learn the markets properly before they risk anything.</p>
        </div>
        {cols.map(([title, links]) => (
          <div key={title}>
            <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--lp-muted)]">{title}</div>
            <ul className="mt-4 space-y-2.5 text-[14px]">
              {links.map(([href, label]) =>
                href.startsWith("#") ? (
                  <li key={label}>
                    <a href={href} className="lp-navlink">
                      {label}
                    </a>
                  </li>
                ) : (
                  <li key={label}>
                    <Link to={href} className="lp-navlink">
                      {label}
                    </Link>
                  </li>
                ),
              )}
            </ul>
          </div>
        ))}
      </div>
      <div className="mx-auto mt-12 flex max-w-[1200px] flex-col gap-3 border-t border-[var(--lp-line)] pt-6 text-[12px] leading-relaxed text-[var(--lp-muted)] md:flex-row md:items-start md:justify-between">
        <p className="max-w-[70ch]">Paper trading only: an educational simulation with virtual funds. Nothing on this site or in the app is investment advice. Market data is provided as-is and may be delayed.</p>
        <p className="shrink-0">© {new Date().getFullYear()} TradingGurukul</p>
      </div>
    </footer>
  );
}
