// Full testing analysis of a finished backtest: performance, risk, trade statistics, calendar
// returns, drawdown episodes, a Monte Carlo resampling of the trade sequence and robustness checks
// that add up to a 0-100 score and a verdict.
//
// Pure and deterministic (the resampling is seeded), so the same stored run always gets the same
// report. Statistics use float64; the money figures it starts from are the engine's exact-decimal
// results (trades, equity curve), so nothing here changes a reported profit.

export type AnalysisTrade = {
  side: string;
  entryTime: number;
  exitTime: number;
  entryPrice: string | number;
  exitPrice: string | number | null;
  quantity: string | number;
  /** Net of this trade's commission. */
  profit: string | number | null;
  fees?: string | number | null;
  exitReason?: string | null;
  profitPercent?: string | number | null;
};

export type AnalysisCandle = { openTime: number; open: string | number; high: string | number; low: string | number; close: string | number };

export type AnalysisInput = {
  initialCapital: string | number;
  /** Scored range [start, end) in Unix ms. */
  range: { start: number; end: number };
  /** Equity at candle closes, oldest first (the stored, possibly downsampled, curve). */
  equityCurve: { time: number; equity: string | number }[];
  trades: AnalysisTrade[];
  /** The engine's own summary; buy-and-hold and exposure come from here. */
  metrics?: Record<string, unknown>;
  /** Scored candles, for the price chart with trade markers. */
  candles?: AnalysisCandle[];
  monteCarlo?: { runs?: number; seed?: number };
};

export type CheckStatus = 'pass' | 'warn' | 'fail';
export type AnalysisCheck = { id: string; label: string; status: CheckStatus; detail: string; weight: number };
export type Verdict = 'robust' | 'promising' | 'fragile' | 'unprofitable' | 'insufficient_data';
type Spread = { p5: number; p25: number; p50: number; p75: number; p95: number };

export type BacktestAnalysis = {
  version: 1;
  score: number;
  verdict: Verdict;
  headline: string;
  checks: AnalysisCheck[];
  performance: {
    initialCapital: number; finalEquity: number; netProfit: number; totalReturnPercent: number;
    cagrPercent: number | null; buyAndHoldReturnPercent: number | null; excessReturnPercent: number | null;
    exposurePercent: number | null; years: number;
    bestMonthPercent: number | null; worstMonthPercent: number | null; positiveMonthsPercent: number | null;
  };
  risk: {
    maxDrawdownPercent: number; maxDrawdown: number;
    maxDrawdownStart: number | null; maxDrawdownTrough: number | null; maxDrawdownRecovery: number | null;
    longestDrawdownMs: number; drawdownEpisodes: number; averageDrawdownPercent: number | null; ulcerIndex: number;
    volatilityAnnualPercent: number | null; sharpe: number | null; sortino: number | null; calmar: number | null;
    recoveryFactor: number | null; valueAtRisk95Percent: number | null;
    sampling: { period: 'day' | 'bucket'; periodMs: number; periodsPerYear: number; observations: number };
  };
  trades: {
    total: number; wins: number; losses: number; breakEven: number; winRatePercent: number | null;
    grossProfit: number; grossLoss: number; profitFactor: number | null; expectancy: number | null; expectancyPercent: number | null;
    payoffRatio: number | null; averageWin: number | null; averageLoss: number | null; largestWin: number | null; largestLoss: number | null;
    maxConsecutiveWins: number; maxConsecutiveLosses: number;
    averageDurationMs: number | null; averageWinDurationMs: number | null; averageLossDurationMs: number | null;
    totalFees: number; costDragPercent: number | null; kellyPercent: number | null; sqn: number | null; tStatistic: number | null;
    bestTradeShareOfProfitPercent: number | null; netProfitWithoutBestTrade: number | null;
  };
  bySide: { side: string; trades: number; winRatePercent: number | null; netProfit: number; profitFactor: number | null }[];
  byExitReason: { reason: string; trades: number; winRatePercent: number | null; netProfit: number }[];
  distribution: { binWidthPercent: number; bins: { from: number; to: number; count: number }[] };
  monthly: { year: number; month: number; returnPercent: number }[];
  yearly: { year: number; returnPercent: number }[];
  equity: { time: number; equity: number; drawdownPercent: number }[];
  price: { candles: [number, number, number, number, number][]; markers: { time: number; price: number; kind: 'entry' | 'exit'; side: string; profit?: number }[] } | null;
  monteCarlo: {
    runs: number; seed: number; tradesPerRun: number; method: 'bootstrap';
    finalReturnPercent: Spread; maxDrawdownPercent: Spread;
    probabilityOfLossPercent: number; probabilityOfRuinPercent: number;
  } | null;
  notes: string[];
};

const DAY = 86_400_000;
const YEAR = 365.2425 * DAY;
const MAX_EQUITY_POINTS = 1000;
const MAX_PRICE_CANDLES = 900;
const MAX_MARKED_TRADES = 300;
/** Resampled trades per report: runs × trades stays bounded for very active strategies. */
const MONTE_CARLO_BUDGET = 2_000_000;
/** A drawdown this deep counts as ruin in the resampling. */
const RUIN_DRAWDOWN = 0.5;

const toNum = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
const r2 = (v: number) => Math.round(v * 100) / 100;
const r4 = (v: number) => Math.round(v * 10_000) / 10_000;
const opt = (v: number | null, round = r2) => (v === null || !Number.isFinite(v) ? null : round(v));
/** Min/max without spreading: trade lists can be longer than the engine's argument limit. */
const extent = (xs: number[]) => xs.reduce<[number, number]>(([lo, hi], x) => [Math.min(lo, x), Math.max(hi, x)], [Infinity, -Infinity]);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const stdev = (xs: number[]) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
};

/** Linear-interpolated percentile of an ascending array, p in [0, 100]. */
export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const at = ((sorted.length - 1) * p) / 100;
  const lo = Math.floor(at), hi = Math.ceil(at);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
}

/** Small, fast, seedable PRNG (mulberry32): reports are reproducible. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A round bin width (1, 2 or 5 × 10^k) near `raw`. */
function niceStep(raw: number): number {
  if (!(raw > 0)) return 1;
  const exp = Math.floor(Math.log10(raw));
  const base = raw / 10 ** exp;
  return (base <= 1 ? 1 : base <= 2 ? 2 : base <= 5 ? 5 : 10) * 10 ** exp;
}

const monthStart = (year: number, month0: number) => Date.UTC(year, month0, 1);

export function analyzeBacktest(input: AnalysisInput): BacktestAnalysis {
  const capital = toNum(input.initialCapital) ?? 0;
  const notes: string[] = [];

  // ---- Equity curve and drawdowns -----------------------------------------------------------
  const curve = input.equityCurve
    .map(p => ({ time: p.time, equity: toNum(p.equity) }))
    .filter((p): p is { time: number; equity: number } => p.equity !== null && Number.isFinite(p.time))
    .sort((a, b) => a.time - b.time);
  const finalEquity = toNum(input.metrics?.finalEquity) ?? curve.at(-1)?.equity ?? capital;
  const netProfit = finalEquity - capital;
  const totalReturnPercent = capital > 0 ? (netProfit / capital) * 100 : 0;
  const startTime = Math.min(input.range.start, curve[0]?.time ?? input.range.start);
  const endTime = Math.max(input.range.end, (curve.at(-1)?.time ?? input.range.end) + 1);
  const years = Math.max(0, (endTime - startTime) / YEAR);

  let peak = capital, peakTime = startTime;
  let maxDd = 0, maxDdPct = 0, maxDdStart: number | null = null, maxDdTrough: number | null = null, maxDdPeak = capital;
  let longestDd = 0, episodeDepth = 0;
  const episodeDepths: number[] = [];
  const ddSeries: number[] = [];
  let troughIndex = -1;
  curve.forEach((p, i) => {
    if (p.equity >= peak) {
      if (episodeDepth > 0) {
        episodeDepths.push(episodeDepth);
        longestDd = Math.max(longestDd, p.time - peakTime);
      }
      episodeDepth = 0;
      peak = p.equity;
      peakTime = p.time;
      ddSeries.push(0);
      return;
    }
    const dd = peak - p.equity;
    const ddPct = peak > 0 ? (dd / peak) * 100 : 0;
    ddSeries.push(ddPct);
    episodeDepth = Math.max(episodeDepth, ddPct);
    if (ddPct > maxDdPct) {
      maxDdPct = ddPct;
      maxDd = dd;
      maxDdStart = peakTime;
      maxDdTrough = p.time;
      maxDdPeak = peak;
      troughIndex = i;
    }
  });
  if (episodeDepth > 0) {
    episodeDepths.push(episodeDepth);
    longestDd = Math.max(longestDd, (curve.at(-1)?.time ?? peakTime) - peakTime);
  }
  let maxDdRecovery: number | null = null;
  if (troughIndex >= 0) {
    const back = curve.slice(troughIndex + 1).find(p => p.equity >= maxDdPeak);
    maxDdRecovery = back?.time ?? null;
  }
  const ulcerIndex = Math.sqrt(mean(ddSeries.map(d => d * d)));

  // ---- Periodic returns (daily when the run spans enough days) -------------------------------
  const span = endTime - startTime;
  const useDays = span >= 20 * DAY;
  const periodMs = useDays ? DAY : Math.max(60_000, Math.floor(span / 100));
  const periodsPerYear = YEAR / periodMs;
  const periodic: number[] = [];
  if (curve.length >= 2) {
    const first = Math.floor(startTime / periodMs);
    const last = Math.floor((curve.at(-1)!.time) / periodMs);
    let j = 0, carried = capital, previous = capital;
    // Forward-fill each period's last equity; a period with no point keeps the previous value.
    for (let k = first; k <= last && k - first < 200_000; k++) {
      const boundary = (k + 1) * periodMs;
      while (j < curve.length && curve[j]!.time < boundary) carried = curve[j++]!.equity;
      if (previous > 0) periodic.push(carried / previous - 1);
      previous = carried;
    }
  }
  const periodicStd = stdev(periodic);
  const periodicMean = mean(periodic);
  const downside = Math.sqrt(mean(periodic.map(r => Math.min(r, 0) ** 2)));
  const enough = periodic.length >= 10;
  const sharpe = enough && periodicStd > 0 ? (periodicMean / periodicStd) * Math.sqrt(periodsPerYear) : null;
  const sortino = enough && downside > 0 ? (periodicMean / downside) * Math.sqrt(periodsPerYear) : null;
  const volatility = enough ? periodicStd * Math.sqrt(periodsPerYear) * 100 : null;
  const var95 = enough ? -percentile([...periodic].sort((a, b) => a - b), 5) * 100 : null;
  if (!useDays) notes.push(`The run spans under 20 days, so risk ratios use ${Math.round(periodMs / 60_000)}-minute periods instead of days.`);
  if (!enough) notes.push('Too few periods for Sharpe, Sortino and volatility; they are left blank.');
  const growth = capital > 0 ? finalEquity / capital : 0;
  const cagr = years >= 0.25 && growth > 0 ? (growth ** (1 / years) - 1) * 100 : null;
  if (years < 0.25) notes.push('The run covers less than three months, so the annual growth rate (CAGR) and Calmar ratio are not annualized.');
  const calmar = cagr !== null && maxDdPct > 0 ? cagr / maxDdPct : null;
  const recoveryFactor = maxDd > 0 ? netProfit / maxDd : null;

  // ---- Calendar returns -----------------------------------------------------------------------
  const equityBefore = (time: number) => {
    // Last equity strictly before `time` (forward fill); capital before the first point.
    let lo = 0, hi = curve.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (curve[mid]!.time < time) lo = mid + 1; else hi = mid; }
    return lo === 0 ? capital : curve[lo - 1]!.equity;
  };
  const monthly: BacktestAnalysis['monthly'] = [];
  const yearly: BacktestAnalysis['yearly'] = [];
  if (curve.length) {
    const s = new Date(startTime), lastTime = curve.at(-1)!.time;
    let y = s.getUTCFullYear(), m = s.getUTCMonth();
    let prev = capital, yearOpen = capital, guard = 0;
    while (monthStart(y, m) <= lastTime && guard++ < 1200) {
      const next = m === 11 ? monthStart(y + 1, 0) : monthStart(y, m + 1);
      const close = next > lastTime ? curve.at(-1)!.equity : equityBefore(next);
      if (prev > 0) monthly.push({ year: y, month: m + 1, returnPercent: r2((close / prev - 1) * 100) });
      prev = close;
      if (m === 11 || next > lastTime) {
        if (yearOpen > 0) yearly.push({ year: y, returnPercent: r2((close / yearOpen - 1) * 100) });
        yearOpen = close;
      }
      if (m === 11) { y++; m = 0; } else m++;
    }
  }
  const monthReturns = monthly.map(x => x.returnPercent);
  const positiveMonths = monthReturns.length ? (monthReturns.filter(r => r > 0).length / monthReturns.length) * 100 : null;

  // ---- Trades -------------------------------------------------------------------------------
  type T = { side: string; entryTime: number; exitTime: number; entryPrice: number; exitPrice: number | null; profit: number; fees: number; reason: string; returnPct: number; roe: number };
  const raw = input.trades
    .map(t => {
      const profit = toNum(t.profit) ?? 0;
      const entryPrice = toNum(t.entryPrice) ?? 0;
      const quantity = Math.abs(toNum(t.quantity) ?? 0);
      const notional = entryPrice * quantity;
      const returnPct = toNum(t.profitPercent) ?? (notional > 0 ? (profit / notional) * 100 : 0);
      return { side: String(t.side || 'LONG').toUpperCase(), entryTime: t.entryTime, exitTime: t.exitTime, entryPrice, exitPrice: toNum(t.exitPrice), profit, fees: Math.abs(toNum(t.fees) ?? 0), reason: (t.exitReason ?? '').trim() || 'signal', returnPct, roe: 0 };
    })
    .sort((a, b) => a.exitTime - b.exitTime || a.entryTime - b.entryTime);
  // Return on equity per trade: profit over the realized equity when the trade was opened.
  {
    const byEntry = [...raw].sort((a, b) => a.entryTime - b.entryTime);
    let realized = capital, k = 0;
    for (const t of byEntry) {
      while (k < raw.length && raw[k]!.exitTime <= t.entryTime) realized += raw[k++]!.profit;
      t.roe = realized > 0 ? t.profit / realized : 0;
    }
  }
  const trades: T[] = raw;
  const profits = trades.map(t => t.profit);
  const winsT = trades.filter(t => t.profit > 0), lossesT = trades.filter(t => t.profit < 0);
  const grossProfit = winsT.reduce((a, t) => a + t.profit, 0);
  const grossLoss = lossesT.reduce((a, t) => a + t.profit, 0);
  const n = trades.length;
  const winRate = n ? winsT.length / n : null;
  const avgWin = winsT.length ? grossProfit / winsT.length : null;
  const avgLoss = lossesT.length ? grossLoss / lossesT.length : null;
  const payoff = avgWin !== null && avgLoss !== null && avgLoss < 0 ? avgWin / Math.abs(avgLoss) : null;
  const profitFactor = lossesT.length ? grossProfit / Math.abs(grossLoss) : null;
  let streakW = 0, streakL = 0, maxW = 0, maxL = 0;
  for (const p of profits) {
    if (p > 0) { streakW++; streakL = 0; } else if (p < 0) { streakL++; streakW = 0; } else { streakW = 0; streakL = 0; }
    maxW = Math.max(maxW, streakW);
    maxL = Math.max(maxL, streakL);
  }
  const duration = (xs: T[]) => (xs.length ? Math.round(mean(xs.map(t => t.exitTime - t.entryTime))) : null);
  const totalFees = trades.reduce((a, t) => a + t.fees, 0);
  const realizedNet = profits.reduce((a, b) => a + b, 0);
  const preCost = realizedNet + totalFees;
  const costDrag = preCost > 0 ? (totalFees / preCost) * 100 : null;
  const kelly = winRate !== null && payoff !== null && payoff > 0 ? (winRate - (1 - winRate) / payoff) * 100 : null;
  const roes = trades.map(t => t.roe);
  const roeStd = stdev(roes);
  // Below ten trades a t-statistic says more about the sample than the strategy (three equal
  // losses give an absurd value), and the sample-size check already fails.
  const tStat = n >= 10 && roeStd > 0 ? mean(roes) / (roeStd / Math.sqrt(n)) : null;
  const sqn = n >= 10 && roeStd > 0 ? (Math.sqrt(Math.min(n, 100)) * mean(roes)) / roeStd : null;
  const best = winsT.length ? extent(winsT.map(t => t.profit))[1] : null;
  const bestShare = best !== null && grossProfit > 0 ? (best / grossProfit) * 100 : null;
  const withoutBest = best !== null ? realizedNet - best : null;

  const groupBy = <K extends string>(key: (t: T) => K) => {
    const groups = new Map<K, T[]>();
    for (const t of trades) {
      const k = key(t);
      const group = groups.get(k);
      if (group) group.push(t);
      else groups.set(k, [t]);
    }
    return groups;
  };
  const bySide = [...groupBy(t => t.side)].map(([side, ts]) => {
    const w = ts.filter(t => t.profit > 0), l = ts.filter(t => t.profit < 0);
    const gp = w.reduce((a, t) => a + t.profit, 0), gl = l.reduce((a, t) => a + t.profit, 0);
    return { side, trades: ts.length, winRatePercent: r2((w.length / ts.length) * 100), netProfit: r2(gp + gl), profitFactor: l.length ? r2(gp / Math.abs(gl)) : null };
  });
  const byExitReason = [...groupBy(t => t.reason)]
    .map(([reason, ts]) => ({ reason, trades: ts.length, winRatePercent: r2((ts.filter(t => t.profit > 0).length / ts.length) * 100), netProfit: r2(ts.reduce((a, t) => a + t.profit, 0)) }))
    .sort((a, b) => b.trades - a.trades)
    .slice(0, 12);

  // Trade return histogram.
  const returns = trades.map(t => t.returnPct);
  let distribution: BacktestAnalysis['distribution'] = { binWidthPercent: 0, bins: [] };
  if (returns.length) {
    const [lo, hi] = extent(returns);
    const target = Math.min(24, Math.max(6, Math.ceil(Math.sqrt(returns.length)) + 2));
    const width = niceStep((hi - lo || Math.abs(hi) || 1) / target);
    const from = Math.floor(lo / width) * width;
    const count = Math.max(1, Math.min(60, Math.floor((hi - from) / width) + 1));
    const bins = Array.from({ length: count }, (_, i) => ({ from: r4(from + i * width), to: r4(from + (i + 1) * width), count: 0 }));
    for (const r of returns) bins[Math.min(count - 1, Math.max(0, Math.floor((r - from) / width)))]!.count++;
    distribution = { binWidthPercent: r4(width), bins };
  }

  // ---- Monte Carlo: bootstrap the trade sequence ---------------------------------------------
  let monteCarlo: BacktestAnalysis['monteCarlo'] = null;
  if (n >= 5) {
    const runs = Math.max(200, Math.min(input.monteCarlo?.runs ?? 1000, Math.floor(MONTE_CARLO_BUDGET / n)));
    const seed = input.monteCarlo?.seed ?? 20_261_213;
    const rand = seededRandom(seed);
    const finals: number[] = [], dds: number[] = [];
    let ruined = 0;
    for (let run = 0; run < runs; run++) {
      let eq = 1, top = 1, worst = 0;
      for (let k = 0; k < n; k++) {
        eq *= 1 + roes[Math.floor(rand() * n)]!;
        if (eq <= 0) { eq = 0; worst = 1; break; }
        if (eq > top) top = eq;
        const dd = (top - eq) / top;
        if (dd > worst) worst = dd;
      }
      if (worst >= RUIN_DRAWDOWN) ruined++;
      finals.push((eq - 1) * 100);
      dds.push(worst * 100);
    }
    finals.sort((a, b) => a - b);
    dds.sort((a, b) => a - b);
    const spread = (xs: number[]): Spread => ({ p5: r2(percentile(xs, 5)), p25: r2(percentile(xs, 25)), p50: r2(percentile(xs, 50)), p75: r2(percentile(xs, 75)), p95: r2(percentile(xs, 95)) });
    monteCarlo = {
      runs, seed, tradesPerRun: n, method: 'bootstrap',
      finalReturnPercent: spread(finals), maxDrawdownPercent: spread(dds),
      probabilityOfLossPercent: r2((finals.filter(f => f < 0).length / runs) * 100),
      probabilityOfRuinPercent: r2((ruined / runs) * 100),
    };
    notes.push(`Monte Carlo: ${runs} resampled sequences of ${n} trades drawn with replacement from the actual trade returns (seed ${seed}). Its drawdowns are measured trade to trade, so they can be shallower than candle-close drawdowns.`);
  }

  // ---- Checks, score and verdict ---------------------------------------------------------------
  const buyHold = toNum(input.metrics?.buyAndHoldReturnPercent);
  const excess = buyHold !== null ? totalReturnPercent - buyHold : null;
  const checks: AnalysisCheck[] = [];
  const check = (id: string, label: string, weight: number, status: CheckStatus, detail: string) => checks.push({ id, label, status, detail, weight });

  check('sample_size', 'Enough trades', 1.5, n >= 30 ? 'pass' : n >= 10 ? 'warn' : 'fail',
    n >= 30 ? `${n} closed trades is a usable sample.` : `Only ${n} closed trades; ${n >= 10 ? 'treat the statistics with caution' : 'too few to judge the strategy'} (30 or more is better).`);
  if (n === 0) check('profitability', 'Profitable', 2, 'fail', 'No closed trades.');
  else if (profitFactor === null) check('profitability', 'Profitable', 2, grossProfit > 0 ? 'pass' : 'fail', grossProfit > 0 ? 'Every closed trade made money.' : 'No winning trades.');
  else check('profitability', 'Profitable', 2, profitFactor >= 1.3 ? 'pass' : profitFactor >= 1 ? 'warn' : 'fail',
    `Profit factor ${r2(profitFactor)}: winners earned ${r2(profitFactor)}× what losers lost${profitFactor < 1.3 && profitFactor >= 1 ? ', a thin edge that costs and slippage can erase' : ''}.`);
  if (excess !== null) check('benchmark', 'Beats buy and hold', 1, excess > 0 ? 'pass' : totalReturnPercent > 0 ? 'warn' : 'fail',
    `${excess >= 0 ? 'Ahead of' : 'Behind'} simply holding by ${r2(Math.abs(excess))} percentage points (${r2(totalReturnPercent)}% vs ${r2(buyHold!)}%).`);
  check('drawdown', 'Drawdown under control', 1.5, maxDdPct <= 20 ? 'pass' : maxDdPct <= 35 ? 'warn' : 'fail',
    `Worst peak-to-trough fall was ${r2(maxDdPct)}%${maxDdRecovery === null && maxDdPct > 0 ? ' and it had not recovered by the end' : ''}.`);
  if (sharpe !== null) check('risk_adjusted', 'Risk-adjusted return', 1.5, sharpe >= 1 ? 'pass' : sharpe >= 0.5 ? 'warn' : 'fail',
    `Sharpe ratio ${r2(sharpe)}${sortino !== null ? `, Sortino ${r2(sortino)}` : ''} (annualized; above 1 is good).`);
  if (tStat !== null) check('significance', 'Edge is statistically meaningful', 1.5, tStat >= 2 ? 'pass' : tStat >= 1 ? 'warn' : 'fail',
    `t-statistic of the average trade is ${r2(tStat)}; ${tStat >= 2 ? 'unlikely to be luck alone' : 'the average trade could easily be noise'} (2 or more is the usual bar).`);
  if (bestShare !== null && realizedNet > 0) check('concentration', 'Not reliant on one trade', 1,
    withoutBest !== null && withoutBest <= 0 ? 'fail' : bestShare > 30 ? 'warn' : 'pass',
    withoutBest !== null && withoutBest <= 0 ? 'Without its single best trade the strategy loses money.' : `The best trade made ${r2(bestShare)}% of all gross profit.`);
  if (monteCarlo) check('monte_carlo', 'Survives reshuffled trades', 1.5,
    monteCarlo.probabilityOfLossPercent <= 10 ? 'pass' : monteCarlo.probabilityOfLossPercent <= 30 ? 'warn' : 'fail',
    `${r2(monteCarlo.probabilityOfLossPercent)}% of ${monteCarlo.runs} resampled trade sequences lost money; 95th-percentile drawdown ${monteCarlo.maxDrawdownPercent.p95}%.`);
  if (costDrag !== null) check('costs', 'Costs are affordable', 0.5, costDrag < 25 ? 'pass' : costDrag < 50 ? 'warn' : 'fail',
    costDrag >= 100
      ? `Commissions of ${r2(totalFees)} were larger than the ${r2(preCost)} the trades made before costs, turning a small edge into a loss.`
      : `Commissions took ${r2(costDrag)}% of the profit before costs.`);
  if (monthly.length >= 3 && positiveMonths !== null) check('consistency', 'Consistent month to month', 1,
    positiveMonths >= 55 ? 'pass' : positiveMonths >= 40 ? 'warn' : 'fail', `${r2(positiveMonths)}% of ${monthly.length} months were positive.`);

  const totalWeight = checks.reduce((a, c) => a + c.weight, 0);
  const earned = checks.reduce((a, c) => a + c.weight * (c.status === 'pass' ? 1 : c.status === 'warn' ? 0.5 : 0), 0);
  const score = totalWeight ? Math.round((earned / totalWeight) * 100) : 0;
  const verdict: Verdict = n < 10 ? 'insufficient_data'
    : netProfit <= 0 || (profitFactor !== null && profitFactor < 1) ? 'unprofitable'
    : score >= 75 ? 'robust' : score >= 55 ? 'promising' : 'fragile';

  const fmtPct = (v: number) => `${v > 0 ? '+' : ''}${r2(v)}%`;
  const period = years >= 1 ? `${r2(years)} years` : `${Math.max(1, Math.round(years * 12))} month${Math.round(years * 12) === 1 ? '' : 's'}`;
  const lead: Record<Verdict, string> = {
    robust: 'Robust', promising: 'Promising', fragile: 'Fragile', unprofitable: 'Unprofitable', insufficient_data: 'Not enough trades to judge',
  };
  const headline = `${lead[verdict]}: ${fmtPct(totalReturnPercent)} over ${years * 12 < 1 ? `${Math.max(1, Math.round(span / DAY))} days` : period} from ${n} trade${n === 1 ? '' : 's'}`
    + (profitFactor !== null ? `, profit factor ${r2(profitFactor)}` : '')
    + `, worst drawdown ${r2(maxDdPct)}%.`;

  // ---- Series for the charts -----------------------------------------------------------------
  const stride = Math.max(1, Math.ceil(curve.length / MAX_EQUITY_POINTS));
  const equity = curve
    .map((p, i) => ({ time: p.time, equity: r4(p.equity), drawdownPercent: r4(-(ddSeries[i] ?? 0)) }))
    .filter((_, i) => i % stride === 0 || i === curve.length - 1 || i === troughIndex);

  let price: BacktestAnalysis['price'] = null;
  const candles = (input.candles ?? []).filter(c => c.openTime >= input.range.start && c.openTime < input.range.end);
  if (candles.length) {
    const size = Math.max(1, Math.ceil(candles.length / MAX_PRICE_CANDLES));
    const merged: [number, number, number, number, number][] = [];
    for (let i = 0; i < candles.length; i += size) {
      const group = candles.slice(i, i + size);
      merged.push([group[0]!.openTime, Number(group[0]!.open), Math.max(...group.map(c => Number(c.high))), Math.min(...group.map(c => Number(c.low))), Number(group.at(-1)!.close)]);
    }
    const bucket = (time: number) => {
      let lo = 0, hi = merged.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (merged[mid]![0] <= time) lo = mid + 1; else hi = mid; }
      return merged[Math.max(0, lo - 1)]![0];
    };
    const markers: NonNullable<BacktestAnalysis['price']>['markers'] = [];
    for (const t of trades.slice(-MAX_MARKED_TRADES)) {
      markers.push({ time: bucket(t.entryTime), price: t.entryPrice, kind: 'entry', side: t.side });
      if (t.exitPrice !== null) markers.push({ time: bucket(t.exitTime), price: t.exitPrice, kind: 'exit', side: t.side, profit: r2(t.profit) });
    }
    markers.sort((a, b) => a.time - b.time);
    price = { candles: merged, markers };
    if (size > 1) notes.push(`The price chart merges every ${size} candles into one so the whole run fits.`);
    if (trades.length > MAX_MARKED_TRADES) notes.push(`Only the last ${MAX_MARKED_TRADES} trades are marked on the price chart.`);
  }
  notes.push('Sharpe, Sortino and volatility are annualized from periodic equity returns with a zero risk-free rate. Past results do not guarantee future performance.');

  return {
    version: 1,
    score,
    verdict,
    headline,
    checks,
    performance: {
      initialCapital: r2(capital), finalEquity: r2(finalEquity), netProfit: r2(netProfit), totalReturnPercent: r2(totalReturnPercent),
      cagrPercent: opt(cagr), buyAndHoldReturnPercent: opt(buyHold), excessReturnPercent: opt(excess),
      exposurePercent: opt(toNum(input.metrics?.exposurePercent)), years: r4(years),
      bestMonthPercent: monthReturns.length ? Math.max(...monthReturns) : null,
      worstMonthPercent: monthReturns.length ? Math.min(...monthReturns) : null,
      positiveMonthsPercent: opt(positiveMonths),
    },
    risk: {
      maxDrawdownPercent: r2(maxDdPct), maxDrawdown: r2(maxDd),
      maxDrawdownStart: maxDdStart, maxDrawdownTrough: maxDdTrough, maxDrawdownRecovery: maxDdRecovery,
      longestDrawdownMs: longestDd, drawdownEpisodes: episodeDepths.length,
      averageDrawdownPercent: episodeDepths.length ? r2(mean(episodeDepths)) : null, ulcerIndex: r2(ulcerIndex),
      volatilityAnnualPercent: opt(volatility), sharpe: opt(sharpe), sortino: opt(sortino), calmar: opt(calmar),
      recoveryFactor: opt(recoveryFactor), valueAtRisk95Percent: opt(var95),
      sampling: { period: useDays ? 'day' : 'bucket', periodMs, periodsPerYear: r2(periodsPerYear), observations: periodic.length },
    },
    trades: {
      total: n, wins: winsT.length, losses: lossesT.length, breakEven: n - winsT.length - lossesT.length,
      winRatePercent: winRate === null ? null : r2(winRate * 100),
      grossProfit: r2(grossProfit), grossLoss: r2(grossLoss), profitFactor: opt(profitFactor),
      expectancy: n ? r2(realizedNet / n) : null, expectancyPercent: n ? r4(mean(returns)) : null,
      payoffRatio: opt(payoff), averageWin: opt(avgWin), averageLoss: opt(avgLoss),
      largestWin: best === null ? null : r2(best), largestLoss: lossesT.length ? r2(extent(lossesT.map(t => t.profit))[0]) : null,
      maxConsecutiveWins: maxW, maxConsecutiveLosses: maxL,
      averageDurationMs: duration(trades), averageWinDurationMs: duration(winsT), averageLossDurationMs: duration(lossesT),
      totalFees: r2(totalFees), costDragPercent: opt(costDrag), kellyPercent: opt(kelly), sqn: opt(sqn), tStatistic: opt(tStat),
      bestTradeShareOfProfitPercent: opt(bestShare), netProfitWithoutBestTrade: opt(withoutBest),
    },
    bySide,
    byExitReason,
    distribution,
    monthly,
    yearly,
    equity,
    price,
    monteCarlo,
    notes,
  };
}

/** The part of the report a language model needs to explain it: no chart series. */
export function summarizeAnalysis(a: BacktestAnalysis) {
  return {
    score: a.score, verdict: a.verdict, headline: a.headline,
    checks: a.checks.map(({ label, status, detail }) => ({ label, status, detail })),
    performance: a.performance, risk: { ...a.risk, sampling: undefined },
    trades: a.trades, bySide: a.bySide, byExitReason: a.byExitReason,
    monthly: a.monthly.slice(-24), yearly: a.yearly, monteCarlo: a.monteCarlo,
    notes: a.notes,
  };
}
