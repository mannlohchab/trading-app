// Scrolling price tape. Tries Binance's public 24h ticker (CORS-enabled, no key) straight from the browser;
// if that fails (offline, blocked region) it shows clearly labelled sample prices that drift a little.
import { useEffect, useState } from "react";
import { fmtPrice, mulberry32, prefersReducedMotion, signed } from "./hooks";

const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "ADAUSDT", "DOGEUSDT", "AVAXUSDT", "LINKUSDT", "DOTUSDT", "TONUSDT", "NEARUSDT"];

export interface Quote {
  sym: string;
  price: number;
  change: number;
}

const SAMPLE: Quote[] = [
  { sym: "BTCUSDT", price: 97250.5, change: 2.14 },
  { sym: "ETHUSDT", price: 3421.8, change: 1.32 },
  { sym: "SOLUSDT", price: 212.47, change: -0.86 },
  { sym: "BNBUSDT", price: 702.3, change: 0.41 },
  { sym: "XRPUSDT", price: 2.31, change: 3.12 },
  { sym: "ADAUSDT", price: 0.92, change: -1.04 },
  { sym: "DOGEUSDT", price: 0.318, change: 0.77 },
  { sym: "AVAXUSDT", price: 41.2, change: -0.35 },
  { sym: "LINKUSDT", price: 22.84, change: 1.95 },
  { sym: "DOTUSDT", price: 7.12, change: -0.22 },
  { sym: "TONUSDT", price: 5.48, change: 0.63 },
  { sym: "NEARUSDT", price: 5.91, change: -1.4 },
];

/** Binance 24h quotes refreshed every 15 s, or drifting sample prices when the API is unreachable. */
export function useBinanceQuotes(): { quotes: Quote[]; live: boolean } {
  const [quotes, setQuotes] = useState<Quote[]>(SAMPLE);
  const [live, setLive] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const load = async () => {
      try {
        const ctrl = new AbortController();
        const t = window.setTimeout(() => ctrl.abort(), 5000);
        const res = await fetch(`https://api.binance.com/api/v3/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(SYMBOLS))}`, { signal: ctrl.signal });
        window.clearTimeout(t);
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { symbol: string; lastPrice: string; priceChangePercent: string }[];
        if (cancelled) return;
        const bySym = new Map(data.map((d) => [d.symbol, d]));
        const next = SYMBOLS.flatMap((s) => {
          const d = bySym.get(s);
          return d ? [{ sym: s, price: Number(d.lastPrice), change: Number(d.priceChangePercent) }] : [];
        });
        if (next.length >= 6) {
          setQuotes(next);
          setLive(true);
        }
      } catch {
        if (!cancelled) setLive(false);
      }
      if (!cancelled) timer = window.setTimeout(load, 15000);
    };
    void load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  // Sample mode: let the numbers breathe so the tape doesn't look frozen.
  useEffect(() => {
    if (live || prefersReducedMotion()) return;
    const rnd = mulberry32(3);
    const id = window.setInterval(() => {
      setQuotes((q) =>
        q.map((x) => {
          if (rnd() < 0.6) return x;
          const d = (rnd() - 0.5) * 0.002;
          return { ...x, price: x.price * (1 + d), change: x.change + d * 100 };
        }),
      );
    }, 1500);
    return () => window.clearInterval(id);
  }, [live]);

  return { quotes, live };
}

export function Ticker() {
  const { quotes, live } = useBinanceQuotes();

  const list = (key: string) => (
    <ul className="flex shrink-0 items-center gap-10 pr-10" key={key}>
      {quotes.map((q) => (
        <li key={q.sym} className="flex items-center gap-2.5 whitespace-nowrap">
          <span className="font-semibold text-[var(--lp-text)]">{q.sym.replace("USDT", "")}</span>
          <span className="text-[10px] tracking-wider text-[var(--lp-muted)]">USDT</span>
          <span className="lp-mono text-[var(--lp-text)]">{fmtPrice(q.price)}</span>
          <span className={`lp-mono text-[12px] ${q.change >= 0 ? "text-[var(--lp-up)]" : "text-[var(--lp-down)]"}`}>
            {q.change >= 0 ? "▲" : "▼"} {signed(q.change, 2, "%")}
          </span>
        </li>
      ))}
    </ul>
  );

  return (
    <section aria-label="Market prices" className="relative z-[2] border-y border-[var(--lp-line)] bg-[rgba(255,255,255,0.015)] text-[13px]">
      <div className="lp-marquee-mask overflow-hidden py-3.5">
        <div className="lp-marquee" style={{ ["--dur" as string]: "70s" }}>
          {list("a")}
          {list("b")}
        </div>
      </div>
      <span className="absolute right-3 top-1/2 flex -translate-y-1/2 items-center gap-1.5 rounded-full bg-[var(--lp-bg)] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--lp-muted)] shadow-[inset_0_0_0_1px_var(--lp-line)]">
        {live ? (
          <>
            <span className="lp-dot" style={{ width: 6, height: 6 }} /> Live · Binance
          </>
        ) : (
          "Sample prices"
        )}
      </span>
    </section>
  );
}
