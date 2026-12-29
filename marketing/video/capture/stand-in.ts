// A stand-in chat model for filming when no real model is available. It drives the
// app's own tools (draft_strategy, then run_backtest on real candles), so every
// card and number on screen comes from the real engine. Only the prose is scripted,
// and it is filled in from the engine's metrics, losses included.
import type { ChatModelProvider, ChatRequest, ChatStreamEvent, ModelProfile } from '../../../elysia-backend/src/modules/ai';

export const STAND_IN_MODEL: ModelProfile = {
  id: 'stand-in', provider: 'stand-in', providerModel: 'stand-in', label: 'Demo agent',
  supportsTools: true, contextWindow: 128_000, maxOutputTokens: 2048,
};

const STRATEGY = {
  name: 'EMA 9/21 cross',
  description: 'Buy when the fast average crosses above the slow one; leave when it crosses back.',
  definition: {
    market: { exchange: 'BINANCE', symbol: 'BTCUSDT', timeframe: '1h' },
    direction: 'LONG',
    entry: { conditions: [{ left: { type: 'EMA', period: 9 }, operator: 'CROSSES_ABOVE', right: { type: 'EMA', period: 21 } }] },
    exit: { conditions: [{ left: { type: 'EMA', period: 9 }, operator: 'CROSSES_BELOW', right: { type: 'EMA', period: 21 } }], stopLossPercent: 3 },
    risk: { positionSizePercent: 25 },
  },
};

const call = (name: string, args: unknown): ChatStreamEvent => ({ type: 'tool_call', call: { id: `call_${name}_${Date.now()}`, name, arguments: JSON.stringify(args) } });
const done = (finishReason: 'stop' | 'tool_calls'): ChatStreamEvent => ({ type: 'done', finishReason, usage: { inputTokens: 1, outputTokens: 1, costUnits: 0, costUnit: 'neurons' } });

export class StandInModel implements ChatModelProvider {
  readonly name = 'stand-in';

  async *stream(request: ChatRequest): AsyncIterable<ChatStreamEvent> {
    const messages = request.messages as { role: string; content?: string }[];
    const lastUser = messages.map(m => m.role).lastIndexOf('user');
    const results = messages.slice(lastUser + 1).filter(m => m.role === 'tool').map(m => JSON.parse(m.content ?? '{}'));
    await Bun.sleep(1400);

    if (results.length === 0) {
      yield call('draft_strategy', STRATEGY);
      yield done('tool_calls');
      return;
    }
    if (results.length === 1) {
      yield call('run_backtest', { mode: 'preview', draftId: results[0].draftId, candles: 2160 });
      yield done('tool_calls');
      return;
    }

    const run = results[1];
    console.log('[stand-in] backtest result', JSON.stringify(run).slice(0, 900));
    const m = run.metrics ?? run.result?.metrics;
    if (!m) throw new Error('no metrics in backtest result');
    const pct = (v: unknown) => `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(2)}%`;
    const ret = m.totalReturnPercent ?? m.returnPercent ?? m.netProfitPercent;
    const reply = [
      `I backtested it on 90 days of real BTCUSDT 1h candles.\n\n`,
      `**Return ${pct(ret)}** over ${m.totalTrades} trades, `,
      `with a ${Number(m.winRatePercent).toFixed(0)}% win rate and ${Math.abs(Number(m.maxDrawdownPercent)).toFixed(2)}% maximum drawdown.\n\n`,
      Number(ret) < 0
        ? `It lost money over this window. Crossovers often get whipsawed when price moves sideways, so test a trend filter before trusting it.`
        : `A past result is not a forecast. Check other periods and costs before trusting it.`,
    ].join('');
    for (const word of reply.split(/(?<= )/)) {
      yield { type: 'text', delta: word };
      await Bun.sleep(70);
    }
    yield done('stop');
  }
}
