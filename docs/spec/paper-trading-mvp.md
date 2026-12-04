# Spec: Paper Trading MVP

## Problem

ChainTelescope has market visibility but no safe way for an authenticated user to
express a trading strategy, test it on historical data, or observe it running
against current market data. Users need a simulation-only workspace to evaluate
their own rules with virtual funds before making any real-world decisions.

## Proposed Solution

Add an authenticated paper-trading product for the top 10 crypto assets by
market capitalization. Users create strategies through a visual indicator and
rule builder, run historical backtests, and start/stop live paper simulations.
Both modes use the same deterministic strategy evaluator and simulated order
ledger. Results are private to the owning user and shown in exchange-style
strategy, order, portfolio, and performance dashboards.

The top-10 asset list is captured and stored per run so results are reproducible.
Backtests using a present-day ranking must disclose survivorship bias; historical
rank membership is not promised in this MVP. The initial indicators are SMA,
EMA, RSI, MACD, Bollinger Bands, and volume. The MVP supports spot/long-only
trading and simulated market and limit orders; no leverage, shorting, or
derivatives.

Virtual starting balance is user-configurable, denominated in USDT. Initial
assumptions are a 0.40% fee per fill and 0.10% adverse slippage on market fills;
both are editable, disclosed, and pinned to each run. These generic prototype
assumptions do not reproduce any user's exchange fee tier.

## Out of Scope

- Sending, signing, or routing real orders to an exchange.
- Deposits, withdrawals, custody, wallets, or real-money balances.
- Leverage, margin, short selling, derivatives, and multi-currency settlement.
- User-authored code, arbitrary scripts, or AI-generated trading instructions.
- A guarantee of performance, investment advice, or claims that simulated
  results predict future returns.
- Historical reconstruction of the changing top-10 membership unless the
  discovery issue confirms a reliable, licensed data source.

## Requirements

### User and strategy management

- Only authenticated users can access paper-trading resources.
- Users can create, view, update, and delete their own strategies; one user
  cannot read or mutate another user's strategies or runs.
- A strategy has a name, description, selected assets, candle interval,
  indicator parameters, entry rules, exit rules, and enabled/disabled state.
- The visual builder supports validated indicator parameters, comparisons,
  cross-above/cross-below conditions, and explicit AND/OR groups. It does not
  accept executable code.
- The initial supported indicators are SMA, EMA, RSI, MACD, Bollinger Bands,
  and volume. Their parameters, formulas, and warm-up behavior are versioned
  and validated.

### Backtest

- An authenticated user can run a saved strategy over a selected historical
  date range and candle interval, with a configurable virtual starting balance.
- The run stores a snapshot of its assets, strategy version, data source,
  interval, fee/slippage assumptions, and date range.
- The report includes equity curve, net return, drawdown, completed trades,
  win rate, fees, and an order/fill ledger. Metrics must define their formula.
- Evaluation is deterministic for the same candles, strategy version, and
  execution assumptions.
- A candle may only use information available at its evaluation time. Missing
  or stale candles are surfaced, not silently fabricated.

### Live paper simulation

- A user can start, pause/resume, and stop a simulation using the same strategy
  evaluator and order ledger as backtests.
- Current market data can trigger simulated orders only; the system has no
  exchange trading credentials or real-order route.
- Reprocessing a market event cannot duplicate an order or fill.
- Feed outages or stale data are visible and pause execution rather than
  producing fills from invented prices.
- The dashboard shows virtual cash, holdings, equity/P&L, active orders, fills,
  and the last successful market-data time.

### Safety and transparency

- All simulation and order surfaces are visibly labelled “paper” or
  “simulated”; no control implies a real order was submitted.
- Ownership checks are enforced at the API/repository boundary, not only in UI.
- Order validation prevents negative quantities, invalid prices, overspending,
  and unsupported assets.
- Results disclose data source, fees, slippage, interval, date range, and
  present-day Top-10 survivorship limitations.

## Dependencies and Constraints

- Existing Hapi/Joi auth and user identity, PostgreSQL/Kysely repositories,
  shared TypeScript contracts, React/MUI, and Recharts.
- A reliable historical OHLCV source and a current market-data source for the
  top-10 assets; existing market endpoints expose price series, not a complete
  persisted OHLCV simulation contract.
- A documented source and refresh policy for ranking the top 10 by market cap,
  including provider terms/rate limits and unavailable assets.
- New persistence for strategy versions, backtest runs, virtual portfolios,
  orders, fills, and live simulation checkpoints.
- Scheduler/worker lifecycle, idempotency, stale-data handling, and safe
  shutdown for live simulations.
- No dependencies on real exchange trading APIs or secrets.

## Acceptance Criteria

- [ ] An unauthenticated request cannot access strategy, portfolio, order, or
      simulation data.
- [ ] Two users can create strategies with the same name without seeing or
      modifying each other's data.
- [ ] A user can configure supported indicators and entry/exit conditions
      through the UI, save the strategy, and reload it without changing its rules.
- [ ] A backtest can be repeated against the same immutable input snapshot and
      produces identical orders, fills, cash, holdings, and metrics.
- [ ] Tests prove that the strategy engine never reads future candle data.
- [ ] A live paper simulation can be started, paused/resumed, and stopped; its
      ledger remains consistent after process restart and duplicate input events.
- [ ] Simulated market/limit orders obey the documented fill, fee, slippage,
      cash, and quantity rules.
- [ ] Dashboards display strategy status, virtual portfolio, equity curve,
      orders/fills, and the run assumptions on desktop and mobile layouts.
- [ ] Automated tests and code-level checks prove no route or worker sends real
      exchange orders.
- [ ] API contracts, generated OpenAPI, migration round-trips, and docs checks
      pass in CI.

## Testing Strategy

- **Unit:** indicator calculations; rule validation/evaluation; candle boundary
  and no-lookahead behavior; deterministic fill model; fee/slippage arithmetic;
  portfolio accounting; idempotency keys; metrics and edge cases.
- **Provider contract:** OHLCV ordering, gaps, stale data, rate limits, partial
  responses, and provider outages using recorded fixtures.
- **Integration:** migrations up/down; authenticated CRUD and ownership
  isolation; backtest persistence; live simulation checkpoint/restart; duplicate
  event delivery; order/ledger consistency.
- **UI:** accessible strategy builder validation; save/edit; backtest run and
  report; live simulation controls; loading/empty/error/stale-data states.
- **End-to-end:** one authenticated user creates a strategy, runs a backtest,
  starts a paper simulation, sees simulated fills and dashboard updates, and
  verifies no real trading integration is invoked.
- No tests call a real exchange trading endpoint; external market-data tests use
  deterministic fixtures or explicitly isolated read-only endpoints.

## Delivery Order

1. Resolve data-provider, Top-10 membership, indicator, and fill-model questions.
2. Define shared domain contracts and persist user-owned strategies and runs.
3. Implement and prove the deterministic indicator/rule and backtest engine.
4. Expose authenticated strategy/backtest APIs and build the strategy UI.
5. Add the live paper runner, restart-safe order ledger, and UI controls.
6. Deliver dashboards, end-to-end coverage, security checks, and documentation.

## Open Questions

- The initial data-provider choice is limited to the private prototype. Before
  multi-user access, confirm a provider/license that allows user access,
  retention, and display of market data and derived results.
- Strategy cloning, sharing, and export remain out of initial scope; strategies
  are private by default.

## Discovery Findings — 2026-12-04

The existing Node market providers serve price series, not the persisted OHLCV
contract required by simulations. Their current behavior is not sufficient to
reuse as a backtest or live-fill source.

| Candidate                     | Relevant capability                                                                                                                | Constraint / disposition                                                                                                                                                                                                                                                          |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Binance Spot public API       | True OHLCV klines; official REST docs cap each request at 1,000 candles.                                                           | Personal-demo suitability and storage rights still need terms review. Do not select for shared or commercial use without authorization.                                                                                                                                           |
| Coinbase Exchange public API  | OHLCV candles at documented intervals; up to 300 candles per request, and intervals without trades may be absent.                  | Terms allow personal/research use but prohibit end-user applications and redistribution/display without prior express written consent. Potentially suitable only for a strictly private self-use prototype; not for the multi-user product.                                       |
| Kraken Spot public API        | True OHLCV. REST provides at most 720 completed candles plus the current candle; downloadable OHLCVT files provide deeper history. | Selected for the private self-use prototype: Kraken's API guide requires prior permission for certain uses, including non-personal commercial use. REST supports about 30 days at 1h or 720 days at 1d; exclude the still-forming candle. Not approved for shared/commercial use. |
| OKX public API / downloads    | Public market data and historical data are available.                                                                              | Historical-data terms limit use to personal use and define commercial use to include redistribution or sublicensing data to end users. Potentially suitable only for a strictly private self-use prototype; not for the multi-user product.                                       |
| CoinGecko API                 | Market-cap ranking and broad market coverage; market-chart responses provide price, market-cap and volume series.                  | Selected for current market-cap ranking only in the private prototype, with attribution. Market-chart is not exchange OHLCV. Use only while private; review current terms before broader use.                                                                                     |
| CoinPaprika / CoinDesk Data   | Potentially useful ranking, price and historical-data APIs.                                                                        | Published free tiers are limited to personal/non-commercial use or shallow history. Consider only for a private prototype after checking each plan's precise limits and terms.                                                                                                    |
| Coinbase market-data endpoint | Existing code maps assets to USD products.                                                                                         | It does not resolve the data-rights restriction above and is not an approved source for this product.                                                                                                                                                                             |

### Private prototype boundary and provisional recommendations

- The owner has clarified that the initial demo is for their own use only.
  Treat this as a local/private prototype: do not expose it to other users,
  distribute market data, or describe this as approval for the planned
  multi-user product. Recheck provider terms before any broader deployment.
- For the private prototype, use Kraken public Spot OHLC candles for execution
  prices and CoinGecko Demo for current market-cap ranking, with attribution and
  private access only. Use Kraken as the only price venue within a run.
- Define the universe by cutting the CoinGecko ranking at the first ten
  entries, then exclude the USDT quote asset and any asset without an online
  USDT-quoted Kraken spot market. Do not convert USD-only pairs to USDT and do
  not backfill from lower ranks; the resulting universe may contain fewer than
  ten assets. Do not exclude stablecoins or wrapped/pegged assets solely by
  category. Persist the raw ranking, timestamp, exclusions and selected
  venue/product for every run.
- Start with closed 1-hour candles for up to 30 days and 1-day candles for up
  to 720 days using Kraken REST, subject to actual asset-pair coverage. Kraken
  REST only serves the most recent 720 completed candles per interval, so a
  requested range outside that recency window is unavailable and must be
  reported as such, never filled in. Longer history requires a separate
  decision about the downloadable OHLCVT files.
- Evaluate signals only after a candle closes. Market orders fill at the next
  candle open with 0.10% adverse slippage. A limit order may fill on a later
  candle only if its OHLC range reaches the limit; fill at the limit price
  without slippage. Apply a 0.40% fee to each fill. Keep all assumptions
  editable and versioned per run. These are generic approximations, not
  account-specific Kraken rates. Missing candles remain explicit gaps and never
  generate synthetic prices.
- The accepted initial simulation model is spot-only and long-only: buy using
  virtual USDT and sell only quantities already held. No opening short
  positions, borrowing, margin, or derivatives. Bot runtime and trade frequency
  are separate from position direction.
- The initial indicator set is SMA, EMA, RSI, MACD, Bollinger Bands, and
  volume; the rules task defines exact formulas, parameters and warm-up behavior.
- Define net return as ending equity divided by starting balance minus one;
  maximum drawdown as the largest peak-to-trough decline in marked-to-market
  equity; and win rate as profitable closed trades divided by all closed trades.
  Include fees in realized and unrealized equity accounting.

### Remaining discovery questions

- The planned authenticated multi-user product still needs a source whose terms
  permit end-user access, retention and display of market data/derived results.
  Do not carry the personal-demo provider choice into that product without
  reviewing the applicable terms or obtaining permission.

The live coverage check on 2026-12-04 fetched CoinGecko's current first ten by
market cap and Kraken's online tradable pairs. That snapshot contained BTC, ETH,
USDT, USDC, BNB, XRP, SOL, FIGR_HELOC, TRX, and ZEC. After excluding USDT and
assets without an online Kraken USDT spot pair, six qualified: BTC, ETH, USDC,
BNB, XRP, and SOL. This is illustrative, not a fixed asset list; ranking and
pair availability must be captured at each run.

### References

- [Binance Spot REST market-data endpoints](https://developers.binance.com/en/docs/catalog/core-trading-spot-trading/api/rest-api/market)
- [Coinbase Exchange candle endpoint](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-candles)
- [Coinbase Market Data Terms of Use](https://www.coinbase.com/legal/market_data)
- [Kraken historical-data guide](https://docs.kraken.com/exchange/guides/general/historical-data)
- [Kraken API usage notice](https://docs-legacy.kraken.com/api/docs/guides/global-intro/)
- [Kraken tradable asset pairs](https://docs.kraken.com/api/docs/rest-api/get-tradable-asset-pairs)
- [OKX historical-data terms](https://www.okx.com/help/historicaldata-terms-and-conditions)
- [CoinGecko coins market-cap ranking](https://docs.coingecko.com/reference/coins-markets)
- [CoinGecko market-chart endpoint](https://docs.coingecko.com/reference/coins-id-market-chart)
- [CoinGecko API plans and licensing](https://www.coingecko.com/en/api/pricing)
- [CoinGecko commercial-vs-custom license FAQ](https://support.coingecko.com/articles/1043089972-what-are-the-differences-between-commercial-and-custom-licenses)
- [CoinPaprika API plans](https://docs.coinpaprika.com/api-plans)
