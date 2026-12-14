# ADR-0015: Strategy kinds (signal / DCA / GRID) inside the existing paper engine

**Date:** 2026-12-12
**Status:** Accepted

## Context

Paper strategies had a single shape: entry/exit rule groups -> market buy-all / sell-all, one position per asset. Exercising GRID/DCA automation required importing OpenTrader wholesale, whose backtester is weaker (close-only fills, no fees/slippage, DCA untestable in backtest) and whose runtime is entangled with Prisma/CCXT/Node 22.

## Decision

- Add a `kind` discriminator (`"signal" | "dca" | "grid"`); absent means `"signal"` so stored versions keep validating (live revalidates every tick).
- New behaviour lives in planners inside the existing deterministic `runPaperBacktest`: positions become lots, pendings become per-asset lists. Signal without the new fields is unchanged.
- TP/SL and DCA exits: touch (high/low) decided at candle close, executed as market at next open; SL wins ties. GRID TP and DCA safety orders are resting limits filled at touch on the limit price (existing `limitFillPrice`).
- DCA take-profit is aggregated on the lot VWAP; GRID optionally seeds with a real `market_buy` (`initialPosition`), never a fictitious filled rung.
- No migration in v1: resting limits live in replay memory, only fills persist. Live idempotency keys append the lot/level label.

## Alternatives Considered

| Option                              | Pros                     | Cons                                                                                             | Why Rejected                                                    |
| ----------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| Import OpenTrader engine/runtime    | GRID/DCA templates ready | Close-only fills, zero fees, DCA rejected by its MemoryStore, Prisma/tRPC/CCXT coupling, Node 22 | Regressions on the correctness properties ADR-0012/13/14 pinned |
| Separate execution modules per kind | Isolation                | Duplicated timeline/ledger/lease machinery                                                       | Planners reuse the proven replay path                           |

## Consequences

Easier: new kinds plug into versions/runs/ledger/web shell unchanged. Harder: precedence per candle must stay pinned by tests. Risk: touch semantics become part of the persisted contract; changing them needs a version bump.

## References

- ADR-0013 (execution model), ADR-0014 (live runner), `docs/spec/paper-trading-mvp.md`
- OpenTrader pure GRID math: see `docs/third-party/opentrader.md`
