// The first page after sign-in: a calm, chat-first home over flowing threads. The assistant
// answers from 68 forex books, live prices and the web, and drives the app: ask for a chart with
// indicators or marked levels and it opens the chart and applies them (with undo).
import { useState, useEffect, type CSSProperties, type ReactNode } from "react";
import type { Route } from "./+types/ai-home";
import { useSearchParams } from "react-router";
import { ChatHistory, ChatLog, Composer } from "../components/ai/chat-parts";
import { CustomizeAiDialog, SlidersIcon } from "../components/ai/CustomizeAi";
import { HomeThreads } from "../components/bg/HomeThreads";
import { useStyle } from "../lib/theme";
import { AiAvatar } from "../components/ui/AiAvatar";
import { useAiChat } from "../lib/ai-chat";
import { displayName, useAuth } from "../lib/auth";
import { usePresence } from "../lib/motion";
import { useTradingStore } from "../lib/trading-store";

export function meta({}: Route.MetaArgs) {
  return [{ title: "TradingGurukul AI" }, { name: "description", content: "Your AI trading copilot" }];
}

const animationKey = "ai-home-background-animation";

function greeting(): string {
  const h = new Date().getHours();
  if (h < 5) return "Good night";
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

const glyph = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {d}
  </svg>
);

const SUGGESTIONS: { title: string; prompt: string; icon: ReactNode; tint: string }[] = [
  {
    title: "Chart EUR/USD",
    prompt: "Open EURUSD on the 1h chart, add Bollinger Bands and RSI, and mark support and resistance.",
    icon: glyph(<path d="M4 19h16M7 15l3.5-4 3 2.5L18 8M18 8h-3.5M18 8v3.5" />),
    tint: "text-[#ffc46b] bg-[#ffc46b]/10 light:text-[#b45309] light:bg-[#f59e0b]/12",
  },
  {
    title: "Learn a concept",
    prompt: "Explain how a pip is calculated, citing the forex library.",
    icon: glyph(<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H10a2 2 0 0 1 2 2v13a1.5 1.5 0 0 0-1.5-1.5h-5A1.5 1.5 0 0 1 4 16V5.5ZM20 5.5A1.5 1.5 0 0 0 18.5 4H14a2 2 0 0 0-2 2v13a1.5 1.5 0 0 1 1.5-1.5h5A1.5 1.5 0 0 0 20 16V5.5Z" />),
    tint: "text-[#ff8a3d] bg-[#ff8a3d]/10 light:text-[#c2410c] light:bg-[#f97316]/12",
  },
  {
    title: "Read the trend",
    prompt: "Analyze BTCUSDT on the 4h chart and draw the trendline you see.",
    icon: glyph(<path d="M4 18 20 6M6 9v4M10 7v6M14 11v5M18 13v3" />),
    tint: "text-[#ff7a5c] bg-[#ff5e3a]/10 light:text-[#b91c1c] light:bg-[#ef4444]/12",
  },
  {
    title: "What's moving",
    prompt: "Which markets are moving most today, and why might that be?",
    icon: glyph(<path d="M13 3 5 13.5h6L10 21l9-11h-6l1-7Z" />),
    tint: "text-[#ff6b9a] bg-[#ff3d7f]/10 light:text-[#be123c] light:bg-[#f43f5e]/12",
  },
];

const EXAMPLES = SUGGESTIONS.map((s) => s.prompt);

/** A headline whose words rise into place one after another. */
function RiseWords({ text, className = "", from = 0 }: { text: string; className?: string; from?: number }) {
  return (
    <>
      {text.split(" ").map((word, i) => (
        <span key={i}>
          {(i > 0 || from > 0) && " "}
          <span className="rise-word">
            {/* The class goes on a span of its own, so its animation (e.g. the aurora text) and
                the rise don't overwrite each other. */}
            <span style={{ "--i": from + i } as CSSProperties}>
              <span className={className}>{word}</span>
            </span>
          </span>
        </span>
      ))}
    </>
  );
}

export default function AiHome() {
  const { user } = useAuth();
  const { symbol } = useTradingStore();
  const { messages, loading, send, newChat } = useAiChat();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [animated, setAnimated] = useState(() => {
    try {
      return localStorage.getItem(animationKey) !== "off";
    } catch {
      return true;
    }
  });

  function toggleAnimation() {
    setAnimated(!animated);
    try {
      localStorage.setItem(animationKey, animated ? "off" : "on");
    } catch {
      // Keep the toggle working when browser storage is blocked.
    }
  }

  const history = usePresence(historyOpen, 150);
  const mono = useStyle() === "mono";
  const started = messages.length > 0 || loading;
  const name = user ? displayName(user) : "";

  // Read the ?ask= query param once: pre-fill the composer, then drop the param from the URL.
  const [searchParams, setSearchParams] = useSearchParams();
  const [initialInput] = useState<string | undefined>(() => {
    // Already decoded by URLSearchParams: decoding again would throw on a session named "50% rule".
    return searchParams.get("ask")?.slice(0, 1000) || undefined;
  });
  useEffect(() => {
    if (!searchParams.has("ask")) return;
    setSearchParams((p) => { p.delete("ask"); return p; }, { replace: true });
  }, []);

  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden">
      {animated && <HomeThreads soft={started} />}

      <div className="relative z-10 flex h-12 shrink-0 items-center justify-end gap-1 px-4">
        <button
          type="button"
          onClick={() => setHistoryOpen((o) => !o)}
          aria-expanded={historyOpen}
          className={`press lg lg-hover flex items-center gap-1.5 rounded-full px-3 py-1 text-label hover:text-ex-text ${historyOpen ? "text-ex-text" : "text-ex-text-2"}`}
        >
          <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1M3.5 4.5v4h4M12 8v4.5l3 1.8" />
          </svg>
          History
        </button>
        {/* Mono keeps New chat in the corner at all times: its Customize button is in the message box. */}
        {(started || mono) && (
          <button type="button" onClick={newChat} className="press reveal lg lg-hover flex items-center gap-1.5 rounded-full px-3 py-1 text-label text-ex-text-2 hover:text-ex-text">
            <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
              <path d="M12 5v14M5 12h14" />
            </svg>
            New chat
          </button>
        )}
        {!mono && (
          <button
            type="button"
            onClick={() => setCustomizeOpen(true)}
            aria-haspopup="dialog"
            className="press lg lg-hover flex items-center gap-1.5 rounded-full px-3 py-1 text-label text-ex-text-2 hover:text-ex-text"
          >
            <SlidersIcon className="size-3.5" />
            Customize
          </button>
        )}
        <CustomizeAiDialog open={customizeOpen} onClose={() => setCustomizeOpen(false)} />
      </div>

      {history.mounted && (
        <div
          className={`lg lg--strong lg-blur lg-rim absolute right-4 top-12 z-30 w-72 rounded-2xl p-2 ${history.closing ? "pop-out" : "pop-in"}`}
          style={{ "--origin": "top right" } as CSSProperties}
        >
          <div className="px-2 pb-1 pt-1 text-label font-medium text-ex-muted">Recent chats</div>
          <ChatHistory className="max-h-[60vh]" onPicked={() => setHistoryOpen(false)} />
        </div>
      )}

      {!started && mono ? (
        <div className="mono-ui relative z-10 flex min-h-0 flex-1 flex-col overflow-y-auto px-5 pb-[10vh]">
          <div className="mx-auto my-auto flex w-full max-w-[672px] shrink-0 flex-col items-center gap-9 py-4">
            <div className="flex flex-col items-center gap-3 text-center">
              <div className="relative isolate mb-2 flex">
                {/* A soft meadow-coloured light behind the mark, in its own greens. */}
                <span aria-hidden className="pointer-events-none absolute -inset-10 -z-10 bg-[radial-gradient(closest-side,rgb(143_176_52/0.42),rgb(143_176_52/0.14)_55%,transparent)]" />
                <AiAvatar className="size-11" />
              </div>
              <h1 className="font-['Newsreader_Variable',serif] text-display font-normal leading-[1.2] text-ex-text max-md:text-title">
                {greeting()}
                {name && `, ${name}`}
              </h1>
              <p className="text-label text-ex-muted">Ask about any market. I answer from 68 forex books.</p>
            </div>
            <div className="flex w-full flex-col items-center gap-6">
              <div data-tour="ask" className="w-full">
                <Composer variant="hero" contextLabel={symbol} placeholder="Ask anything, or tell me what to do on the chart…" examples={EXAMPLES} onCustomize={() => setCustomizeOpen(true)} autoFocus initialInput={initialInput} />
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s.title}
                    type="button"
                    title={s.prompt}
                    onClick={() => void send(s.prompt)}
                    className="flex h-[30px] shrink-0 items-center gap-1.5 rounded-md border border-ex-border bg-ex-card pl-2 pr-2.5 text-label text-ex-text-2 shadow-xs hover:bg-ex-panel-2 [&>svg]:size-4 [&>svg]:text-ex-muted"
                  >
                    {s.icon}
                    {s.title}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : !started ? (
        <div className="relative z-10 mx-auto flex w-full max-w-[680px] flex-1 flex-col justify-center px-5 pb-[12vh]">
          <AiAvatar className="mb-4 size-14" />
          <h1 className="font-display text-display font-semibold tracking-[-0.022em] text-ex-text" aria-label={name ? `${greeting()}, ${name}` : greeting()}>
            <span aria-hidden>
              <RiseWords text={name ? `${greeting()},` : greeting()} className="text-shine" />
              {name && <RiseWords text={name} className="text-aurora" from={greeting().split(" ").length} />}
            </span>
          </h1>
          <p className="reveal mt-2 text-control text-ex-text-2" style={{ "--reveal-delay": "260ms" } as CSSProperties}>
            Ask about any market. I can open charts, add indicators and mark levels for you, and I answer from 68 forex books.
          </p>
          <div data-tour="ask" className="reveal mt-8" style={{ "--reveal-delay": "360ms" } as CSSProperties}>
            <Composer variant="hero" contextLabel={symbol} placeholder="Ask anything, or tell me what to do on the chart…" autoFocus initialInput={initialInput} />
          </div>
          <div className="stagger mt-5 grid grid-cols-2 gap-2.5 max-sm:grid-cols-1" style={{ "--reveal-delay": "460ms" } as CSSProperties}>
            {SUGGESTIONS.map((s) => (
              <button
                key={s.title}
                type="button"
                onClick={() => void send(s.prompt)}
                className="lift lg lg--strong spotlight spotlight--aurora group flex items-start gap-3 rounded-2xl px-3.5 py-3 text-left"
              >
                <span className={`icon-pop grid size-8 shrink-0 place-items-center rounded-[10px] ring-1 ring-fg/[0.06] ${s.tint}`}>{s.icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1 text-body font-medium text-ex-text">
                    {s.title}
                    <svg viewBox="0 0 16 16" className="slide-arrow size-3.5 text-ex-muted" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <path d="M3 8h10M9 4l4 4-4 4" />
                    </svg>
                  </span>
                  <span className="mt-0.5 line-clamp-2 block text-label text-ex-muted transition-colors group-hover:text-ex-text-2">{s.prompt}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <>
          <ChatLog className="relative z-10 flex-1 px-5 pb-6 pt-2 [&>div]:mx-auto [&>div]:max-w-[720px]" />
          <div className="reveal relative z-10 mx-auto w-full max-w-[760px] shrink-0 px-5 pb-5">
            <Composer variant="hero" contextLabel={symbol} placeholder="Ask a follow-up…" onCustomize={() => setCustomizeOpen(true)} initialInput={initialInput} />
            <p className="mt-2 px-7 text-center text-micro text-ex-muted">Educational information, not investment advice.</p>
          </div>
        </>
      )}
      <button
        type="button"
        onClick={toggleAnimation}
        aria-label="Background animation"
        aria-pressed={animated}
        title={animated ? "Turn off background animation" : "Turn on background animation"}
        className="press lg lg-hover absolute bottom-2 right-3 z-20 mono:hidden! flex size-8 items-center justify-center rounded-full text-ex-text-2 hover:text-ex-text"
      >
        {glyph(animated ? <path d="M8 5v14M16 5v14" /> : <path d="M7 5v14l11-7Z" />)}
      </button>
    </div>
  );
}
