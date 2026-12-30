// Builds the module's services from their dependencies (no business logic here).
import type { AppDatabase } from '../../db/types';
import type { Logger } from '../../logger';
import type { StrategySignalEngine } from '../backtesting';
import { BacktestingRepository } from '../backtesting/backtesting.repository';
import type { MarketDataService } from '../market/application/market-data.service';
import type { PostgresJobQueue } from '../system/jobs';
import { AccountRepository } from './accounts/account.repository';
import { ChallengeService } from './accounts/challenge.service';
import { AccountService } from './accounts/account.service';
import { CurrencyConverter } from './accounts/currency';
import { MarginService } from './accounts/margin';
import { OvernightService } from './execution/overnight.service';
import { PaperExecutionEngine } from './execution/paper-execution.engine';
import { QuoteBook } from './execution/quote-book';
import { MarketNews, type MarketNewsPort } from './execution/market-news';
import { InstrumentService } from './instruments/instrument.service';
import { OrderRepository } from './orders/order.repository';
import { OrderService } from './orders/order.service';
import { PaperTradingRepository } from './paper-trading.repository';
import { PortfolioService } from './portfolio/portfolio.service';
import { PositionRepository } from './positions/position.repository';
import { PositionService } from './positions/position.service';
import { SignalProcessor } from './strategies/signal-processor';
import { StrategyEvaluator } from './strategies/strategy-evaluator';
import { StrategyRunnerService } from './strategies/strategy-runner.service';

export function createPaperTradingServices(deps: { db: AppDatabase; market: MarketDataService; events?: MarketNewsPort; signals: StrategySignalEngine; queue: PostgresJobQueue; clock: { now(): Date }; log: Logger }) {
  const { db, clock, log } = deps;
  const repo = new PaperTradingRepository(db);
  const quotes = new QuoteBook(deps.market, () => clock.now().getTime());
  const news = new MarketNews(() => clock.now().getTime(), deps.events);
  const rates = new CurrencyConverter({ repo, prices: quotes });
  const margin = new MarginService({ db, repo, prices: quotes, rates, news, clock });
  const overnight = new OvernightService({ db, market: deps.market, quotes, clock });
  const execution = new PaperExecutionEngine({ db, repo, rates, margin, news, overnight, clock, log });
  const orderRepo = new OrderRepository(db);
  const orders = new OrderService({ db, repo, orders: orderRepo, execution, prices: quotes, rates, margin, news, clock, log });
  const positionRepo = new PositionRepository(db);
  const positions = new PositionService({ db, orderRepo, positions: positionRepo, orders, repo, prices: quotes, rates, news, clock });
  const challenges = new ChallengeService({ db, positions: positionRepo, positionService: positions, orders, clock, log });
  orders.beforeEntry = id => challenges.check(id);
  const accountRepo = new AccountRepository(db);
  const accounts = new AccountService({ db, accounts: accountRepo, clock, log });
  const portfolio = new PortfolioService({ db, clock, orders: orderRepo, accounts: accountRepo, positions: positionRepo, positionService: positions });
  const instruments = new InstrumentService({ accounts: accountRepo, repo, rates, clock });
  const evaluator = new StrategyEvaluator({ engine: deps.signals, candles: new BacktestingRepository(db), market: deps.market, clock, log });
  const signalProcessor = new SignalProcessor({ db, orders, repo, prices: quotes, clock, log });
  const strategies = new StrategyRunnerService({ db, repo, queue: deps.queue, evaluator, signals: signalProcessor, positions, engineIdentity: deps.signals.identity, clock, log });
  return { repo, quotes, news, rates, margin, overnight, instruments, execution, orderRepo, orders, positionRepo, positions, accounts, challenges, portfolio, evaluator, signalProcessor, strategies };
}

export type PaperTradingServices = ReturnType<typeof createPaperTradingServices>;
