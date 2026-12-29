# Backend architecture

The `backend/` service: a Hono + Bun modular monolith with PostgreSQL as the source of truth.
See [backend/README.md](../backend/README.md) for endpoints and rules.

## System overview

```mermaid
flowchart TB
  APP["📱 Expo app<br/>iOS · Android · Web"]

  subgraph PROC["⚙️ API process · Bun.serve :4001 · src/index.ts"]
    direction TB
    MW["Hono middleware<br/>metrics · requestId · logger · secureHeaders · CORS"]
    IDENTITY["🔐 identity<br/>Better Auth · phone OTP · account deletion"]
    GUARD{{"requireActiveUser<br/>signed in + phone verified"}}

    subgraph MODS["Protected domain modules · src/modules/*"]
      PROFILES["👤 profiles<br/>profile · preferences"]
      MARKET["📈 market<br/>REST · live WS hub · catalog sync"]
      STRATS["🧩 strategies<br/>immutable versions"]
      PORTF["💼 portfolio<br/>real holdings"]
      AI["🤖 ai<br/>tool-using assistant · SSE"]
      BT["🧪 backtesting<br/>strategy → Pine"]
      PAPER["📝 paper-trading<br/>orders · positions · ledger"]
      NEWS["📰 news<br/>stored articles · full-text search"]
      COMM["💬 community<br/>posts · comments · follows"]
    end
  end

  subgraph BG["⏱️ Background work · in the API, or a separate jobs worker"]
    direction LR
    RUNNER["JobRunner<br/>background_jobs queue<br/>SKIP LOCKED · leases · retries"]
    ENGINE["Paper engine<br/>live fills · 15 s sweep"]
    SCHED["News scheduler<br/>one news.poll chain per source"]
    SANDBOX["🛡️ Sandbox<br/>bwrap + prlimit · no network<br/>Resin Pine engine"]
  end

  PG[("🐘 PostgreSQL · source of truth<br/>Drizzle ORM · migrations in drizzle/")]

  subgraph EXT["🌐 External services"]
    direction LR
    BINANCE["Binance public data<br/>REST + one shared stream"]
    CFAI["Cloudflare Workers AI<br/>gpt-oss-120b + fallbacks"]
    FEEDS["News sources<br/>cryptocurrency.cv · RSS · CryptoPanic"]
    OAUTH["Google · Apple sign-in"]
    SMS["SMS sender<br/>console adapter for now"]
  end

  PROM["📊 Prometheus"]

  %% Request path
  APP -->|"HTTPS · REST · SSE · WebSocket"| MW
  MW --> IDENTITY
  MW --> GUARD
  IDENTITY -.->|"session check"| GUARD
  GUARD --> MODS

  %% Upstreams
  IDENTITY --> OAUTH
  IDENTITY --> SMS
  MARKET <-->|"tickers · candles"| BINANCE
  AI -->|"chat + tool calls"| CFAI

  %% Background work
  BT -->|"queue backtesting.run"| RUNNER
  ENGINE -->|"subscribes to ticks via hub"| MARKET
  ENGINE -->|"closed candle → paper.strategy.evaluate"| RUNNER
  SCHED -->|"queue news.poll"| RUNNER
  RUNNER -->|"run Pine scripts"| SANDBOX
  RUNNER -->|"news.poll"| FEEDS

  %% Storage and metrics
  IDENTITY ==> PG
  MODS ==> PG
  RUNNER ==> PG
  ENGINE ==> PG
  PROM -->|"scrapes :9464/metrics"| PROC

  classDef client fill:#e0f2fe,stroke:#0284c7,color:#0c4a6e
  classDef infra fill:#f1f5f9,stroke:#64748b,color:#0f172a
  classDef auth fill:#fef3c7,stroke:#d97706,color:#78350f
  classDef module fill:#ede9fe,stroke:#7c3aed,color:#3b0764
  classDef worker fill:#dcfce7,stroke:#16a34a,color:#14532d
  classDef secure fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
  classDef store fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
  classDef external fill:#fafafa,stroke:#a3a3a3,color:#262626,stroke-dasharray:4 3

  class APP client
  class MW,PROM infra
  class IDENTITY,GUARD auth
  class PROFILES,MARKET,STRATS,PORTF,AI,BT,PAPER,NEWS,COMM module
  class RUNNER,ENGINE,SCHED worker
  class SANDBOX secure
  class PG store
  class BINANCE,CFAI,FEEDS,OAUTH,SMS external
```

## Module dependencies

Wired in `src/composition.ts`. Every module except identity also receives `identity.requireActiveUser`.

```mermaid
flowchart LR
  AI["🤖 ai"]
  PAPER["📝 paper-trading"]
  BT["🧪 backtesting"]
  STRATS["🧩 strategies"]
  PORTF["💼 portfolio"]
  PROFILES["👤 profiles"]
  COMM["💬 community"]
  MARKET["📈 market"]

  AI --> PROFILES
  AI --> PORTF
  AI --> STRATS
  AI --> MARKET
  PAPER -->|"signals + job queue"| BT
  PAPER -->|"quotes + live hub"| MARKET
  BT --> STRATS
  BT -->|"candles"| MARKET
  STRATS -->|"instrument is active?"| MARKET
  PORTF -->|"prices"| MARKET
  COMM -->|"instrument lookup"| MARKET

  classDef module fill:#ede9fe,stroke:#7c3aed,color:#3b0764
  classDef core fill:#dbeafe,stroke:#2563eb,color:#1e3a8a,stroke-width:2px
  class AI,PAPER,BT,STRATS,PORTF,PROFILES,COMM module
  class MARKET core
```

`news` and `identity` depend on no other module.
