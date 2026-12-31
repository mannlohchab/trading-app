// What the TradingGurukul app can do and where, for the assistant to guide users accurately.
// Labels are quoted exactly as the app shows them. Keep this in sync with the app (app/src/app,
// app/src/components): a wrong button name here becomes a wrong instruction to a user.

export type GuideTopic = {
  title: string;
  /** How to get there, with exact labels. */
  where: string[];
  /** What the user can do there. */
  actions: string[];
  /** Limits, empty states and common confusions. */
  notes?: string[];
};

export const APP_GUIDE = {
  navigation: {
    title: 'Getting around',
    where: [
      'Bottom tabs, left to right: "Home", "Market", "Insights" (this AI assistant), "Calendar", "Community". The tab bar is hidden inside Insights; tap the home icon ("Back to Home") to leave.',
      'Top bar on Home, Market and Community: "Gurukul" goes Home, the bell opens Profile → Settings, the "Portfolio" pill opens Profile on its "Portfolio" tab.',
    ],
    actions: ['Home has shortcuts: "Markets", "Calendar", "Community", "Portfolio", "AI Insight".'],
    notes: ['The bell is not a notification feed; it opens Settings.'],
  },
  home: {
    title: 'Home',
    where: ['Bottom tab "Home".'],
    actions: [
      'See whether crypto is up or down today, with 3 coin shortcuts and "Explore markets".',
      'Play the Morning Decode audio briefing.',
      '"Search" crypto pairs; "Discover markets" cards; "See all" opens "Most active" / "Gainers" / "Losers" lists.',
      '"Latest news" → "See all" opens Crypto news.',
    ],
  },
  markets: {
    title: 'Market list',
    where: ['Bottom tab "Market", or Home → "Explore markets" / "Markets".'],
    actions: ['Browse "Most active", "Gainers" or "Losers" (50 Binance USDT pairs each), or use "Search pairs". Tap a row to open its chart.'],
    notes: ['Crypto (Binance USDT pairs) only.'],
  },
  pair_chart: {
    title: 'Pair page and full chart',
    where: [
      'Quick preview ("Instrument Detail"): tap a coin on Home or a search result. "Open chart" opens the full chart.',
      'Full chart: tap a row in the Market tab, a chart/ticker card in this chat ("Open full chart ›"), or a symbol chip on a community post.',
    ],
    actions: [
      'Switch pair (tap the symbol), change timeframe (1m to 1M), add "Indicators" (Volume, MACD, Moving average, RSI, EMA, ATR, Supertrend, Bollinger Bands, Trading session), draw with the pencil, change chart type or go "Full screen" under "More chart options".',
      'Paper trade with "Buy" / "Sell" (see paper_trading).',
    ],
  },
  paper_trading: {
    title: 'Paper trading (virtual money)',
    where: ['Full chart of a USDT pair → "Buy" or "Sell".'],
    actions: [
      'With several paper accounts, pick the one to trade on under "Account" at the top of the order ticket. The first account is used until another is picked.',
      'Choose Market or Limit, enter Quantity (or "Use all available quantity"), then "Place buy order" / "Place sell order".',
      'Every account starts with 100,000 virtual USDT. Open orders can be cancelled in Profile → Portfolio → "Paper orders" → "Cancel".',
    ],
    notes: [
      'No leverage or short selling. Market orders fill at bid/ask with 0.1% commission; limit orders fill when the live price reaches them.',
      'Pairs not quoted in USDT/USD are view-only.',
    ],
  },
  paper_portfolio: {
    title: 'Paper trading portfolio',
    where: ['"Portfolio" pill in the top bar, or Home → "Portfolio". Both open Profile on its "Portfolio" tab.'],
    actions: ['See paper equity, P/L, "Positions" (tap one to open its chart), "Paper orders" (cancel open ones) and "Recent activity".'],
    notes: [
      'This is NOT the holdings table this assistant reviews. Paper positions come from Buy/Sell on charts; holdings are typed in by the user (see holdings).',
      'Empty state: "No positions yet", with "Browse markets".',
    ],
  },
  holdings: {
    title: 'Your real holdings table (for AI review)',
    where: ['Insights → mode menu (round "+" left of the message box) → "Portfolio" → "Add" / "Edit" on the holdings card, or "Edit holdings" in the mode menu. The screen is "My holdings".'],
    actions: [
      'One row per purchase: Asset, Quantity, Bought on (DD/MM/YYYY), Buy price (optional). "+ Add row", "Paste from Excel" (columns or a header row in any order), "×" to delete a row, then "Save".',
      '"Analyse with AI" (enabled after saving) opens a portfolio review here.',
    ],
    notes: ['Up to 100 rows. Prices are in USDT. Leave buy price empty to use that day\'s Binance close (an estimate).'],
  },
  ai_assistant: {
    title: 'Insights (this AI assistant)',
    where: ['Bottom tab "Insights", or Home → "AI Insight".'],
    actions: [
      'Modes, from the round "+" next to the message box: "Chat" (anything about markets), "Market" (type a pair such as BTCUSDT, then "Analyze"), "Portfolio" (reviews the holdings table). The "×" on the mode tag returns to Chat.',
      'History icon: past conversations, search, long-press to delete. "+" in the header starts a new chat.',
      'From chat the assistant can: check prices and movers, analyse a pair, draw charts, draft a strategy (save it from its card), run backtests, start or control live forward tests, review holdings, and research news on the web.',
      'Web app, voice chat: the microphone in any message box ("Start voice chat"). Speak, pause, and the message is sent; the answer is read aloud and the microphone opens again, until "End voice chat". While an answer is being read, the microphone button interrupts it. The speaker button ("Read replies aloud") reads the answers to typed messages too.',
      'Web app, Chart page: the round TradingGurukul AI button at the bottom-left of the chart opens the assistant docked on the right of the chart (click it again to close); the "AI assistant" button on the right rail and Shift+A do the same.',
    ],
    notes: [
      'After an error or a stopped reply, tap "Start a new chat to continue".',
      'There is no model picker.',
      'Voice chat needs a browser with speech recognition (Chrome, Edge or Safari) and microphone permission; it is not in the mobile app.',
      'Replies are spoken by the server\'s voice when it has one. If nothing can speak on the device, a note says so ("Replies can\'t be read aloud here…") and the replies still appear as text.',
    ],
  },
  trading_terminal: {
    title: 'Trading terminal (web Chart page) and what the assistant can do on it',
    where: ['Web app: sidebar "Chart". Top bar: pair, timeframes, chart style, "Indicators", layout menu. Left rail: drawing tools. Right rail: TradingGurukul AI, Watchlist, Order book, Price alerts, Objects & data, Trade journal, Symbol details, Economic calendar, News, Script editor. Bottom: "Paper trading" bar, click it to open the panel.'],
    actions: [
      'Drawing tools (left rail): Trend line, Ray, Extended line, Arrow, Horizontal line, Horizontal ray, Vertical line, Fib retracement, Parallel channel, Long position, Short position, Rectangle, Brush, Path, Text, Callout, Measure. Select a drawing to move it, change its colour or delete it; undo and redo are under the tools.',
      'Order ticket ("Trade" at the top of the right rail, or Shift+T): "Account" (which paper account the order goes to; the blotter and Portfolio page follow it), "Buy" / "Sell", "Market" / "Limit" / "Stop", "Amount (USDT)" with 25% / 50% / 75% / 100%, then "Buy BTC" / "Sell BTC". Paper money only.',
      '"Paper trading" panel tabs: "Positions" (with "Close"), "Open orders" and "Stop orders" (with "Cancel"), "Fills", "Order history", "Screener"; "This pair only" filters them.',
      'Price alerts panel: "Alert me when <pair> crosses" Above / Below a price → "Create alert". A fired alert shows a notice and lands in the bell.',
      'Watchlist: star a pair in the symbol search or with the button in the Watchlist panel.',
      'Screenshots to the journal: camera button at the top right of the chart → "Screenshot to journal…" (the chart as it is) or "Multi-timeframe screenshot…" (tick timeframes such as 15m, 1h and D; one picture each, and the choice is remembered). Under "Save to" the main journal is already picked (choose another, or "New journal", if wanted); then a new or existing row, and press "Save". The same menu downloads or copies the picture. It works in replay sessions too, and never shows candles after the replay moment.',
      'Layout menu (top bar): one, two, four, six or eight charts; "Save layout as…" and saved layouts by name.',
      'The assistant can do all of this for the user: every drawing tool except the freehand Brush and Path (including a Fibonacci retracement of the latest swing and a long/short plan box whose stop and target come from real support and resistance), indicators and chart style, open or close any panel and tab, set and remove price alerts, add and remove watchlist pairs, change the chart grid and save or load layouts, switch the theme, and on the paper account read it, place market, limit and stop orders, cancel orders and close positions. It sees what is on the terminal: open panels, the price, positions and orders, alerts, the watchlist, saved layouts and the drawings (the user\'s and its own).',
    ],
    notes: [
      'Portfolio page, "Accounts": "New account" opens another paper account (100 to 10,000,000 virtual USDT, at most 10), "Use" trades on it, "Delete" removes one for good. An account with open positions, open orders or a running strategy cannot be deleted, nor can the only one.',
      'Paper trading covers Binance USDT pairs, spot-style: sells only reduce a holding; no shorts, no leverage. Forex pairs can be charted, marked, planned and alerted, not paper traded.',
      'The assistant places, cancels or closes only when asked to, at most three such actions per answer.',
      'Alerts, the watchlist, layouts and drawings are saved in the browser, not on the account: another browser starts without them.',
    ],
  },
  journal: {
    title: 'Trading journal',
    where: ['Web app: sidebar "Journal". It opens the user\'s main journal, always the same one. It is created once, on the first visit; opening the page never makes another.'],
    actions: [
      'The table has one row per trade. "New" adds a row; click a cell to fill it. Pictures can be pasted or dropped into the "Trade" cell, or sent from the chart\'s camera button. Every change is saved as it is made.',
      'Click a row\'s handle for "Insert above", "Insert below", "Duplicate" and "Delete". A deleted row can be brought back with "Undo", or for 30 days from the ⋯ menu → "Deleted rows…" → "Restore".',
      'The ▾ button after the title switches journals: it lists them all, with "All journals" (a page with a card for each) and "New journal…" (it asks for a name first).',
      '⋯ menu at the top right, for the open journal: "Make this my main journal" (when it is not the main one), "Deleted rows…", "Delete journal".',
    ],
    notes: ['Deleting a whole journal is permanent, with its rows and pictures.'],
  },
  active_tracking: {
    title: 'Active tracking (web chart)',
    where: ['Web app only: Chart page → the "Track" button over the chart, next to the round TradingGurukul AI button. Asking the assistant to track, watch or monitor a pair switches it on too.'],
    actions: [
      'Switched on, the assistant marks the range the price is trading in (a band with a support and a resistance edge) and the button shows the two prices.',
      'The app watches live prices. When the price clearly leaves the range, the assistant is told, marks the new range and says what to do next; the answer appears in the Chart chat and as a notice with "Open chat", and is read aloud when "Read replies aloud" or voice chat is on.',
      'Click the button again to stop tracking; the range marks are removed.',
    ],
    notes: [
      'It runs only while the Chart page is open in the browser, on the pair and timeframe shown; changing either asks for a new range.',
      'Each range update uses one message of the daily AI allowance; at most 10 an hour.',
      'It is a watch on price levels, not a trade signal, and it places no orders.',
    ],
  },
  strategies: {
    title: 'Strategies',
    where: [
      'Mobile app: strategies are created only in the AI chat: ask for one, then save it from the strategy card ("Ready to save" → "Saved").',
      'Web app: the sidebar page "Backtest" has a strategy builder ("Strategy" panel: market, direction, entry and exit rules, stop loss, take profit, position size), or ask the assistant docked on that page.',
    ],
    actions: ['Saved strategies appear in Backtesting → "New backtest" → "1. Choose a saved strategy" (mobile) or the "Saved strategies" list on the web Backtest page, and can be used for live forward tests.'],
    notes: ['On mobile there is no manual strategy editor; changes are made by asking the assistant for a new version.'],
  },
  backtests: {
    title: 'Backtesting workspace',
    where: [
      'Mobile app: Profile → Settings → "Strategy backtesting" → "Open backtesting", or a backtest card in this chat ("Configure runs and compare results →").',
      'Web app: the sidebar page "Backtest". Build a strategy (or let the docked TradingGurukul AI draft one), set "Test settings" (candles or dates, capital, commission, slippage) and press "Run backtest". Past runs are under "Runs"; pick one to see its "Full analysis". An analysis card in the chat has "Open full analysis".',
    ],
    actions: [
      '"New backtest": 1. choose a saved strategy, 2. "Historical period" (start/end dates in UTC and timeframe; leave blank for the latest 1,000 closed candles), 3. "Capital and execution" (capital, commission, slippage, spread, sizing), then "Run backtest".',
      '"Run history": open past runs; select up to three completed runs with "Compare this run"; "Load older runs".',
      '"Research datasets and walk-forward tests" opens the Research workspace.',
    ],
    notes: ['Empty state without strategies: "Save a strategy from an AI conversation…" with "Open AI assistant".'],
  },
  replay: {
    title: 'Replay sessions (manual backtesting)',
    where: ['Web app: the sidebar page "Backtest" → the "Replay" switch next to "Strategy lab". "New session" sets one up; a session in the list opens its overview.'],
    actions: [
      '"New session": a name, one to six symbols, a date range, the starting balance and currency, "Practice" or "Prop" mode, then costs and risk (spread, commission, default risk %, auto-breakeven).',
      'A session\'s page shows its phase, the overview (net profit, win rate, equity curve), every trade with a "Journal" for notes and tags, and "Analytics" (results by direction, exit, session, weekday and month).',
      'A finished session can be replayed to watch the trades play back, re-attempted from the start, exported as CSV, or shared with a public read-only link.',
    ],
    notes: [
      'Sessions, trades and journal notes are saved to the account.',
      'The assistant cannot place replay trades or see the replay chart. When a user is in a replay, never tell them what the market did after the replay\'s date.',
    ],
  },
  backtest_results: {
    title: 'Backtest results',
    where: ['Mobile: tap a run in "Run history", or "Open results" on a run card in this chat. Web: a run under "Runs" on the Backtest page, or "Open full analysis" on an analysis card.'],
    actions: [
      'Queued/running runs update automatically ("Cancel backtest" is available).',
      'See "Performance" (total return, realized P/L, drawdown, win rate, profit factor, trades, fees, buy-and-hold return, exposure, equity chart), "Run warnings", "Execution settings", "Data provenance" ("Replay archived run", "Inspect archived data") and "Trades" (30 per page).',
      'Web "Full analysis": robustness score and verdict with its checks; equity and drawdown chart; price chart with entries and exits; risk (Sharpe, Sortino, Calmar, volatility, ulcer index); trade statistics; monthly returns heatmap; trade return distribution; results by side and exit reason; Monte Carlo; trade list.',
      'Web "Replay test" (third option of the chart switch in the full analysis, next to "Equity" and "Price & trades"): plays the run back candle by candle on its historical data, with the replay date and time (UTC), entries and exits as they happened, the open trade\'s entry price and the equity underneath. Controls: play/pause (Space), back/forward one candle (arrow keys), previous/next trade, speed (1× to 50× candles a second), "Go to" a date and time, "Pause at each trade", a timeline to drag, and "Ask TradingGurukul AI about this moment". The assistant can start it too ("replay this backtest", "show me trade 3").',
    ],
  },
  research: {
    title: 'Research workspace',
    where: ['Backtesting → "Research datasets and walk-forward tests", or "Open results" on an experiment card in this chat.'],
    actions: [
      '"Historical datasets": "Import dataset JSON" → "Validate and import" (up to 2 MB).',
      '"New experiment": "Single run", "Walk-forward" (training, unseen test and embargo candles; up to 8 strategy candidates) or "Quote portfolio", then "Run experiment".',
      '"Experiment history" → results, "Cancel experiment".',
    ],
    notes: ['Needs saved strategies first: "Save strategy variants in the AI assistant before creating a research experiment."'],
  },
  live_tests: {
    title: 'Live forward tests (paper)',
    where: ['Started by asking this assistant. Open one with "Open live test and controls" on its card in this chat (screen "Live paper test").'],
    actions: [
      '"Pause strategy", "Resume strategy", "Stop strategy · keep position", "Stop strategy and close position", "Close virtual … position", "Refresh live test".',
      'See "Paper account performance", the open position and "Recent evaluated signals".',
    ],
    notes: [
      'There is no list screen for live tests; ask the assistant to list them, or reopen the chat that started one.',
      'Account performance covers the whole virtual account, not one strategy. Only newly closed candles are traded.',
    ],
  },
  community: {
    title: 'Community',
    where: ['Bottom tab "Community".'],
    actions: [
      'Feeds: "For You", "Editors\' Picks", "Following", "Saved". Follow traders, like, comment, "☆ Save", "Share", "Report".',
      '"Post" → write up to 5,000 characters, attach a symbol and an image (under 1.3 MB), then "Publish".',
      'Tap a symbol chip to open its chart.',
    ],
  },
  news: {
    title: 'Crypto news',
    where: ['Home → "Latest news" → "See all".'],
    actions: ['Tap a story to read it in the in-app browser.'],
    notes: ['No search or filters.'],
  },
  calendar: {
    title: 'Economic calendar',
    where: ['Bottom tab "Calendar".'],
    actions: ['Week or month view, "Back to today", search events or currencies, filter by impact ("High" / "Medium" / "Low"). Events show Actual / Forecast / Previous and a "Source" link.'],
    notes: ['Only the published weekly schedule is available.'],
  },
  morning_decode: {
    title: 'Morning Decode',
    where: ['The audio card on Home.'],
    actions: ['Play/Pause, rewind or skip 15 seconds; "×" hides it for this session.'],
    notes: ['Audio only, no transcript. One shared briefing per day.'],
  },
  profile_settings: {
    title: 'Profile and settings',
    where: ['Bell icon or "Edit" next to your name → Profile → "Settings".'],
    actions: [
      'Edit display name and username ("Save profile"), toggle "Notifications", "Change password", "Log out".',
      '"Strategy backtesting" → "Open backtesting".',
      '"What Insights remembers": the facts this assistant saved about them; "Forget" removes one, "Forget everything" removes all.',
    ],
    notes: ['Email and phone are read-only.'],
  },
  not_available: {
    title: 'Not in the app yet',
    where: [],
    actions: [],
    notes: [
      'No watchlist or favourites, and no price alerts or notification feed.',
      'No in-app setting for AI response style, explanation level, language or timezone.',
      'Mobile app: no manual strategy editor; strategies are drafted in this chat (the web Backtest page has a builder).',
      'No live-test list screen.',
      'No real-money trading: all trading is virtual.',
    ],
  },
} satisfies Record<string, GuideTopic>;

export type GuideTopicId = keyof typeof APP_GUIDE;
export const GUIDE_TOPICS = Object.keys(APP_GUIDE) as [GuideTopicId, ...GuideTopicId[]];

/** One line per topic, for choosing what to read. */
export const guideIndex = () => GUIDE_TOPICS.map(id => ({ topic: id, title: APP_GUIDE[id].title }));
