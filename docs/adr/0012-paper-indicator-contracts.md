# ADR-012: Paper-trading indicator formulas, warm-up and versioning

**Date:** 2026-12-09
**Status:** Accepted

## Context

Paper-trading strategies (#223) reference indicators by id and output, and
the definition is persisted as JSON in `paper_strategy_versions.definition`.
Backtests must be reproducible for the same candles and version, so the
formulas, edge cases and warm-up behavior have to be fixed, documented and
versioned rather than left to an implementation detail. No indicator library
is installed in the monorepo, and the Python app has no implementation to
align with.

## Decision

Indicators are computed by pure functions in
`apps/api/src/paper-trading/indicators.ts` over closed candles, in order.
Each output is a series aligned to the candle index; a value is `null`
during warm-up.

| Indicator | Params | Outputs | Formula | First value at |
|---|---|---|---|---|
| SMA | `period` 1–500 | `value` | Mean of the last `period` closes | index `period-1` |
| EMA | `period` 1–500 | `value` | `alpha = 2/(period+1)`; seeded with the SMA of the first window, then `prev + alpha*(x-prev)` | index `period-1` |
| RSI | `period` 2–500 | `value` | Wilder smoothing: seed from the first `period` changes, then `(prev*(period-1) + current)/period` | index `period` |
| MACD | `fast`, `slow`, `signal` 1–500, `fast < slow` | `macd`, `signal`, `histogram` | `EMA(fast) - EMA(slow)`; signal is the EMA of the defined MACD values; histogram is `macd - signal` | when both EMAs and the signal exist |
| BB | `period` 2–500, `stdDev` 0.1–10 | `upper`, `middle`, `lower` | `SMA ± stdDev * population stddev` (divisor `period`) | index `period-1` |
| VOLUME | none | `value` | Candle volume | index `0` |

RSI edges: `avgLoss = 0` yields `100` (or `50` when both averages are zero);
`avgGain = 0` with losses yields `0`.

Rules resolve operands per candle: an indicator output, a candle price field
(`open`/`high`/`low`/`close`) or a constant. `gt`/`lt` are strict; a `null`
operand makes the condition false. `crossAbove` is `left > right` now with
`left <= right` on the previous candle; `crossBelow` mirrors it. A cross also
requires both operands to be defined on the previous candle, so warm-up can
never produce a signal. Groups evaluate `and`/`or` recursively.

Limits (`PAPER_STRATEGY_LIMITS`): 10 assets, 16 indicators, 32 conditions
across entry and exit, depth 4.

Versioning: `INDICATOR_SET_VERSION` (`indicators-v1`) is stored with each
strategy version. Any formula, edge-case or warm-up change requires a new
version. Because runs pin `strategy_version_id`, replaying an old run with a
different formula set would be wrong; a future engine must dispatch on the
stored version instead of overwriting `v1` (not implemented yet).

## Alternatives Considered

| Option | Pros | Cons | Why Rejected |
|---|---|---|---|
| External TA library | Ready-made indicators | New dependency, opaque warm-up/edge cases, version drift | The formulas are small; owning them keeps replay deterministic |
| Streaming per-candle evaluator | Natural no-lookahead proof | Duplicate state machine, harder to test against fixtures | Series computation is causal already; prefix-vs-full tests prove it |
| String operands (`"SMA_20"`) | Smaller contract | Typos, no output typing, harder field errors | Structured operands validate references exactly |

## Consequences

- Indicators are recomputed per evaluation; fine at candle counts of this MVP,
  and cacheable later by `(definition, candle prefix)`.
- Changing a formula is a versioned event, not a patch: old versions must
  stay runnable for existing runs.
- Gap/stale handling is not decided here: `PaperCandleSeries` already marks
  both (#230), and the backtest runner (#221) must refuse or surface them
  before evaluating.

## References

- Issue #223, epic #217
- `docs/spec/paper-trading-mvp.md`
- `packages/shared/src/paper-strategy.ts`
- `apps/api/src/paper-trading/indicators.ts`
