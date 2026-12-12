# ADR-0016: Keep native numbers in the paper engine, exact NUMERIC at rest

**Date:** 2026-12-12
**Status:** Accepted

## Context

OpenTrader uses Big.js in its GRID/currency tools but plain floats elsewhere (and never applies its filters in the executors). ChainTelescope computes in IEEE-754 doubles and persists to Postgres `NUMERIC` (exact), comparing quantities in SQL. Kraken candles already arrive as JSON numbers, so decimal-arbitrary-precision arithmetic cannot recover precision the wire format lost.

## Decision

- Keep `number` arithmetic in the engine (single numeric world; replay determinism preserved).
- Quantize limit prices/quantities round-down to 8 decimals at the order boundary; never quantize cash/fees.
- No exact-equality comparisons on computed floats without tolerance; sub-1e-9 dust is ignored.
- Adopt Big.js only if a concrete failing case appears.

## Alternatives Considered

| Option                          | Pros                            | Cons                                                                  | Why Rejected                                         |
| ------------------------------- | ------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------- |
| Big.js in engine (as OT tools)  | Exact decimal sums in GRID math | New dependency, boundary conversions everywhere, inputs already float | Cost without recovering wire precision               |
| Floats everywhere incl. storage | Simple                          | Silent drift in ledger                                                | NUMERIC-at-rest already works and is pinned by tests |

## Consequences

Easier: one numeric model to reason about and test. Risk: float residue in cash — mitigated by the existing `cash >= 0` clamp and SQL-side quantity equality.
