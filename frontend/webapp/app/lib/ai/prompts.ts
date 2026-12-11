// Content of the home page's prompt guide and suggested prompts.
export interface GuideStep {
  key: "market" | "setup" | "timeframe" | "output";
  title: string;
  examples: string[];
}

export const GUIDE: GuideStep[] = [
  { key: "market", title: "Market", examples: ["EURUSD", "Bitcoin", "NIFTY 50", "the top crypto gainers"] },
  { key: "setup", title: "Setup", examples: ["when RSI drops below 30", "when price closes above the 50-period SMA", "after a bullish engulfing candle"] },
  { key: "timeframe", title: "Timeframe", examples: ["on the 1-hour chart", "on daily candles", "over the last 90 days"] },
  { key: "output", title: "Output", examples: ["backtest it and show the win rate", "draw a chart with support and resistance", "give me a trade plan"] },
];

export type GuideChoice = Partial<Record<GuideStep["key"], string>>;

/** The sentence built from the chosen parts, or "" when nothing is chosen. */
export function buildPrompt(choice: GuideChoice): string {
  const head = [choice.market, choice.setup, choice.timeframe].filter(Boolean).join(" ");
  if (!head && !choice.output) return "";
  const text = choice.output ? (head ? `${head}, ${choice.output}` : choice.output) : head;
  return text.charAt(0).toUpperCase() + text.slice(1) + ".";
}

export const SUGGESTED = [
  "What is moving in crypto right now?",
  "Analyse EURUSD on the 4-hour chart and show support and resistance.",
  "Build a strategy that buys when RSI drops below 30 and sells above 70, and backtest it on BTCUSDT.",
  "Compare Bitcoin and Ethereum over the last 30 days.",
  "How does stop loss sizing by risk percentage work?",
  "Review my portfolio holdings and point out concentration risk.",
];
