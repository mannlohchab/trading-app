// The user's closed replay trades as the assistant's pattern maths reads them. The replay module
// keeps its own row shape; this is the only place that knows both.
import type { TradeHistorySource } from '../application/memory-ports';

type ReplayTrade = {
  id: string; session_id: string; symbol_key: string; side: 'LONG' | 'SHORT'; entry_type: string | null;
  entry_time: number; exit_time: number; net: number; r_multiple: number | null; tags: string[]; taken_at: number;
  session_name?: string | null;
};

export function replayTradeHistory(replay: { closedTrades(userId: string): Promise<ReplayTrade[]> }): TradeHistorySource {
  return {
    trades: async userId => (await replay.closedTrades(userId)).map(t => ({
      id: t.id, sessionId: t.session_id, symbol: t.symbol_key, side: t.side, entryTime: t.entry_time, exitTime: t.exit_time,
      net: t.net, rMultiple: t.r_multiple, tags: t.tags, entryType: t.entry_type, takenAt: t.taken_at,
      ...(t.session_name && { sessionName: t.session_name }),
    })),
  };
}
