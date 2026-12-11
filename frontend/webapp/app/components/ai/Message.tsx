import { memo } from "react";
import { Link } from "react-router";
import { parseActions } from "../../lib/ai/actions";
import { displayBlocks, type Block, type ChatMessage } from "../../lib/ai/turn";
import { AnalysisCard, BacktestCard, ChartCard, MarketListCard, ResearchRunCard, StrategyDraftCard, TickerCard } from "./Cards";
import { Markdown } from "./Markdown";
import { Trace } from "./Trace";

function BlockView({ block, conversationId, messageId }: { block: Block; conversationId: string; messageId: string }) {
  switch (block.type) {
    case "markdown":
      return typeof block.text === "string" && block.text.trim() ? <Markdown text={block.text} /> : null;
    case "ticker":
      return <TickerCard data={block.data} />;
    case "market_list":
      return <MarketListCard title={String(block.title ?? "Markets")} data={block.data} />;
    case "market_analysis":
      return <AnalysisCard data={block.data} />;
    case "chart":
      return <ChartCard data={block.data} />;
    case "strategy_draft":
      return <StrategyDraftCard block={block} conversationId={conversationId} messageId={messageId} />;
    case "backtest_result":
      return <BacktestCard data={block.data} />;
    case "research_run":
      return <ResearchRunCard data={block.data} />;
    default:
      return null; // `actions` render under the answer; unknown blocks from a newer server are skipped
  }
}

export const Message = memo(function Message({
  message,
  conversationId,
  showActions,
  onAsk,
}: {
  message: ChatMessage;
  conversationId: string;
  /** Next-step buttons only on the latest reply. */
  showActions: boolean;
  onAsk: (prompt: string) => void;
}) {
  if (message.role === "user")
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-ex-panel-2 px-4 py-2.5 text-control text-ex-text">{message.content}</div>
      </div>
    );

  const blocks = displayBlocks(message);
  const actions = showActions && !message.streaming ? parseActions([...message.blocks].reverse().find((b) => b.type === "actions")?.items) : [];
  const thinking = !!message.streaming && !message.content.trim() && message.blocks.length === 0 && !message.steps.some((s) => s.status === "running");
  return (
    <div className="flex gap-3">
      <img src="/terminal/img/icon.png" alt="" width={24} height={24} className="mt-0.5 size-6 shrink-0 rounded-md" />
      <div className="min-w-0 flex-1 space-y-3">
        <Trace steps={message.steps} thinking={thinking} />
        {blocks.map((b, i) => (
          <BlockView key={i} block={b} conversationId={conversationId} messageId={message.id} />
        ))}
        {message.interrupted && <p className="text-label text-ex-muted">This answer was interrupted.</p>}
        {message.error && (
          <p role="alert" className="rounded-lg border border-ex-down/40 bg-ex-down-dim px-3 py-2 text-body text-ex-down">
            {message.error}
          </p>
        )}
        {actions.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1" aria-label="Suggested next steps">
            {actions.map((a, i) =>
              a.kind === "ask" ? (
                <button key={i} type="button" onClick={() => onAsk(a.prompt)} className="h-8 rounded-full border border-ex-border-strong px-3.5 text-body text-ex-text hover:bg-ex-panel-2">
                  {a.label}
                </button>
              ) : a.external ? (
                <a key={i} href={a.href} className="flex h-8 items-center rounded-full bg-ex-accent px-3.5 text-body font-medium text-white hover:bg-ex-accent-hover">
                  {a.label} ›
                </a>
              ) : (
                <Link key={i} to={a.href} className="flex h-8 items-center rounded-full bg-ex-accent px-3.5 text-body font-medium text-white hover:bg-ex-accent-hover">
                  {a.label} ›
                </Link>
              ),
            )}
          </div>
        )}
      </div>
    </div>
  );
});
