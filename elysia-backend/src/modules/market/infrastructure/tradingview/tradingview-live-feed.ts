// Live data by polling: the gateway's streaming needs short-lived JWTs, so this feed polls the
// batch quote endpoint for tickers and the OHLCV endpoint for the forming candle instead. Quotes
// every few seconds, each candle series on alternate ticks; depth and trades topics are ignored
// (the gateway serves no order book).
import type { FeedEvent, FeedStatus, LiveFeed } from '../../application/ports';
import type { Topic } from '../../domain/types';
import type { TradingViewRestProvider } from './tradingview-rest.provider';

const POLL_MS = 4_000;

export class TradingViewLiveFeed implements LiveFeed {
  private topics: Topic[] = [];
  private eventListeners: ((event: FeedEvent) => void)[] = [];
  private statusListeners: ((status: FeedStatus) => void)[] = [];
  private currentStatus: FeedStatus = 'idle';
  private timer: ReturnType<typeof setInterval> | undefined;
  private tick = 0;
  private polling = false;

  constructor(
    private readonly deps: {
      provider: TradingViewRestProvider;
      exchange: string;
      pollMs?: number;
      log?: (message: string, error?: unknown) => void;
    },
  ) {}

  get exchange(): string {
    return this.deps.exchange;
  }

  get status(): FeedStatus {
    return this.currentStatus;
  }

  setTopics(topics: Topic[]): void {
    this.topics = topics.filter(t => t.exchange === this.deps.exchange && (t.kind === 'ticker' || t.kind === 'candles'));
    if (!this.topics.length) {
      clearInterval(this.timer);
      this.timer = undefined;
      this.setStatus('idle');
      return;
    }
    if (!this.timer) {
      this.setStatus('connecting');
      this.timer = setInterval(() => void this.poll(), this.deps.pollMs ?? POLL_MS);
      void this.poll();
    }
  }

  onEvent(listener: (event: FeedEvent) => void): void {
    this.eventListeners.push(listener);
  }

  onStatus(listener: (status: FeedStatus) => void): void {
    this.statusListeners.push(listener);
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.topics = [];
    this.setStatus('idle');
  }

  private setStatus(status: FeedStatus) {
    if (this.currentStatus === status) return;
    this.currentStatus = status;
    this.statusListeners.forEach(l => l(status));
  }

  private emit(event: FeedEvent) {
    this.eventListeners.forEach(l => l(event));
  }

  private async poll() {
    if (this.polling) return;
    this.polling = true;
    this.tick++;
    try {
      const tickerTopics = this.topics.filter((t): t is Topic & { kind: 'ticker' } => t.kind === 'ticker');
      const candleTopics = this.topics.filter((t): t is Topic & { kind: 'candles' } => t.kind === 'candles');

      // One batch covers every quoted symbol (candle charts also show the ticker).
      const symbols = [...new Set([...tickerTopics, ...candleTopics].map(t => t.symbol))];
      const tickers = await this.deps.provider.fetchTickers(symbols);
      const bydSymbol = new Map(tickers.map(t => [t.symbol, t]));
      for (const topic of tickerTopics) {
        const ticker = bydSymbol.get(topic.symbol);
        if (ticker) this.emit({ type: 'ticker', topic, ticker });
      }

      // Candle series take an extra request each, so they refresh on alternate polls.
      if (this.tick % 2 === 1) {
        for (const topic of candleTopics) {
          try {
            const candles = await this.deps.provider.fetchCandles(topic.symbol, topic.timeframe, { limit: 2 });
            for (const candle of candles) this.emit({ type: 'candle', topic, candle });
          } catch (error) {
            this.deps.log?.(`candle poll failed for ${topic.symbol} ${topic.timeframe}`, error);
          }
        }
      }
      this.setStatus('live');
    } catch (error) {
      this.deps.log?.('quote poll failed', error);
      this.setStatus('reconnecting');
    } finally {
      this.polling = false;
    }
  }
}
