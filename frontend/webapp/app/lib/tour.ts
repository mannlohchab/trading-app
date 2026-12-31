// The product tour: what it shows, where its card goes, and whether this user has had it yet
// (saved with their preferences on the server, so it runs once per account, not once per browser).
import { apiFetch } from "./api/client";

export interface TourStep {
  title: string;
  body: string;
  /** The page shown behind the step; absent = stay where the user is. */
  page?: string;
  /** What to light up (every match, as one area); absent, or not on screen = a card in the middle. */
  target?: string;
}

const nav = (path: string) => `nav[aria-label="Main"] a[href="${path}"][title]`;

export const TOUR_STEPS: TourStep[] = [
  {
    title: "Welcome to TradingGurukul",
    body: "Learn the markets, practise with virtual money and get help from an AI as you go. Here is a one-minute look around.",
    page: "/home",
  },
  {
    title: "Ask the AI anything",
    body: "Ask about a market or a concept, or tell it what to do: “Open EURUSD on the 1h chart and mark support”. It opens the chart and draws it for you.",
    page: "/home",
    target: '[data-tour="ask"]',
  },
  {
    title: "Market",
    body: "Live forex and crypto prices. Search for a pair, pin the ones you follow, and open any of them on the chart.",
    page: "/market",
    target: nav("/market"),
  },
  {
    title: "Chart",
    body: "Your trading terminal, with timeframes, indicators and drawing tools.",
    page: "/chart",
    target: nav("/chart"),
  },
  {
    title: "Trade and chart tools",
    body: "Trade opens the order panel, where you place paper trades. Below it are the AI assistant, your watchlist, price alerts and more.",
    page: "/chart",
    target: '[data-tour="chart-tools"]',
  },
  {
    title: "Backtest",
    body: "Replay past markets candle by candle and trade them as if they were live, or test a strategy's rules on history.",
    page: "/backtests",
    target: nav("/backtests"),
  },
  {
    title: "Portfolio",
    body: "Your paper accounts: balance, open positions, orders and past trades. Analytics shows what is working and what is not.",
    page: "/portfolio",
    target: nav("/portfolio"),
  },
  {
    title: "Journal",
    body: "Write down your trades with screenshots and lessons, so you can learn from each one. The camera button on the chart saves screenshots here.",
    page: "/journals",
    target: nav("/journals"),
  },
  {
    title: "News and Calendar",
    body: "Market headlines, and the economic events that can move prices. Check them before you trade.",
    page: "/calendar",
    target: `${nav("/news")}, ${nav("/calendar")}`,
  },
  {
    title: "The AI comes with you",
    body: "On most pages this button opens a chat about what you are looking at.",
    page: "/calendar",
    target: '[data-tour="ai"]',
  },
  {
    title: "You're all set",
    body: "Your account menu is here. Choose Product tour in it whenever you want to see this again.",
    page: "/home",
    target: '[data-tour="account"]',
  },
];

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const GAP = 14;
const MARGIN = 12;

const clamp = (n: number, max: number) => Math.max(MARGIN, Math.min(n, max));

/** Where a card of this size goes: beside the lit area where it fits (right, below, above, left), else in the middle. */
export function placeCard(target: Box | null, card: { width: number; height: number }, view: { width: number; height: number }): { left: number; top: number } {
  const maxLeft = view.width - card.width - MARGIN;
  const maxTop = view.height - card.height - MARGIN;
  if (target) {
    const right = target.left + target.width + GAP;
    const below = target.top + target.height + GAP;
    const above = target.top - card.height - GAP;
    const left = target.left - card.width - GAP;
    if (right <= maxLeft) return { left: right, top: clamp(target.top, maxTop) };
    if (below <= maxTop) return { left: clamp(target.left, maxLeft), top: below };
    if (above >= MARGIN) return { left: clamp(target.left, maxLeft), top: above };
    if (left >= MARGIN) return { left, top: clamp(target.top, maxTop) };
  }
  return { left: clamp((view.width - card.width) / 2, maxLeft), top: clamp((view.height - card.height) / 2, maxTop) };
}

const START_EVENT = "app:start-tour";

/** Starts the tour from anywhere in the app (the account menu). */
export function startTour() {
  window.dispatchEvent(new Event(START_EVENT));
}

export function onStartTour(fn: () => void): () => void {
  window.addEventListener(START_EVENT, fn);
  return () => window.removeEventListener(START_EVENT, fn);
}

/** True only when the server says this user has not had the tour. */
export async function isTourDue(): Promise<boolean> {
  const { general } = await apiFetch<{ general: { productTourSeen?: boolean } }>("/api/v1/me/preferences");
  return general.productTourSeen === false;
}

export async function saveTourSeen(): Promise<void> {
  await apiFetch("/api/v1/me/preferences", { method: "PATCH", body: { general: { productTourSeen: true } } });
}
