// The floating TradingGurukul AI bubble: an aurora orb that opens the assistant. On the data pages (Market,
// Portfolio, News, Calendar, Community) it sits in the corner of the window and opens a compact
// chat over the page. On the Chart it sits over the chart, next to the tracking button, and opens
// the assistant docked on the right of the chart. Each page has its own chat and history
// (lib/ai-chat), so the assistant here talks about this page. The AI home and the Backtest page
// have their own full chat surfaces instead. The compact chat closes when the user changes page,
// but stays open while a reply is streaming, so the user can watch the AI work.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useLocation } from "react-router";
import { PAGE_LABEL, useAiChat } from "../../lib/ai-chat";
import { usePresence } from "../../lib/motion";
import { onOpenChartChat, setChartChatVisible } from "../../lib/tracking";
import { useTradingStore } from "../../lib/trading-store";
import { focusIdeas, focusLabel, OPEN_AI_EVENT, useCalendarFocus } from "../../lib/calendar/focus";
import { useVoice } from "../../lib/voice";
import { ChatHistory, ChatLog, Composer } from "../ai/chat-parts";
import { CustomizeAiButton } from "../ai/CustomizeAi";
import { AuroraOrb } from "../ui/Aurora";
import { CloseIcon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";

const PAGE_IDEAS: Record<string, string[]> = {
  market: ["Which forex pairs moved most today?", "Open EURUSD on the 1h chart with Bollinger Bands"],
  portfolio: ["Review my paper portfolio and its biggest risks", "Which of my positions is doing worst, and why?"],
  news: ["What is moving the forex market today?", "How could today's headlines affect EURUSD?"],
  calendar: ["Which events this week matter most for EURUSD?", "Explain what a US jobs report does to the dollar"],
};

/** The compact chat that opens from the orb. */
function BubbleChat({
  className,
  closing,
  contextLabel,
  placeholder,
  intro,
  ideas,
  origin = "bottom right",
  onClose,
}: {
  className: string;
  closing: boolean;
  contextLabel: string;
  placeholder?: string;
  intro: string;
  ideas: string[];
  /** The corner the chat grows out of (where its orb is). */
  origin?: "bottom right" | "bottom left";
  onClose: () => void;
}) {
  const { page, newChat, send } = useAiChat();
  const [showHistory, setShowHistory] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setShowHistory(false), [pathname]);

  return (
    <section
      aria-label="TradingGurukul AI"
      style={{ "--origin": origin, "--pop-y": "12px" } as CSSProperties}
      className={`lg lg--strong lg-blur lg-rim flex flex-col overflow-hidden rounded-[24px] ${className} ${closing ? "pop-out" : "pop-in"}`}
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-fg/[0.06] pl-4 pr-1.5">
        <AuroraOrb className="size-4" />
        <span className="font-semibold text-ex-text">TradingGurukul AI</span>
        <span className="truncate rounded-full bg-fg/[0.06] px-2 py-0.5 text-micro text-ex-muted" title={`This chat belongs to the ${PAGE_LABEL[page]} page`}>
          {PAGE_LABEL[page]}
        </span>
        <div className="ml-auto flex items-center">
          <CustomizeAiButton />
          <IconButton label={`${PAGE_LABEL[page]} chat history`} active={showHistory} onClick={() => setShowHistory((v) => !v)}>
            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M3 12a9 9 0 1 0 3-6.7M3 4v4h4M12 7v5l3 2" />
            </svg>
          </IconButton>
          <IconButton
            label="New chat"
            onClick={() => {
              newChat();
              setShowHistory(false);
            }}
          >
            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </IconButton>
          <IconButton label="Close" onClick={onClose}>
            <CloseIcon />
          </IconButton>
        </div>
      </header>
      {showHistory ? (
        <ChatHistory className="flex-1 p-2" onPicked={() => setShowHistory(false)} />
      ) : (
        <ChatLog
          className="flex-1 px-4 py-4"
          empty={
            <div className="stagger flex h-full flex-col justify-end gap-2 pb-1" style={{ "--reveal-delay": "120ms" } as CSSProperties}>
              <p className="text-ex-muted">{intro}</p>
              {ideas.map((s) => (
                <button key={s} type="button" onClick={() => void send(s)} className="lift lg spotlight spotlight--aurora rounded-xl px-3 py-2 text-left text-ex-text">
                  {s}
                </button>
              ))}
            </div>
          }
        />
      )}
      <div className="shrink-0 p-3 pt-0">
        <Composer contextLabel={contextLabel} placeholder={placeholder} />
      </div>
    </section>
  );
}

/** The orb itself. Its halo quickens while the AI answers and it glows while voice chat is on. */
function OrbButton({ open, onClick, className, orb }: { open: boolean; onClick: () => void; className: string; orb: string }) {
  const { busy, messages } = useAiChat();
  const voice = useVoice();
  const live = busy || voice.phase !== "off";
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={open ? "Close TradingGurukul AI" : "Ask TradingGurukul AI"}
      aria-expanded={open}
      title="Ask TradingGurukul AI"
      className={`press group grid place-items-center lg lg--strong lg-hover orb-button rounded-full ${className}`}
    >
      {/* A slow aurora halo; it quickens and a ripple breathes out while the AI is answering. */}
      <span aria-hidden className={`orb-halo ${live ? "!opacity-100 [animation-duration:2s]" : "group-hover:!opacity-90"}`} />
      {live && <span aria-hidden className="orb-breathe absolute inset-0 rounded-full ring-2 ring-[#ff8a3d]/60" />}
      <AuroraOrb
        className={`${orb} transition-transform duration-700 ease-(--ease-spring) ${busy ? "animate-spin [animation-duration:3s]" : "group-hover:rotate-[135deg] group-hover:scale-110"}`}
      />
      {busy && !open && <span className="sr-only">TradingGurukul AI is answering</span>}
      {!open && messages.length > 0 && !busy && <span aria-hidden className="absolute right-1 top-1 size-2.5 rounded-full bg-[#ffc46b] ring-2 ring-ex-bg" />}
    </button>
  );
}

function useEscape(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);
}

/** The corner bubble on the data pages. */
export function AiBubble() {
  const { pathname } = useLocation();
  const { page, busy } = useAiChat();
  const { symbol } = useTradingStore();
  const [open, setOpen] = useState(false);
  // The Calendar's selected event: the chat's context, and the questions it offers.
  const focus = useCalendarFocus();
  const calendarFocus = page === "calendar" ? focus : null;
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_AI_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_AI_EVENT, onOpen);
  }, []);
  const panel = usePresence(open, 160);
  const lastPath = useRef(pathname);

  useEffect(() => {
    if (pathname === lastPath.current) return;
    lastPath.current = pathname;
    if (!busy) setOpen(false);
  }, [pathname, busy]);
  useEscape(open, () => setOpen(false));

  // The AI home is the chat itself; the Chart has its own bubble over the chart, and the Backtest
  // space docks the assistant beside it.
  if (pathname.startsWith("/home") || pathname.startsWith("/chart") || pathname.startsWith("/backtest")) return null;

  const ideas =
    calendarFocus
      ? focusIdeas(calendarFocus)
      : page === "community"
      ? [`What would a solid trade idea on ${symbol} look like?`, "How do I judge a trade idea someone posted?"]
      : (PAGE_IDEAS[page] ?? ["Explain how a pip is calculated", `Show me ${symbol} on the chart`]);

  return (
    <>
      {panel.mounted && (
        <BubbleChat
          className="fixed bottom-24 right-5 z-(--z-drawer) h-[min(600px,calc(100dvh-8rem))] w-[min(400px,calc(100vw-2.5rem))]"
          closing={panel.closing}
          contextLabel={calendarFocus ? focusLabel(calendarFocus) : symbol}
          intro={
            calendarFocus
              ? `A fresh Calendar chat about ${calendarFocus.kind === "economic" ? `${calendarFocus.currency} ${calendarFocus.event}` : `${calendarFocus.symbol}'s earnings`}, the item you selected. Ask anything about it.`
              : `A fresh ${PAGE_LABEL[page]} chat. Ask anything about this page, or tell me what to do on the chart.`
          }
          ideas={ideas}
          onClose={() => setOpen(false)}
        />
      )}
      <OrbButton open={open} onClick={() => setOpen((o) => !o)} className="fixed bottom-5 right-5 z-(--z-drawer) size-14" orb="size-8" />
    </>
  );
}

/**
 * The assistant's button over the chart, with `children` (the tracking button) beside it. Clicking
 * it opens or closes the assistant docked on the right of the Chart page (the same panel as
 * Shift+A and the right rail's AI button), so the chat sits beside the chart instead of over it.
 * The button is in the chart's bottom-left corner: away from the newest candles and the price axis
 * on the right, and clear of the notices that appear bottom-right.
 */
export function ChartAiBubble({ docked, onToggle, children }: { docked: boolean; onToggle: (open: boolean) => void; children?: ReactNode }) {
  const toggle = useRef(onToggle);
  toggle.current = onToggle;
  // The tracking notice's "Open chat".
  useEffect(() => onOpenChartChat(() => toggle.current(true)), []);
  // Tracking shows its replies as a notice only when the chat is not on screen to show them.
  useEffect(() => {
    setChartChatVisible(docked);
    return () => setChartChatVisible(false);
  }, [docked]);

  return (
    <div className="pointer-events-none absolute inset-0 z-(--z-raised)">
      <div className="pointer-events-auto absolute bottom-[4.5rem] left-3 flex items-center gap-2">
        <OrbButton open={docked} onClick={() => onToggle(!docked)} className="relative size-12" orb="size-7" />
        {children}
      </div>
    </div>
  );
}
