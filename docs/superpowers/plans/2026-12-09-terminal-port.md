# Terminal frontend port: backend compatibility plan (2026-12-09)

> **Status (2026-12-09):** Phase 1 below is built. The serving design in this document (terminal under a sub-path) is superseded: the terminal is now served at the site root from `frontend/webapp/public/terminal/` (see `frontend/webapp/README.md`). Remaining phases continue in the approved terminal-as-main-frontend plan.

Goal: serve the vendored `the upstream source/web/` app from `frontend/webapp/public/terminal/` and back it with a new
adapter module `elysia-backend/src/modules/terminal/` that exposes **exactly** the request/response shapes the
terminal frontend expects, implemented by calling our existing module services. Business logic stays in our modules;
`terminal` only translates. Auth = our existing Better Auth session (`better-auth.session_token`).

Reference sources (read-only): `the upstream source/web/` (frontend), `the upstream source/server/*.py` (FastAPI truth).
Our repo facts used below are already verified; anything marked **VERIFY** must be confirmed by the implementer.

**Chosen API prefix: `/api/v1/terminal`** (fits our `/api/v1/<module>` convention; nginx `location /api/` and the Vite
`/api` proxy already forward it, so no nginx/vite change is needed for API or WS).

---

## 1. Endpoint + WebSocket inventory (everything `web/js` actually calls)

Legend: *Callers* = terminal frontend file(s). All REST calls go through `js/app/api.js` `api(path,{method,body})`
unless noted. Request bodies are JSON; query params are as written. `key` is always the terminal instrument key
`"<EXCH>:<token>"` (e.g. `NSE:2885`, `BINANCE:BTCUSDT`, `FX:EURUSD`).

### 1.1 Auth (`server/main.py:102-173`)

| Method + path | Request | Response JSON | Callers |
|---|---|---|---|
| `GET /api/auth/me` | cookie | `{user:{id,email,name,role,verified,plan,created} \| null, first_run, platform_feed, mt5, mt5_dir, own_broker, data_source:{pref,active,api_available,label,warning}, live_trading_enabled, no_login}` | `main.js:61` (boot gate) |
| `POST /api/auth/login` | `{email,password}` + header `X-Requested-With: terminal` | `{user:{…}}`, sets cookie | `main.js:114` |
| `POST /api/auth/register` | `{email,password,name}` | same as login | `main.js:115` |
| `POST /api/auth/logout` | — | `{ok:true}` | `main.js:180` |
| `POST /api/auth/forgot` | `{email}` | `{ok:true,message}` | `main.js:116` |
| `POST /api/auth/reset` | `{token,password}` | `{ok:true}` | `main.js:117` |
| `POST /api/auth/password` | `{old,new}` | `{ok:true}` | `dialogs.js:471` |
| `GET /api/auth/sessions` | cookie | `[{id,created,expires,ua,ip,…}]` (or `[]`) | `dialogs.js:443` |
| `POST /api/auth/profile` | `{name}` | `{ok:true}` | `dialogs.js:470` |

`boot()` (`main.js:59-63`): `GET me` → if `!me.user` it renders terminal's own sign-in screen.

### 1.2 Market data

| Method + path | Request | Response JSON (exact fields) | Callers |
|---|---|---|---|
| `GET /api/instruments/search` | `q, exch?, type?, limit(≤100), expiry?, option?, strike?` | `[{key,exch,token,symbol,name,type,expiry,strike,option,lot,tick,itype,display}]` | `dialogs.js:38,307`, `watchlist.js:194`, `portfolio.js:406` |
| `GET /api/instruments/get` | `key` | same object + optional `company` (full name for `type==='EQ'`); 404 `{detail}` | `main.js:473`, `cell.js:62`, `watchlist.js:79` |
| `GET /api/history` | `key, tf, start?, end?` (epoch **seconds**) | `{bars:[[t,o,h,l,c,v]], tf, native, aggregated:bool, from, to, source, instrument:{…}, utc_sessions?, recorded_since?, tz_offset?, src?}` | `feed.js:56,86,116`, `main.js:531`, `mtf.js:22`, `replay.js:105`, `dialogs.js:312`, `ai.js:121`, `portfolio.js:341` |
| `GET /api/quote` | `keys` (≤250, comma-sep), `mode=LTP\|OHLC\|FULL` | `{ "<key>": {key,symbol,ltp,open,high,low,close,chg,chgp,atp,vol,oi,ltq,uc,lc,tbq,tsq,h52,l52,exch_time,trade_time,depth:{buy:[{price,qty,orders}],sell:[…]}} }`; on unknown token `{key,error,code}` | `watchlist.js:84,133`, `portfolio.js:165`, `details.js:12`, `depth.js:23` |
| `GET /api/logo/{key}` | path key | `image/svg+xml` or image bytes (favicon cache / index-crypto badge / letter circle) | `watchlist.js:16` (**raw `<img src>`, not via `api()`**) |
| `GET /api/universe/{name}` | `NIFTY50`, `NIFTY500`, `FNO`, … | `[{symbol,name,industry,key}]` | `portfolio.js:174` |
| `GET /api/watchlists/presets` | — | `[{name,label,group,cached}]` | `watchlist.js:68` (`.catch(()=>[])`) |
| `GET /api/watchlists/presets/{name}` | path | `{name,label,count,members:[{symbol,name,industry,key,ins}],missing,source,asof,stale,error}` | `watchlist.js:47` |
| `GET /api/market/heatmap` | `universe_name` | `{universe,rows:[{symbol,key,industry,ltp,chgp,vol,turnover}],advances,declines,unchanged,ad_ratio,asof}` | `heatmap.js:126` |
| `GET /api/events` | `key` | `{news:[],events:[],sector,errors:[],note,sources[],symbol,name,cache}` or `{…base, unsupported}` | `events-overlay.js:44` |
| `GET /api/research` | `key` (NSE EQ only) | big report dict (score/business/financials/technicals/peers tabs; missing values are `null` → rendered `—`) + `cached` | `research.js:27` |
| `GET /api/ticks/info`, `/api/timeframes`, `/api/instruments/status`, `/api/status`, `/api/oi_history`, `/api/market/indices`, `/api/screener/stocks`, `/api/charges`, `/api/auth/verify` | — | server-only | **not called by `web/js`** (do not implement) |

### 1.3 WebSocket `/ws` (`server/hub.py`, opened by `api.js:48`)

URL built as `` `${wss|ws}://${location.host}/ws` ``. Auth = session cookie + `Origin == Host`, else `close(4401)`.

Client → server (JSON): `{"op":"sub","keys":[key…],"depth":bool}`, `{"op":"unsub","keys":[…]}`, `{"op":"ping"}`.
Server → client:
- `{"type":"hello","stream":<string|null>,"state":"connected"|"not connected"}`
- `{"type":"ticks","data":{ "<key>": tick }}` — snapshot right after `sub`, then batches.
  `tick = {key, mode, seq, t(exchange s), ltp, open?, high?, low?, close?, vol?, cvol?, bid?, ask?, bidq?, askq?, ltq?, tbq?, tsq?, chg?, chgp?, atp?, oi?, rx(recv s), src?}`.
- `{"type":"pong","t":now,"feed":state,"last_tick":ts}`
- User pushes: `{"type":"alert",id,alert,message,price,ts,browser,symbol,condition,sound}` and
  `{"type":"paper",event:"fill"|"reject"|"cancel"|"modify",order,key,symbol,side,qty,price,reason,note,bracket,otype}`.
- ping every 15 s; reconnect with backoff; close code `4401` ⇒ “unauthorized”, no retry.

### 1.4 User documents — `GET/POST /api/docs/{kind}`, `GET/PUT/DELETE /api/docs/{kind}/{id}`,
`GET /api/docs/{kind}/{id}/versions` (`main.py:279-333`)

`kind ∈ {workspace, watchlist, template, drawing_template, indicator_template, script, strategy, journal,
portfolio, settings, replay, idea}` (frontend uses all but `drawing_template`/`idea`).
- list → `[{id,name,visibility,version,updated}]` ordered `updated DESC` (`updated` = unix **seconds**);
- get → full row `{id,user_id,kind,name,data,visibility,version,updated}` with `data` parsed;
- POST `{name,data,visibility?}` → `{id}` (5 MB cap → 413 `{detail}`);
- PUT `{name?,data?,visibility?}` → `{ok:true}` (bumps `version`; for `script`/`strategy` also appends the old
  body to versions); DELETE → `{ok:true}`;
- versions → `[{id,version,saved,data}]`.
Callers: `main.js` (workspace, settings=`prefs`, indicator_template), `watchlist.js`, `portfolio.js`,
`journal.js`, `script.js`, `builder.js`+`tester.js` (strategy), `dialogs.js` (template), `replay.js` (replay),
`screener.js` (settings, names `screener:<name>`).
**Script library:** `GET /api/library/scripts` → `[{id,name,visibility,updated,author,description,source?}]`
(public/protected only); `GET /api/library/scripts/{id}/use` → `{name,source,protected}` (`script.js:336,346`,
`dialogs.js:74,86`).

### 1.5 Alerts (`main.py:357-455`)

| Method + path | Request | Response | Callers |
|---|---|---|---|
| `GET /api/alerts` | — | `[{id,user_id,key,symbol,kind,params,repeat,expires,status,channels,webhook,message,created,last_trigger,cooldown}]` | `alerts.js:33,48`, `main.js:318` |
| `POST /api/alerts` | `{kind:"price"\|"percent"\|"volume"\|"indicator"\|"strategy"\|"watchlist"\|"portfolio"\|"line", key, params, channels[], repeat:"once"\|"every", cooldown, expires, message, webhook, telegram_chat}` | `{id}` (**numeric id**) | `dialogs.js:415`, `builder.js:259` |
| `PUT /api/alerts/{id}` | any of `{status:"active"\|"paused",params,message,repeat,cooldown,expires,channels,webhook}` | `{ok:true}` | `alerts.js:50,52`, `main.js:327` |
| `DELETE /api/alerts/{id}` | — | `{ok:true}` | `alerts.js:54`, `main.js:326` |
| `GET /api/alerts/events?limit` | — | `[{id,alert_id,user_id,ts,message,price,delivered,seen}]` | `alerts.js:39` |
| `GET /api/alerts/channels` | — | `{app,browser,webhook,email,telegram,notes}` | `dialogs.js:335` |

### 1.6 Paper trading (`main.py:464-545`, `server/paper.py`)

| Method + path | Request | Response | Callers |
|---|---|---|---|
| `GET /api/paper/summary` | — | funds `{initial,balance,equity,realized,unrealized,charges,margin_used,reserved,available,cash,positions[],fx_usd}` + `stats{trades,wins,losses,win_rate,profit_factor,gross_profit,gross_loss,net,avg_win,avg_loss,largest_win,largest_loss,expectancy,max_drawdown,max_drawdown_pct}` + `return_pct`, `notes` | `paper.js:102`, `trade.js:18`, `tester.js:420` |
| `GET /api/paper/orders` | — | `paper_orders` rows `[{id,key,symbol,side,qty,otype,price,trigger,product,status,created,updated,fill_price,client_id,sl,tp,parent_id,note,reject_reason}]` (≤1000) | `paper.js:62,134,155`, `main.js` |
| `POST /api/paper/orders` | `{key,side:"BUY"\|"SELL",qty,otype:"MARKET"\|"LIMIT"\|"SL"\|"SL-M",price?,trigger?,product:"MIS"\|"CNC"\|"NRML",sl?,tp?,client_id?,note?}` | the order row; `status:"REJECTED"` + `reject_reason` on failure; `409` duplicate `client_id` | `main.js:674,622-625`, `trade.js:178`, `paper.js:152`, `tester.js:440` |
| `POST /api/paper/preview` | same order body | `{ok,ref,ltp,qty,product,mult,fx,ccy,segment,margin_note,value,opening_qty,position_qty,margin,entry_charges,available,equity,balance,tp?,sl?,rr?,reason}` or `{ok:false,reason}` | `trade.js:90` |
| `PUT /api/paper/orders/{id}` | `{qty?,price?,trigger?,sl?,tp?}` | order row | `paper.js:142`, `main.js:624` |
| `DELETE /api/paper/orders/{id}` | — | order row (`status:"CANCELLED"`) | `paper.js:153,155`, `main.js:623` |
| `POST /api/paper/close` | `{key,qty?}` | order row | `main.js:622`, `paper.js:150` |
| `POST /api/paper/close-all` | — | `[order,…]` | `paper.js:129` |
| `POST /api/paper/brackets` | `{key,sl?,tp?}` (absent=keep, `null`=remove) | `[{parent_id,…child orders}]` | `main.js:625` |
| `GET /api/paper/chart?keys=` | ≤16 keys | `{meta:{key:{mult,fx,ccy,market_open}}, positions[], orders[], fills[]}` (fills: `id,order_id,key,side,qty,price,ts,charges`) | `main.js:637` |
| `GET /api/paper/fills?key?` | — | `paper_fills` rows ≤1000 | `paper.js:72` |
| `GET /api/paper/trades` | — | round trips `[{key,symbol,side,qty,entry,exit,gross,charges,net,entry_ts,exit_ts,…}]` | `paper.js:76,112`, `journal.js:84` |
| `GET /api/paper/journal` | — | `[{ts,action,detail}]` (audit rows, `action LIKE 'paper%'`) | `paper.js:89` |
| `PUT /api/paper/account` | `{fx_usd}` | account `{cash,initial,created,fx_usd}` | `paper.js:124` |
| `POST /api/paper/reset` | `{capital(10k–1e9),fx_usd?}` | `{ok:true}` | `paper.js:119` |

### 1.7 Broker / live trading / data source (Angel One + OANDA only)

`GET /api/broker/status` → `{own,platform_access,live_trading_enabled,supported,planned}` (`broker.js:61`,
`dialogs.js:443`); `POST|DELETE /api/broker/connect` → `{ok:true}` (`broker.js:128`, `dialogs.js:472,475`);
`GET /api/broker/{orders|trades|positions|holdings|funds|profile|gtt}` → broker row arrays / `{holdings,totalholding}` (`broker.js:101`, `portfolio.js:436`); `GET|POST /api/data/source` → source_info (`broker.js:146,161`);
`GET /api/data/fx` → `{oanda:{…},…}` (`dialogs.js:444`); `POST|DELETE /api/data/oanda` → `{ok,env}` (`dialogs.js:473,474`);
`POST /api/live/preview` → `{confirm_token,…}` (`broker.js:222`); `POST /api/live/place {confirm_token,phrase}` (`broker.js:242`);
`GET /api/live/orders` → rows (`broker.js:270`).

### 1.8 Options / screener (`main.py:628-681`)

`GET /api/options/underlyings` → `{indices[],stocks[]}` (`options.js:87`); `GET /api/options/expiries?name=` →
`{options:[iso],futures:[{key,symbol,expiry,lot}]}` (`options.js:102`); `GET /api/options/chain?name=&expiry=&around=`
→ `{name,expiry,spot,future,atm,dte,pcr,ce_oi,pe_oi,max_pain,atm_iv,iv_rank,iv_percentile,iv_days,greeks_note,lot,
rows:[{strike,CE:{key,symbol,ltp,chg,chgp,bid,ask,bidq,askq,vol,oi,oi_chg,iv,delta,gamma,theta,vega,lot,error},PE:{…}}],
fetched,oi_chg_note}` (`options.js:120`); `POST /api/screener/run {universe,quote_filters,rule,logic}` →
`{universe,count,scanned,rows[{symbol,name,industry,key,ltp,chgp,vol,h52,l52,from_h52,turnover,gap,uc,lc,rsi14?}],
missing_history,warm,asof,note}` (`screener.js:222,325`); `GET /api/screener/warm` → `{running,done,total,universe,errors,started}`;
`POST /api/screener/warm {universe}` → same (`screener.js:332`).

---

## 2. Our equivalent + verdict per endpoint

Our facts: **no global prefix** — each module hardcodes `/api/v1/<name>` and is mounted in `app.ts:87-99` inside
`app.group('', …)`; guards are `.resolve(({request}) => requireActiveUser(request))`. Exchanges: **`BINANCE`,
`NSE`, `FOREX`** (TrueData/TradingView for NSE, FastForex/Dhan for FOREX, Binance for crypto). NSE catalogue =
**26 listings** (`tradingview-catalog.ts:41-67`, 2 indices + 24 equities). Instruments are
`Instrument{exchange,symbol,baseAsset,quoteAsset,marketType,pricePrecision,quantityPrecision,tickSize,stepSize,isActive,metadata}`;
decimals are **strings**. Timeframes: `['1m','5m','15m','30m','1h','4h','1d','1w','1M']`.

### 2.1 Naming bridges (apply everywhere below)

- **Key**: terminal `EXCH:token` ↔ ours `EXCH:symbol`. terminal treats `key` as opaque except `key.split(':')[0]` (used
  only as a fallback `exch` in `watchlist.js:79`) and `':' in key` (`main.py` alerts). **So serve our keys
  verbatim** (`NSE:RELIANCE`, `BINANCE:BTCUSDT`) — no token↔symbol table needed.
- **Exchange alias**: our `FOREX` must be exposed as **`FX`** in terminal keys/`exch`. `feed.js` treats
  `GLOBAL = ['BINANCE','KRAKEN','MT5','FX']` as 24×7 UTC; `FOREX` is *not* in that list and would be bucketed on
  the NSE session — wrong. `FX` is also one of the `<select>` options in the symbol search. Map:
  `NSE→NSE`, `BINANCE→BINANCE`, `FOREX→FX`. `KRAKEN/MT5/BSE/NFO/BFO/MCX/CDS` do not exist on our side.
- **Instrument type** (terminal `type`): `NSE` + `metadata.index` → `INDEX`; `NSE` equity → `EQ`;
  `BINANCE` → `CRYPTO`; `FOREX` → `FOREX`. (`FUT/OPT` never — we have no derivatives.)
- **Timeframes**: `1m,5m,15m,30m` → same; `1H→1h`, `1D→1d`, `1W→1w`, `4H→4h`, `1M→1M`.
  Unsupported terminal tfs: `1s 5s 10s 15s 30s 45s 2m 3m 10m 20m 45m 2H 3H 6H 8H 12H 2D 3D 2W 3W 3M 6M 12M`.
- **Units**: terminal times are unix **seconds**, ours **ms**; terminal numbers are JS numbers, ours `Decimal` strings →
  `Number()` at the compat boundary only.
- **Ids**: terminal docs/paper ids are opaque strings → our UUIDs work, **except** `alerts.js:48` does `+r.dataset.id`
  → alerts must return a **numeric** id (use a `bigint mode:'number'` column), or patch that one line.

### 2.2 Verdicts

| terminal endpoint | Our equivalent | Verdict |
|---|---|---|
| `GET /api/auth/me` | `requireActiveUser(request)` → `auth.api.getSession` | **PARTIAL**: return our `{id,email,name,role}` as `user`, plus `first_run:false, no_login:false, platform_feed:false, mt5:false, mt5_dir:'', own_broker:false, live_trading_enabled:false, data_source:{pref:'auto',active:'api',api_available:true,label:'…',warning:null}` |
| `POST /api/auth/login\|register\|forgot\|reset` | Better Auth `/api/v1/auth/*` | **MISSING-by-design**: patch `main.js:60` to `location.href='/login'` instead of `authScreen()`; do not implement terminal auth. (Optional later: delegate to `sign-in/email`.) |
| `POST /api/auth/logout` | `POST /api/v1/auth/sign-out` | **PARTIAL** (proxy internally) |
| `POST /api/auth/password` | Better Auth `change-password` (**VERIFY** availability) | **PARTIAL**; else 400 `{detail:"Use the product settings page"}` |
| `GET /api/auth/sessions` | — | **MISSING** → return `[]` (panel only lists them) |
| `POST /api/auth/profile` | `profiles.service.updateProfile` (`PATCH /api/v1/me/profile`) | **PARTIAL** (map `name` → firstName/lastName) |
| `GET /api/instruments/search` | `market.service.searchSymbols({exchange,query,limit,offset})` | **PARTIAL**: `searchSymbols` requires an exchange → loop `listExchanges()` and merge (our symbol regex is `^[A-Z0-9]{2,30}$`, so terminal `type/expiry/option/strike` filters are ignored). Additions: none; note universe = 26 NSE + Binance + FX symbols |
| `GET /api/instruments/get` | `searchSymbols({exchange, query:symbol})` + exact match | **PARTIAL**: add one public `findInstrument(exchange, symbol)` to `MarketDataService` (the private `instrument()` already exists, `market-data.service.ts:124`). 404 → `{error:'Unknown instrument…'}` (terminal shows `e.message`) |
| `GET /api/history` | `market.service.candles({exchange,symbol,timeframe,limit,endTime})` | **PARTIAL**: (a) tf map above, unknown tf → 400 `{error:"unsupported timeframe X"}`; (b) `bars` = `candles.map(c=>[c.openTime/1000,+c.open,+c.high,+c.low,+c.close,+c.volume])`; (c) `start/end` (s) are not expressible — **addition**: extend `candles()` with optional `startTime` (ms) or loop `endTime` backwards in terminal (cap ~6 calls, feed.js widens 1/3/9× so loop must stop when a call returns `<limit` bars); (d) fill `native`=mapped tf, `aggregated:false`, `from/to`, `source` from `result.source`, `instrument` from the mapped instrument object. `recorded_since/tz_offset/src` omitted (feed.js tolerates) |
| `GET /api/quote` | `market.service.tickersFor(exchange, symbols)` (≤100/req) | **PARTIAL**: group the ≤250 keys by exchange, chunk ≤100, `Promise.all`; map `Ticker→terminal` (`ltp=Number(lastPrice)`, `chg/chgp`, `open/high/low`, `close` = previous close ≈ `open` **VERIFY**, `vol`, `bid/ask`→`depth:{buy:[{price,qty:bidq?}],sell:[]}` with empty arrays — we have no L2 depth); unknown symbol → `{key,error:'Unknown or inactive symbols',code:'UNKNOWN_SYMBOL'}` (terminal `watchlist.js` catches and shows `display + ' (expired?)'` only when `instruments/get` fails, so also return `{}` for missing keys) |
| `GET /api/logo/{key}` | none | **MISSING** → implement a tiny pure SVG generator in terminal (index/crypto/forex badge + letter circle), no upstream call. ~40 lines; keeps `watchlist.js` from 404-ing |
| `GET /api/universe/{name}`, `GET /api/watchlists/presets(/{name})` | none | **MISSING** → Phase 1: `presets` → `[]`, `presets/{name}`/`universe/*` → 404 `{error:'Unknown universe'}`. Both callers already `.catch()` / show an error box |
| `GET /api/market/heatmap` | none (needs universe + FULL quotes) | **MISSING** → hide the Heatmap panel (delete its entry in `web/js/app/panels/index.js`) until Phase 3 |
| `GET /api/events` | `news.service.list({asset})` + `calendar.service.getWeek()` | **PARTIAL (Phase 3)**: map our articles to `news:[{id,headline,source,url,published,symbols}]`, `events:[]`, `sector:null`, `errors:[]`, `sources:[]`. Phase 1: return the empty base shape `{news:[],events:[],sector:null,errors:[],note:'',sources:[]}` |
| `GET /api/research` | none (no fundamentals) | **MISSING** → Phase 3 minimum: build `score/business/financials/tech/peers` from our daily candles + news, returning `null` for everything else (terminal renders `null` as `—`). Until then return 404 `{error:'Research reports are for NSE stocks only'}`; the panel shows “Could not load research” |
| `/api/docs/*` + `/api/library/*` | none — new table | **DIRECT (new storage)**: see §5.1 |
| `/api/alerts/*` | **no alerts module exists** in our backend (grep: only `ai/domain/app-guide.ts` mentions alerts) | **MISSING** → new `src/modules/alerts/` module (table + evaluator); terminal only maps shapes (§5.2) |
| `/api/paper/*` | `paper-trading` module (`services.orders/positions/accounts/portfolio`) | **PARTIAL**, see §2.3 |
| `/api/broker/*`, `/api/live/*`, `/api/data/*` | none (Angel One/OANDA specific) | **MISSING** → see §4 (stub + hide UI) |
| `/api/options/*` | none (no derivatives) | **MISSING** → see §4 |
| `/api/screener/run\|warm` | `market.candles` + `tickersFor` | **PARTIAL (Phase 3)**: engine logic (`ta.eval_cond`) lives in terminal `web/js`? **VERIFY** — `screener.py:run` is server-side; minimum is a new `screener` service in terminal (or a `screener` module) over our 26 NSE symbols + `market_candles`. Until then 404 and hide the panel |

### 2.3 Paper trading detail (largest PARTIAL)

Our module is **multi-account** (`paper_accounts` per user, `accountId` required by `PlaceOrderInput`),
**hard-wired to `PAPER_EXCHANGE='BINANCE'`** (`paper-trading.constants.ts:5`, enforced in
`order.service.ts:62-63`), uses `orderType ∈ MARKET|LIMIT|STOP_MARKET|STOP_LIMIT` and
`status ∈ PENDING|OPEN|PARTIALLY_FILLED|FILLED|CANCELLED|REJECTED|EXPIRED`.

Needed (additions belong in `paper-trading`, not in terminal):
1. **Account bootstrap**: terminal has one implicit account per user → terminal resolves/creates a single account
   named `Main` (`accounts.create(userId,{name:'Main',initialBalance})`) on first call and caches it.
2. **Key mapping**: `key → {exchange,symbol}` via the alias table, then `symbolRules` for `symbolId`.
3. **Order type map**: `MARKET→MARKET`, `LIMIT→LIMIT`, `SL-M→STOP_MARKET`, `SL→STOP_LIMIT` (`otype:'STOP'`
   normalised to `SL-M` first, as `paper.validate` does).
4. **Status map**: terminal `OPEN`→ours `OPEN`; terminal `TRIGGERED` (stop waiting to fire)→ours `PENDING`;
   `FILLED/CANCELLED/REJECTED` map 1:1. terminal filters on `['OPEN','TRIGGERED']` for Modify/Cancel.
5. **`product` MIS/CNC/NRML** → no equivalent; store in `metadata.product` and ignore in execution.
6. **`sl`/`tp` + `/paper/brackets`** → we have `stopPrice` and `ocoGroup` but no auto-bracket creation:
   **addition** `setBrackets(userId, symbolKey, {sl,tp})` creating/cancelling child reduce-only orders.
7. **`/paper/preview`** → **addition** `preview(userId, input)` returning the exact terminal object (margin model:
   terminal uses `margin_for()` = notional × 0.20 MIS / 1.0 CNC; our module has `reservedAmount`/`collateral` —
   **VERIFY** which to reuse). Charges are computed **client-side** in `web/js/app/charges.js`, so only the
   margin/`entry_charges` numbers are needed.
8. **`/paper/summary` + `/paper/trades`** → **addition** `stats()` (win rate, profit factor, max drawdown) and
   round-trip pairing over `paper_transactions`/`paper_positions`; map to the exact terminal field names.
9. **`/paper/chart`** → map `positions`/`orders`/`fills` for ≤16 keys; `meta[key]={mult:1,fx:1,ccy:'USDT',
   market_open:true}` (drop `fx_usd` — everything is USDT; `paper.js` PUT `fx_usd` becomes a no-op `{…}`).
10. **`/paper/journal`** → no audit table: return `[]` (panel renders an empty state) **VERIFY**.
11. **WS `{"type":"paper"}` pushes** → our hub has no per-user push: **addition** a small `onFill/onReject`
    hook that terminal subscribes to (paper-trading already exposes `services`; add an event emitter) and
    forwards over the terminal WS connection.

---

## 3. How the terminal frontend builds URLs, and the minimal change

- **REST**: every call is `api(path)` / `get/post/put/del(path)` in `js/app/api.js`, with `path` starting `/api/`
  (174 call sites, all literal). `api()` does `fetch(path, {headers:{'X-Requested-With':'terminal'},
  credentials:'same-origin'})` and surfaces FastAPI's `{detail}` as `error.message`.
  → **One-line change** in `api()`: `path = TERMINAL_API + path;` with `const TERMINAL_API = '/api/v1/terminal';`
  (declare it next to the imports). This covers *all* REST calls.
- **Raw `<img src="/api/logo/…">`** in `js/app/panels/watchlist.js:16` bypasses `api()` → change to
  `` `/api/v1/terminal/logo/${encodeURIComponent(key)}` ``.
- **WebSocket**: `api.js:48` `` `${location.protocol==='https:'?'wss':'ws'}://${location.host}/ws` `` →
  append `TERMINAL_API + '/ws'` (i.e. `/api/v1/terminal/ws`). Covered by nginx `location /api/` (already sets
  `Upgrade/Connection`) and Vite `proxy['/api'] = {…, ws:true}` — **no proxy change needed**.
- **Static assets**: `index.html` and `main.js`/`calendar.js` use absolute `/static/…` (css, js, img, data).
  Vendored at `public/terminal/`, they must become `/terminal/…`:
  - `s|/static/|/terminal/|g` over `index.html`, `js/app/main.js` (2×: `brandIcon`, auth logo),
    `js/app/panels/calendar.js` (`HOLIDAYS`).
  - Do **not** sed `/static/` inside comments/docs if you want a clean diff; a scripted rewrite is preferred over
    hand edits so the vendor copy stays reproducible (document the script in §5.1).
- **React Router / nginx**: no new route is required — `/terminal/index.html` is a real file and nginx's
  `location / { try_files $uri /index.html; }` serves it (Vite copies `public/` verbatim). Optionally add
  `route("charts", …)` redirecting to `/terminal/`. Dev: Vite serves `public/terminal/` the same way.
- **Auth cookie**: Better Auth's cookie path is `/`, terminal uses `credentials:'same-origin'` → same origin, sent.
  `X-Requested-With` is not CORS-safelisted but same-origin requests never preflight; if you ever split origins,
  add it to `Access-Control-Allow-Headers` in `app.ts:70`.
- **Security headers**: our backend `securityHeaders` only apply to API responses; the terminal HTML/JS is served by
  nginx, so no CSP change is needed. terminal's own `index.html` has no CSP.

---

## 4. Angel One / Yahoo-only features — recommendation per feature

| Feature (terminal) | Why it is Angel/Yahoo-only | Recommendation |
|---|---|---|
| **Option chain / expiries / underlyings** (`options.js`) | Needs NFO/BFO scrip master + Angel quotes + Greeks API | **Hide**: remove `options` from `web/js/app/panels/index.js`. If left, terminal returns 404 `{error:'No live options'}` |
| **Open interest** (`oi` in quote, `oi_history`, chain `oi_chg`) | Angel quote field; we have no OI | **Stub**: omit `oi` from quote rows (terminal prints `—`); no `/api/oi_history` (unused) |
| **Market depth** (`depth.js`, `quote.depth`) | Angel L2 only; our `Ticker` is top-of-book (`bidPrice/askPrice`) | **Stub**: `depth:{buy:[],sell:[]}`; hide the Depth panel (its “tape” is built from tick volume deltas and would be empty) |
| **Broker holdings / orders / funds / profile / GTT** (`broker.js`, `portfolio.js:436`) | Angel One account APIs | **Stub**: `GET /api/v1/terminal/broker/status` → `{own:null,platform_access:false,live_trading_enabled:false,supported:[],planned:[]}`; `GET broker/{what}` → 403 `{error:'No broker account connected'}` (the panel already renders its connect form on 403); **hide** the `broker` panel and the “Import from broker” row in `portfolio.js` |
| **Data-source switch** (`data/source` GET/POST) | terminal `free` vs `api` (Yahoo vs Angel) | **Stub**: `GET` → `{pref:'auto',active:'api',api_available:true,label:'Market data · live',warning:null}`; `POST` → same. Do **not** show the source picker (`broker.js` Data tab) — hide the `broker` panel covers it |
| **OANDA token** (`data/oanda` POST/DELETE, `data/fx`) | terminal's own OANDA provider | **Stub**: `GET /data/fx` → `{oanda:{}}`; `POST/DELETE /data/oanda` → 400 `{error:'Not available'}`. Hide the row in `dialogs.js:473-474` (or leave — it toasts the error) |
| **Live order gate** (`live/preview\|place\|orders`) | requires a broker + `phrase` confirmation | **Hide**: remove the live-trading branch from `broker.js`; `POST live/*` → 403 `{error:'Live trading is not enabled'}` |
| **Universe / preset watchlists / heatmap / NIFTY benchmark** | NSE index constituent CSVs from nsearchives | **Stub** `[]`/404 in Phase 1–2; **Phase 3**: ship a static JSON of the 26 NSE listings we support as a `NIFTY25`-style universe, and re-enable heatmap + portfolio benchmark against it |
| **Research report** | NSE corp + Yahoo Finance summary/quotes | **Stub** 404 in Phase 1–2 (panel shows an honest error); Phase 3 partial report from our candles + news (§2.2) |
| **Events overlay (news/corporate)** | NSE announcements + Yahoo + Google News | Phase 1: empty base shape; Phase 3: map our `news` module |
| **Seconds charts (`1s…45s`)** | built from terminal's recorded live ticks | Not supported. `feed.js` already degrades: for `tf` ending in `s` on a non-BINANCE symbol any error is swallowed → `{bars:[],source:'Seconds bars built from live ticks…',recorded_since:null}`. For **BINANCE** seconds it surfaces the error → also return 400 with a clear `detail` |
| **`/api/screener/warm` background warm-up** | Angel historical rate limits | Phase 3 only; until then 404 |

---

## 5. Phased implementation plan

### Phase 1 — vendor frontend + market data + docs storage

**Files to create**
- `elysia-backend/src/modules/terminal/index.ts` — `createTerminalCompatModule(deps)` → `{routes}`; deps:
  `{ db, requireActiveUser, market: MarketDataService, hub: LiveMarketHub, profiles? }`.
- `…/terminal/http/terminal.routes.ts` — `new Elysia({prefix:'/api/v1/terminal'}).resolve(({request}) =>
  requireActiveUser(request))` + `.onError` mapping our `HttpError`/`MarketError` to FastAPI's
  `{detail: string, code?: string}` (terminal reads `j.detail` only).
- `…/terminal/http/auth.routes.ts` (me/logout/profile/sessions), `…/http/market.routes.ts`
  (search/get/history/quote/logo), `…/http/docs.routes.ts` (docs + library), `…/http/ws.ts` (the `/ws` bridge).
- `…/terminal/application/key-map.ts` — `toTerminal(instrument)`, `fromTerminalKey(key)`, exchange alias (`FOREX→FX`),
  `type` mapping, `TIMEFRAME_MAP` both directions.
- `…/terminal/domain/svg-badge.ts` — letter/badge SVG for `/logo`.
- `elysia-backend/src/db/schema/terminal/terminal-docs.ts` (+ `terminal-doc-versions.ts`), barrel export in
  `src/db/schema/index.ts`, relation file in `src/db/relations/`.

**Files to change**
- `src/app.ts` — add `terminalCompat: TerminalCompatModule` to `AppDeps` and `.use(terminalCompat.routes)` in the group chain.
- `src/composition.ts` — `createTerminalCompatModule({ db, requireActiveUser: identity.requireActiveUser,
  market: market.service, hub: market.hub })` and add to the returned object.
- `src/modules/market/application/market-data.service.ts` — add public `findInstrument(exchange, symbol)`
  (wraps the private `instrument()`); **add optional `startTime` (ms) to `candles()`** if you take that route
  (otherwise skip this file).
- `frontend/webapp/**` — **do not touch in this plan** (another engineer owns the vendor copy).

**Drizzle migration** (`bun run db:generate`, expected `drizzle/0018_*.sql`)
```
terminal_docs(id uuid pk, user_id uuid fk users on delete cascade, kind varchar(40), name varchar(120),
         data jsonb not null, visibility varchar(12) default 'private' check in (private,public,protected),
         version int not null default 1, updated_at timestamptz not null default now())
         index (user_id, kind, updated_at desc)
terminal_doc_versions(id uuid pk, doc_id uuid fk terminal_docs on delete cascade, user_id uuid, version int,
         data jsonb, saved_at timestamptz)
```
Note: `updatedAt()` is kept current by the `set_updated_at` trigger — if you use it, add the trigger with
`bunx drizzle-kit generate --custom --name=terminal_docs_trigger` (README:196). terminal expects `updated` in **seconds**:
serialize `Math.floor(updatedAt.getTime()/1000)`.

**Tests** (`elysia-backend/tests/terminal/*.test.ts`, `bun test`; use `createTestApp()`, `activeUser(t)`,
`t.market.catalog.sync('BINANCE')`, `candle()` helper from `tests/helpers/fake-market.ts`)
- `auth.test.ts`: `GET /api/v1/terminal/auth/me` → 401 for anonymous, mapped `user` + `data_source` for a session;
  `POST logout` clears the cookie.
- `docs.test.ts`: full CRUD per kind, owner isolation (user B cannot read A's doc), `include`-free list shape
  (`id,name,visibility,version,updated` only), 404 unknown kind, 5 MB cap, `versions` only for `script`/`strategy`,
  `/library/scripts` filters on `visibility`.
- `market.test.ts`: search across all exchanges, `get` 404 message, history tf map (`1H→1h`), unknown tf → 400,
  `bars` shape `[t,o,h,l,c,v]` with `t` in seconds and numbers not strings, `start/end` paging terminates,
  quote chunking (>100 keys), unknown key → `{key,error}`.
- `logo.test.ts`: returns `image/svg+xml` for an unknown key (no upstream call).
- `ws.test.ts`: cookie-gated open (no cookie → close 4401), `sub` → `hello` + `ticks` snapshot, `ping` → `pong`,
  unsubscribed topics stop delivering, `FOREX` key is exposed as `FX:*`.

### Phase 2 — paper trading + alerts + journal

**Files to create**
- `elysia-backend/src/modules/alerts/` (`domain/`, `application/alerts.service.ts`,
  `infrastructure/drizzle-alert.repository.ts`, `http/alerts.routes.ts`, `index.ts`) with tables
  `alerts(id bigint pk, user_id uuid, key text, symbol text, kind, params jsonb, repeat, expires, status,
  channels jsonb, webhook, message, created, last_trigger, cooldown, state jsonb)` +
  `alert_events(id bigint, alert_id, user_id, ts, message, price, delivered, seen)` and an evaluator that
  subscribes to `LiveMarketHub` tickers (reuse the same listener pattern `paper-trading` uses).
  Expose it from `composition.ts` and mount in `app.ts` (prefix `/api/v1/alerts`).
- `terminal/http/paper.routes.ts`, `terminal/http/alerts.routes.ts`.

**Files to change**
- `src/modules/paper-trading/` — add `preview()`, `setBrackets()`, `summaryStats()`, `roundTrips()`,
  `chartState(keys)` and an `events` emitter for fill/reject pushes; keep terminal field names **out** of this module
  (return our shapes; terminal renames).
- `src/db/schema/alerts/*` + relation + migration **`0019`**: `alerts`, `alert_events` (bigint ids → JSON numbers).
- `terminal/http/ws.ts` — forward alert/paper events to the owning user's terminal sockets.

**Tests**
- `paper.test.ts`: place/modify/cancel/close/brackets round trip with terminal field names; status mapping
  (`TRIGGERED↔PENDING`); `preview` returns `{ok:false,reason}` on insufficient funds; `summary` has every terminal key
  incl. `stats.*`; `chart?keys=` filters by key; duplicate `client_id` → 409.
- `alerts.test.ts`: create validation per `kind` (price needs numeric `value`, line needs `t1,t1…`), numeric ids,
  pause/resume, delete, isolation, `channels` whitelist, `GET /alerts/events`, `GET /alerts/channels`.
- `journal.test.ts`: `/api/paper/journal` returns `[]` or the mapped audit rows without leaking other users.
- WS push test: a fill on the market feed produces exactly one `{"type":"paper",…}` to the owner only.

### Phase 3 — screener, options, research, strategy tester / script library

**Files to create/change**
- `terminal/http/screener.routes.ts` + `application/screener.ts` (quote filters over `tickersFor`, technical
  rules over cached `market_candles` for the 26 NSE symbols, `WARM` state object).
- `terminal/http/options.routes.ts` → 404 stubs **unless** derivatives land; otherwise hide the panel.
- `terminal/http/research.routes.ts` + `events.routes.ts` (news/calendar mapping).
- `web/js/app/panels/index.js` — re-enable `heatmap`, `depth`, `broker`, `options` only when their endpoints exist.
- Universe data: `elysia-backend/src/modules/terminal/infrastructure/universes/*.json` (static NSE lists for the
  symbols we actually support) + `universe.routes.ts`.
- Strategy tester/script library: **already covered** by Phase 1 docs storage (`kind='strategy'/'script'`);
  Phase 3 only adds `/library/*` sharing semantics (public/protected) if not done in Phase 1.

**Drizzle**: no new tables expected (reuse `terminal_docs` for `strategy/script/settings`); add a
`(user_id, kind, visibility)` index only if `/library/scripts` is slow.

**Tests**: `screener.test.ts` (filter + rule evaluation, `warm` state), `research.test.ts` (NSE-only guard,
nulls render as `—`), `events.test.ts` (article mapping, empty shape for indices), `universe.test.ts`
(404 unknown name, member `key` resolves through `instruments/get`).

**Definition of done (all phases)**: `bun test` green in `elysia-backend`, `bun run typecheck` green,
terminal app loads at `/terminal/` with a signed-in session, chart loads history + live ticks, watchlists persist,
paper trading round-trips, and no request from `web/js` hits an unimplemented path.

---

## 10-line summary

1. Inventory found **~60 REST endpoints + 1 WebSocket (`/ws`)** used by `web/js`; all REST goes through `api()` in `js/app/api.js` except one raw `<img src="/api/logo/…">`.
2. New adapter module `elysia-backend/src/modules/terminal/` mounted at **`/api/v1/terminal`**, guarded by our existing `requireActiveUser`, error shape remapped to FastAPI's `{detail}`.
3. Key bridge: serve our `EXCH:symbol` keys verbatim, alias our **`FOREX` → `FX`** (terminal `feed.js` needs it for 24×7 bucketing), map types `NSE+index→INDEX / NSE→EQ / BINANCE→CRYPTO / FOREX→FOREX`.
4. Timeframes: only `1m,5m,15m,30m,1h(1H),4h(4H),1d(1D),1w(1W),1M` exist on both sides; seconds and 2m/3m/10m/20m/45m/2H…12M must 400 (terminal degrades for non-BINANCE seconds).
5. **DIRECT**: `/docs/*` CRUD + `/library/*` → one new generic JSON table `terminal_docs` (+ `terminal_doc_versions`), migration `0018`.
6. **PARTIAL**: instruments search/get, history (tf + seconds→ms + range paging), quote (group by exchange, ≤100/req), auth/me, profile, paper trading (account bootstrap, order-type/status maps, preview/brackets/stats/round-trips added to `paper-trading`).
7. **MISSING**: alerts (new `alerts` module, bigint ids because `alerts.js` does `+id`), broker/live/data-source/oanda/options (stub 403/404 + hide panels), logo (local SVG generator), universe/presets/heatmap/research/events (stub now, Phase 3).
8. URL change is minimal: one line in `api()` (`path = '/api/v1/terminal' + path`), one WS path, one `logo` src, and `s|/static/|/terminal/|` across `index.html`/`main.js`/`calendar.js`; nginx `location /api/` and the Vite `/api` proxy already cover API+WS, and `/terminal/index.html` is served as a static file.
9. Auth: terminal's own login screen is bypassed by patching `main.js` boot to redirect to our `/login`; everything else uses our Better Auth session cookie unchanged.
10. Phases: **P1** vendor + market data + docs (migrations `0018`, tests `auth/docs/market/logo/ws`), **P2** paper + alerts + journal (migration `0019`, tests `paper/alerts/journal/ws-push`), **P3** screener/options/research/events/universe (no new tables; panel re-enablement + tests).
