# ADR-013: Paper-trading backtest execution model

**Date:** 2026-12-09
**Status:** Accepted

## Context

The backtest engine (#221) replays closed candles through the strategy
evaluator (#223) and a virtual spot portfolio. The requirements fix the broad
shape (spot/long-only, market and limit fills, fees, slippage, deterministic
results) but not the exact timing, position sizing or metric formulas. Without
those pinned, two implementations can both look correct and disagree, and a run
could not be reconciled against its ledger.

## Decision

The engine is the pure function `runPaperBacktest` in
`apps/api/src/paper-trading/backtest.ts`. It takes a validated strategy, one
candle series per pinned asset, and the run assumptions
(`startingBalance`, `feeBps`, `slippageBps`). It performs no I/O and reads no
clock or randomness.

### Fill timing

- A signal is evaluated on the **close** of candle `i` and creates an order
  intent decided by that candle (`decidedCandle`).
- A **market** order fills at the **open of the next available candle** (`i+1`)
  for that asset. If the next candle is after a gap, it fills at the first
  candle that exists; no price is invented for the missing slots.
- Market fills carry adverse slippage: buy at `open * (1 + slippage)`, sell at
  `open * (1 - slippage)`, with `slippage = slippageBps / 10_000`. A
  non-positive or non-finite execution price is rejected instead of producing
  an infinite quantity.
- A **limit** order fills on any candle whose range reaches the limit: a buy
  when `low <= limit`, a sell when `high >= limit`. It fills **at the limit
  price**, with no slippage and no partial fills, even if the open gapped
  through the limit (`limitFillPrice`). Strategy signals do not emit limits in
  this MVP; the helper is what the live/limit path (#219) will reuse.
- Fees are `notional * feeBps / 10_000` per fill, charged in the quote currency
  on both sides.

### Position sizing and bounds

- Each entry may spend at most `allocation = startingBalance / assets.length`
  and never more than the cash on hand: `spend = min(allocation, cash)`.
- Buy quantity is `spend / (price * (1 + feeRate))`, so notional plus fee never
  exceeds `spend`.
- Long-only: a sell closes the whole position and only for an asset already
  held. There is no shorting, borrowing, margin or derivatives; the portfolio
  can never hold a negative quantity and cash is clamped to zero against float
  residue (the database `CHECK (cash >= 0)`).

### Metrics

| Metric       | Formula                                                                     |
| ------------ | --------------------------------------------------------------------------- |
| Net return   | `finalEquity / startingBalance - 1`                                         |
| Max drawdown | `max over t of (peak_t - equity_t) / peak_t`, `peak_t = max equity up to t` |
| Win rate     | profitable closed trades / closed trades (`0` when none)                    |
| Trade count  | number of sells (each closes one position)                                  |
| Fees total   | sum of every fill fee                                                       |

`equity_t = cash + Σ quantity_asset * lastClose_asset` at each timeline
timestamp, after that timestamp's fills. An open position at the end is
marked to market (counted in equity) but is not a closed trade. A pending
intent on the final candle has no next candle and therefore no order or fill.

### Determinism

Assets are processed in `definition.assets` order, the timeline is the sorted
union of candle timestamps, and order ids are a sequential counter. Asset
symbols are canonicalised to uppercase (the producer's form), so `btc` and
`BTC` name the same asset and a pin list containing both is rejected as
duplicate. The same candles and assumptions always produce identical orders,
fills, cash, holdings and metrics.

## Alternatives Considered

| Option                                 | Pros                  | Cons                                                 | Why Rejected                                       |
| -------------------------------------- | --------------------- | ---------------------------------------------------- | -------------------------------------------------- |
| Fill at the signal candle close        | Simpler loop          | Uses the price that produced the signal              | Lookahead; the spec requires next-candle execution |
| All-in per asset                       | More capital deployed | One asset starves the rest in a multi-asset strategy | Equal allocation keeps assets independent          |
| Best-price limit fill (open if better) | Closer to exchanges   | Extra branch, harder to reconcile                    | The spec says fill at the limit; revisit for live  |
| Integer minor units for cash           | Exact accounting      | Conversion everywhere, NUMERIC in the DB anyhow      | Float with a clamp is enough for the MVP           |

## Consequences

- Gaps and stale series are surfaced on the result (`gaps`, `staleAssets`);
  the engine never fabricates a price. A caller that wants to refuse a run with
  gaps or stale input decides that at the API boundary (#226).
- Orders are only materialised once filled, so the persisted ledger (#226)
  stores filled orders and their single fill; there is nothing to cancel.
- The equity curve is one point per union timestamp, so assets with different
  gaps share a single deterministic timeline.
- Position sizing is a single fixed allocation; richer sizing is a later
  strategy feature, not an engine detail.

## References

- Issue #221, epic #217
- `docs/spec/paper-trading-mvp.md`
- ADR-012 (indicator and rule contracts)
- `apps/api/src/paper-trading/backtest.ts`
