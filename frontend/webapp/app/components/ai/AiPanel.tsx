// The AI assistant docked beside the chart. The Chart page has its own chat and history (state in
// lib/ai-chat); every message tells the assistant exactly what is on the chart (pair, timeframe,
// style, indicators with their periods, drawings), and its chart changes (indicators, levels,
// trendlines) land on the chart next to it.
import { useState } from "react";
import { intervalLabel } from "../chart/ChartToolbar";
import { useAiActions, useAiChat } from "../../lib/ai-chat";
import { useStyle } from "../../lib/theme";
import { useTradingStore } from "../../lib/trading-store";
import { CloseIcon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { AiAvatar } from "../ui/AiAvatar";
import { ChatHistory, ChatLog, Composer } from "./chat-parts";
import { CustomizeAiButton, CustomizeAiDialog } from "./CustomizeAi";

/** Mono header: where this chat is. On its own, so a streaming reply re-renders only this. */
function Crumbs({ context }: { context: string }) {
  const started = useAiChat().messages.length > 0;
  return (
    <p className="flex min-w-0 items-center gap-2 whitespace-nowrap text-label text-ex-muted" title="The assistant sees this chart: its pair, timeframe, indicators and drawings">
      <span>Chart</span>
      <span aria-hidden className="opacity-50">/</span>
      <span className="truncate">{context}</span>
      <span aria-hidden className="opacity-50">/</span>
      <span className="text-ex-text">{started ? "Chat" : "New chat"}</span>
    </p>
  );
}

export function AiPanel({ onClose }: { onClose: () => void }) {
  const { symbol, interval } = useTradingStore();
  const { newChat, send } = useAiActions();
  const [showHistory, setShowHistory] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const mono = useStyle() === "mono";
  const context = `${symbol} · ${intervalLabel(interval)}`;

  const suggestions = [
    `Add RSI and Bollinger Bands to ${symbol} and explain what they show`,
    `Mark support, resistance and the trendline on ${symbol} ${intervalLabel(interval)}`,
    `Analyze ${symbol} on the ${intervalLabel(interval)} chart`,
    "What does the forex library say about trading breakouts?",
  ];

  return (
    <section className="flex h-full min-h-0 flex-col bg-ex-panel" aria-label="TradingGurukul AI">
      <header className="flex h-[44px] shrink-0 items-center gap-2 border-b border-ex-border pl-3 pr-1.5">
        {mono ? (
          <Crumbs context={context} />
        ) : (
          <>
            <AiAvatar className="size-5" />
            <span className="font-semibold text-ex-text">TradingGurukul AI</span>
            <span className="ml-1 truncate rounded-full bg-ex-panel-2 px-2 py-0.5 font-mono text-micro text-ex-muted" title="The assistant sees this chart: its pair, timeframe, indicators and drawings">
              {symbol} · {intervalLabel(interval)}
            </span>
          </>
        )}
        <div className="ml-auto flex items-center">
          {!mono && <CustomizeAiButton />}
          <IconButton label="Chart chat history" active={showHistory} onClick={() => setShowHistory((v) => !v)}>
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
          <IconButton label="Close assistant" shortcut="Shift+A" onClick={onClose}>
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
            mono ? (
              <div className="mono-ui flex h-full flex-col items-center justify-center gap-3 px-4 text-center">
                <AiAvatar className="size-8" />
                <p className="font-['Newsreader_Variable',serif] text-title leading-tight text-ex-text">New chat with TradingGurukul</p>
                <p className="max-w-[280px] text-label text-ex-muted">Ask anything about this chart, its indicators or your drawings.</p>
              </div>
            ) : (
            <div className="flex h-full flex-col justify-end gap-4 pb-1">
              <div>
                <AiAvatar className="mb-3 size-9" />
                <p className="text-control font-semibold text-ex-text">Your chart copilot</p>
                <p className="mt-1 text-ex-muted">
                  A chat just for the chart. TradingGurukul AI sees {symbol} on the {intervalLabel(interval)} chart with its indicators and drawings; ask for indicators, levels or
                  trendlines and they appear on it. Answers cite 68 forex books and live data.
                </p>
              </div>
              <div className="space-y-1.5">
                {suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => void send(s)}
                    className="block w-full rounded-xl border border-ex-border px-3 py-2 text-left text-ex-text hover:border-ex-border-strong hover:bg-ex-panel-2"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
            )
          }
        />
      )}

      <div className={`shrink-0 p-3 ${mono ? "" : "border-t border-ex-border"}`}>
        {mono ? (
          <Composer variant="panel" contextLabel={context} placeholder={`Ask about this ${symbol} chart…`} examples={suggestions} onCustomize={() => setCustomizeOpen(true)} />
        ) : (
          <Composer contextLabel={context} placeholder={`Ask about this ${symbol} chart…`} />
        )}
        <CustomizeAiDialog open={customizeOpen} onClose={() => setCustomizeOpen(false)} />
        <p className="mt-1.5 px-1 text-micro text-ex-muted">Educational information, not investment advice.</p>
      </div>
    </section>
  );
}
