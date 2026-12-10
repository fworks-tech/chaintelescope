# ADR-0014: Restart-safe live paper runner

**Date:** 2026-12-10
**Status:** Accepted

## Context

The live paper simulation (#219) must evaluate strategies on current market
data with the same deterministic engine as backtests (#221, ADR-0013), survive
process restarts, never duplicate an order when an event is reprocessed, and
never fabricate fills from missing or stale data. Two processes (rolling
deploy, competing workers) may poll the same run at once.

## Decision

### Replay from the checkpoint, reconcile the ledger

Each successful tick appends newly closed candles to the candle history kept
in the latest `paper_checkpoints` row and replays the pure engine
(`runPaperBacktest` with `evaluateFrom`) over the full history. The engine is
causal (ADR-0012/0013), so the already-processed prefix cannot change when
only newer candles are appended; replay therefore produces the same orders,
fills, cash and holdings as an incremental engine would. The result is then
reconciled into the ledger inside one transaction:

- orders are placed with the deterministic idempotency key
  `live:<asset>:<side>:<decidedCandle>` — a replay returns the existing order;
- fills are unique per order and must match the order quantity or the whole
  transaction rolls back (ledger divergence is surfaced, never overwritten);
- cash, holdings, metrics and the next checkpoint are overwritten from the
  replayed result, so the ledger always equals the engine's view of history.

Candles at or before the checkpoint's per-asset cursor are ignored on merge:
closed-candle history is immutable once processed. `evaluateFrom` is the
first candle start at or after run creation; seed candles fetched at the
first tick only warm up indicators — no signal, order or equity point exists
before it. The seed tick requires complete coverage from the start of the
requested warmup window: a series that begins later is truncated history
(the provider sampled late, or the asset has no such history), and the tick
pauses with `stale_market_data` instead of warming recursive indicators on
a beginning later ticks will never re-fetch. Each tick commits only the
common prefix across assets (up to the oldest per-asset latest candle):
candles beyond the frontier stay in the checkpoint unreplayed, because a
late candle for one asset changes the cash sequence — and therefore the
quantity — of fills the other asset already persisted past that point.

Shortcut: the checkpoint stores every candle since inception (1h candles are
~9k rows/asset/year in JSONB, acceptable for the private MVP). When a run's
history outgrows that, persist candles in their own table or checkpoint
indicator state instead — the replay/reconciliation protocol does not change.

### Exclusive worker claim with a lease

`paper_runs` gains `claim_owner` / `claim_expires_at` (migration 0012). A
worker claims a `running` live run with a single conditional UPDATE
(claim free or expired), which PostgreSQL serializes: exactly one competing
worker wins and the others skip the run. The claim is released after the
tick; a dead worker's claim expires with the lease so any replacement resumes
the run from the checkpoint. The tick re-checks status and claim under a row
lock inside the persistence transaction, so a user pause/stop during a fetch
discards the tick instead of writing through it.

### Pauses, never synthetic fills

- Provider failure (including a fetch range the provider cannot cover):
  `running -> paused` with `failure_reason = market_data_unavailable`.
- Stale data (latest candle more than one interval behind schedule) or a
  missing closed slot at/after `evaluateFrom`: `running -> paused` with
  `failure_reason = stale_market_data`. The checkpoint does not advance, so
  resuming re-fetches the same range; a candle that later arrives is
  processed then, and a permanently missing slot keeps the pause visible.
- User pause/resume/stop use the existing state machine (`paused` is
  live-only at the repository boundary). Resume clears `failure_reason`.

### No trading surface

The runner consumes the same read-only public market-data interface as
backtests (`KrakenPaperMarketData`: public OHLC + asset-pair endpoints and
the CoinGecko ranking). It holds no exchange credential, signs nothing and
calls no private endpoint. A guard test scans the paper-trading sources for
private/trading endpoints and credential material.

## Alternatives Considered

| Option | Pros | Cons | Why Rejected |
| ------ | ---- | ---- | ------------ |
| Incremental engine with indicator state in checkpoint | O(1) per candle | Duplicates every formula's state (EMA/RSI recursion) and can silently diverge from the backtest engine | Replay reuses the one proven engine; ledger reconciliation is the safety net incremental state lacks |
| Process-wide lock / single replica assumption | No schema change | Breaks under rolling deploy and competing workers, which the acceptance criteria require | DB lease claim is one conditional UPDATE |
| Continue trading through gaps like backtests | More fills | Violates "missing/stale pauses without synthetic fills" for live | Pause and surface; backtest gap semantics stay historical-only |

## Consequences

- Restart, duplicate delivery and competing workers converge to the same
  ledger; tests replay, duplicate and race ticks directly.
- Tick cost grows with run age (full replay); bounded today by the 720-candle
  provider window for seeding and by MVP lifetimes.
- A live run paused by stale data stays paused until resumed — deliberate:
  resuming is the owner's acknowledgement, and the next tick re-checks the
  same range before trading again.
