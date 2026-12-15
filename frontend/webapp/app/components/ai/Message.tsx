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
        <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-ex-accent/14 px-4 py-2.5 text-control text-ex-text shadow-[inset_0_0_0_1px_rgba(41,98,255,0.28)]">{message.content}</div>
      </div>
    );

  const blocks = displayBlocks(message);
  const actions = showActions && !message.streaming ? parseActions([...message.blocks].reverse().find((b) => b.type === "actions")?.items) : [];
  const thinking = !!message.streaming && !message.content.trim() && message.blocks.length === 0 && !message.steps.some((s) => s.status === "running");
  return (
    <div className="flex gap-3">
      <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-ex-accent to-ex-cyan p-px shadow-[0_0_16px_-6px_var(--color-ex-cyan)]">
        <img src="/terminal/img/icon.png" alt="" width={26} height={26} className="size-full rounded-[7px]" />
      </span>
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
                <button key={i} type="button" onClick={() => onAsk(a.prompt)} className="btn-secondary h-8 px-3.5 text-body">
                  {a.label}
                </button>
              ) : a.external ? (
                <a key={i} href={a.href} className="btn-primary h-8 px-3.5 text-body font-medium ">
                  {a.label} ›
                </a>
              ) : (
                <Link key={i} to={a.href} className="btn-primary h-8 px-3.5 text-body font-medium ">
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
