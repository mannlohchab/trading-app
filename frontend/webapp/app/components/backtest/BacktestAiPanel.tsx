// TradingGurukul AI docked in the Backtest space. Same conversation as everywhere else; here the assistant
// knows the user is on the Backtest page, so it drafts strategies, runs saved backtests and analyzes
// them with its tools. Its drafts load into the builder and its runs open in the analysis as they
// stream in (lib/backtest-bus).
import { useState } from "react";
import { useAiActions } from "../../lib/ai-chat";
import { ChatHistory, ChatLog, Composer } from "../ai/chat-parts";
import { CustomizeAiButton } from "../ai/CustomizeAi";
import { AuroraOrb } from "../ui/Aurora";
import { CloseIcon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";

export function BacktestAiPanel({
  onClose,
  context,
  replay,
}: {
  onClose: () => void;
  context: string;
  /** Shown in the Replay space: the assistant as a trading coach rather than a strategy builder. */
  replay?: { suggestions: string[] };
}) {
  const { newChat, send } = useAiActions();
  const [showHistory, setShowHistory] = useState(false);

  const suggestions = replay?.suggestions ?? [
    "Create a 4h trend-following strategy for EURUSD with a 1.5% stop, then backtest it and give me the full analysis",
    "Build an RSI mean-reversion strategy for BTCUSDT on 1h, test it on the last 3,000 candles and analyze it",
    `Review the analysis of ${context} and suggest one change to test`,
    "Which of my recent backtests is the most robust, and why?",
  ];

  return (
    <section className="flex h-full min-h-0 flex-col bg-ex-panel" aria-label="TradingGurukul AI">
      <header className="flex h-[48px] shrink-0 items-center gap-2 border-b border-ex-border pl-3 pr-1.5">
        <AuroraOrb className="size-4" />
        <span className="font-semibold text-ex-text">TradingGurukul AI</span>
        <span className="ml-1 truncate rounded-full bg-ex-panel-2 px-2 py-0.5 text-micro text-ex-muted">Backtest</span>
        <div className="ml-auto flex items-center">
          <CustomizeAiButton />
          <IconButton label="Chat history" active={showHistory} onClick={() => setShowHistory((v) => !v)}>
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
          <IconButton label="Close assistant" onClick={onClose}>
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
            <div className="flex h-full flex-col justify-end gap-4 pb-1">
              <div>
                <AuroraOrb className="mb-3 size-9" />
                <p className="text-control font-semibold text-ex-text">{replay ? "Your replay coach" : "Your strategy lab partner"}</p>
                <p className="mt-1 text-ex-muted">
                  {replay
                    ? "Ask about risk, position sizing or how to read a setup, or have TradingGurukul AI review your session's results and tell you what to practise next."
                    : "Describe an idea and TradingGurukul AI builds the rules, runs a real backtest on historical candles and walks you through the full analysis. Its strategy lands in the builder, its run in the analysis."}
                </p>
              </div>
              <div className="space-y-1.5">
                {suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => void send(s)}
                    className="press block w-full rounded-xl border border-ex-border px-3 py-2 text-left text-ex-text hover:border-ex-border-strong hover:bg-ex-panel-2"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          }
        />
      )}

      <div className="shrink-0 border-t border-ex-border p-3">
        <Composer contextLabel="Backtest" placeholder={replay ? "Ask about your trades or the session…" : "Describe a strategy to build and test…"} />
        <p className="mt-1.5 px-1 text-micro text-ex-muted">Past performance doesn't guarantee future results. Not investment advice.</p>
      </div>
    </section>
  );
}
