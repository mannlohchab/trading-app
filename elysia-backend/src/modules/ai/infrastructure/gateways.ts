// Adapters from the AI module's gateways to other modules' public services.
import type { BacktestingService } from '../../backtesting/backtesting.service';
import { previewBacktestSchema } from '../../backtesting/backtesting.schemas';
import type { MarketDataService } from '../../market/application/market-data.service';
import { summarizeMarket } from '../../market/domain/analysis';
import type { Ticker } from '../../market/domain/types';
import type { ProfileService } from '../../profiles/application/profile.service';
import { describeCondition, type StrategyService } from '../../strategies';
import type { StrategySaver } from '../application/conversation.service';
import type { JournalService } from '../../journal';
import type { JournalGateway, PersonaSource } from '../application/ports';
import type { BacktestGateway, MarketGateway, StrategyDraftChecker, TickerView } from '../application/tools';

const view = (t: Ticker): TickerView => ({
  symbol: t.symbol, lastPrice: t.lastPrice, priceChangePercent: t.priceChangePercent,
  highPrice: t.highPrice, lowPrice: t.lowPrice, quoteVolume: t.quoteVolume, time: t.time,
});

/** Market data for the assistant; each call may name another exchange (FOREX for spot forex). */
export function marketGateway(market: MarketDataService, exchange = 'BINANCE'): MarketGateway {
  return {
    exchange,
    async searchSymbols(query, quoteAsset, ex = exchange) {
      const { items } = await market.searchSymbols({ exchange: ex, query, quoteAsset, limit: 10 });
      return items.map(i => ({ symbol: i.symbol, baseAsset: i.baseAsset, quoteAsset: i.quoteAsset }));
    },
    async tickers(symbols, ex = exchange) {
      return (await market.tickersFor(ex, symbols)).map(view);
    },
    async topMovers(quoteAsset, sort, limit, ex = exchange) {
      return (await market.tickerList({ exchange: ex, quoteAsset, sort, limit })).map(view);
    },
    async analyze(symbol, timeframe, candles, ex = exchange) {
      const result = await market.candles({ exchange: ex, symbol, timeframe, limit: candles });
      return { summary: summarizeMarket(result.candles), source: result.source };
    },
    async candles(symbol, timeframe, limit, ex = exchange) {
      const result = await market.candles({ exchange: ex, symbol, timeframe, limit });
      return { candles: result.candles, source: result.source };
    },
  };
}

export function strategyGateway(strategies: StrategyService): StrategyDraftChecker & StrategySaver {
  return {
    async validate(draft) {
      const result = await strategies.validate(draft);
      if (!result.ok) return result;
      const d = result.draft.definition;
      const summary = [
        `Market: ${d.market.symbol} on ${d.market.exchange}, ${d.market.timeframe} candles, ${d.direction.toLowerCase()} only`,
        `Enter when: ${d.entry.conditions.map(describeCondition).join(' AND ')}`,
        d.exit.conditions.length ? `Exit when: ${d.exit.conditions.map(describeCondition).join(' OR ')}` : null,
        d.exit.stopLossPercent !== undefined ? `Stop loss: ${d.exit.stopLossPercent}%` : null,
        d.exit.takeProfitPercent !== undefined ? `Take profit: ${d.exit.takeProfitPercent}%` : null,
        (d.entry.pyramiding ?? 1) > 1 ? `Maximum simultaneous entries: ${d.entry.pyramiding}` : null,
        d.exit.trailingStop ? `Trailing stop: activates after ${d.exit.trailingStop.activationPercent}% favorable move; distance ${d.exit.trailingStop.offsetPercent}% of entry price` : null,
        ...(d.exit.partialTakeProfits?.map(p => `Partial exit: ${p.quantityPercent}% of the position at ${p.profitPercent}% profit`) ?? []),
        `Position size: ${d.risk.positionSizePercent}% of balance`,
      ].filter((x): x is string => !!x);
      return { ok: true, draft: result.draft, summary };
    },
    async save(userId, draft, origin) {
      const result = await strategies.create(userId, draft, 'AI_GENERATED', { origin });
      return result.ok ? { ok: true, strategyId: result.strategy.id } : result;
    },
  };
}

export function personaSource(profiles: ProfileService): PersonaSource {
  return {
    async forUser(userId) {
      const p = await profiles.getPreferences(userId);
      return { responseStyle: p.ai.responseStyle, explanationLevel: p.ai.explanationLevel, language: p.ai.language ?? p.general.language, timezone: p.general.timezone, customInstructions: p.ai.customInstructions, studentMode: p.ai.studentMode };
    },
  };
}

/** Preview path into the real sandboxed engine (nothing stored). */
export function backtestGateway(service: BacktestingService): BacktestGateway {
  return {
    async preview(userId, request) {
      const result = await service.preview(userId, previewBacktestSchema.parse({
        name: request.name,
        definition: request.definition,
        candles: request.candles,
        range: request.range,
        market: request.market,
        settings: request.settings,
        riskStatistics: request.riskStatistics,
      }));
      return {
        market: result.market,
        range: result.range,
        metrics: result.metrics as unknown as Record<string, unknown>,
        warnings: result.warnings,
        trades: result.trades as unknown as Record<string, unknown>[],
        equityCurve: result.equityCurve,
        engine: result.engine,
        dataset: { candles: result.dataset.candles },
        settings: result.settings,
        executionAssumptions: result.executionAssumptions,
      };
    },
  };
}

/** The user's trading journals, read-only, for the assistant's files tools. */
export function journalGateway(journal: JournalService): JournalGateway {
  return {
    searchRows: (userId, options) => journal.searchRows(userId, options),
    picture: (userId, imageId) => journal.image(userId, imageId),
  };
}
