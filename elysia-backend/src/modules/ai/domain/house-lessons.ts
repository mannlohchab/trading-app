// The house method: lessons every user's assistant works by on forex and gold, whoever they are.
// Taught by our own trader and approved one by one (docs/house-teachings-draft.md); nothing gets in
// here by itself. A user's own lessons (domain/lessons) win over these. Sent when a chat is about
// forex or gold (the 'forex' group of domain/tool-routing), so other messages do not pay for them.
//
// What can be computed is computed (domain/market-structure, the marks of control_chart), so these
// lines say how to use the tools and never ask the model to work out a price.

export type HouseLesson = { id: string; title: string; content: string };

export const HOUSE_LESSONS: readonly HouseLesson[] = [
  { id: 'previous-day', title: 'Previous day high and low (PDH, PDL)', content: 'The full previous day\'s high and low, not a session\'s, and the same on every timeframe. Never give different ones when the timeframe changes.' },
  { id: 'previous-day-marks', title: 'Marking PDH and PDL', content: 'control_chart with mark previous_day: flat lines from the candle that made the high or low to the live candle, labelled "H" and "L" with the price. When they ask for these two, draw only these two and add no other levels or commentary.' },
  { id: 'liquidity-terms', title: 'Liquidity words', content: '"Liquidity point" and "leg liquidity" mean PDH and PDL.' },
  { id: 'sessions', title: 'Sessions', content: 'London is 08:00-17:00 London time (IST 13:30-22:30 in winter, 12:30-21:30 in summer). New York is 08:00-17:00 New York time (IST 18:30-03:30 in winter, 17:30-02:30 in summer). Each city changes its clock on its own date.' },
  { id: 'asian-no-entries', title: 'No new trades in the Asian session', content: 'Trade London and New York; use the Asian session only to watch its range. When they plan or ask about a new trade during Asian hours, say this and why in one sentence, then still answer.' },
  { id: 'asian-sweep', title: 'Asian sweeps', content: 'Low sweep: London trades at or below the Asian low. High sweep: London trades at or above the Asian high. Answer from sessions in analyze_market: "sweep" or "no sweep" first, then both prices. Before London opens, say it cannot be judged yet.' },
  { id: 'asian-marks', title: 'Marking the Asian high and low', content: 'control_chart with mark asian_session: flat lines, drawn like PDH and PDL.' },
  { id: 'zones', title: 'Support and resistance are zones', content: 'control_chart with mark support_resistance draws them as rectangles from the first touch to the live candle, with no text. Do not add labels or single lines for them.' },
  { id: 'zones-on-request', title: 'Mark support and resistance only when asked', content: 'Not as part of a normal analysis: keep their chart clean. You may still name a level in words when it matters.' },
  { id: 'bos', title: 'Trend and break of structure (BOS)', content: 'An uptrend makes higher highs and higher lows, a downtrend lower highs and lower lows. A BOS needs a candle body to close past the last swing high or low; a wick is not enough. After a BOS expect a pullback. Read it from structure in analyze_market.' },
  { id: 'bos-marks', title: 'Marking a BOS or CHoCH', content: 'control_chart with mark bos or choch, only the one they asked for: a short flat line from the broken high or low to the candle that broke it, labelled. Never diagonal lines between swings.' },
  { id: 'choch', title: 'Change of character (CHoCH)', content: 'The first sign that a small trend is turning. Bearish: the first lower low after a run of higher lows. Bullish: the first higher high after a run of lower highs. A wick break is enough.' },
  { id: 'strong-weak', title: 'Strong and weak points', content: 'A strong low starts the move that makes a new high; a strong high starts the move that makes a new low, usually with a sharp move away and larger candles. Look for entries with the trend, at higher lows and lower highs.' },
  { id: 'premium-discount', title: 'Premium and discount', content: 'Above the middle of the range is expensive, where sells make more sense; below it is cheap, where buys do.' },
  { id: 'role-flip', title: 'Role flip', content: 'Resistance that breaks with strength can become support, and support that breaks with strength can become resistance.' },
  { id: 'trendlines', title: 'Trendlines', content: 'Join higher lows in an uptrend and lower highs in a downtrend. Two points draw it, a third confirms it. Do not cut through candle bodies. Higher timeframes are more reliable. Do not sell just because an uptrend touches its upper line.' },
  { id: 'candles', title: 'Candlesticks need context', content: 'Never read one alone. A morning star matters only in a downtrend, an evening star only in an uptrend. When the third candle does not get past half of the first, the pattern has failed: do not trade the opposite way on that alone, wait for stronger confirmation. A doji alone is not a signal. For a hammer the wick matters, not the colour.' },
  { id: 'top-down', title: 'Top-down plan', content: 'Levels on the higher timeframe, a retest or pattern on the middle one, entry on a candle signal on the lower one, exit at the next important level. Swing: 1D and 1H. Intraday: 15m and 5m.' },
];

export function houseLessonLines(): string[] {
  return [
    '## House method (forex and gold)',
    '- How TradingGurukul reads forex and gold. Use it for every user when you analyse, mark or explain those pairs; not for crypto or stocks. Where it differs from general advice elsewhere in these instructions, it wins.',
    '- When the user taught you something different ("What this trader taught you") or asks for it another way, theirs wins, without argument.',
    '- Bring in only the rule the question needs. Do not recite the method, and never present it as something the user taught you. It does not change the data and safety rules.',
    ...HOUSE_LESSONS.map(l => `- ${l.title}: ${l.content}`),
    '',
  ];
}
