import { describe, expect, it } from "vitest";
import type {
  PaperCandle,
  PaperRuleGroup,
  PaperStrategyDefinition,
} from "@chaintelescope/shared";
import { evaluateSignals } from "../src/paper-trading/rules.js";

function candles(closes: readonly number[]): PaperCandle[] {
  return closes.map((close, i) => ({
    timestamp: new Date(Date.UTC(2026, 0, 1, i)).toISOString(),
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume: 1,
  }));
}

function definition(entry: PaperRuleGroup, exit: PaperRuleGroup) {
  return {
    assets: ["BTC"],
    interval: "1h",
    indicators: [{ id: "s", type: "SMA", params: { period: 2 } }],
    entry,
    exit,
  } satisfies PaperStrategyDefinition;
}

const close = { kind: "price", field: "close" } as const;
const sma = { kind: "indicator", id: "s", output: "value" } as const;
const constant = (value: number) => ({ kind: "constant", value }) as const;

function entryOf(closes: readonly number[], group: PaperRuleGroup): boolean[] {
  const empty: PaperRuleGroup = { op: "and", conditions: [] };
  return [...evaluateSignals(definition(group, empty), candles(closes)).entry];
}

describe("paper rule evaluation", () => {
  it("handles gt and lt against constants", () => {
    const group: PaperRuleGroup = {
      op: "and",
      conditions: [{ left: close, op: "gt", right: constant(2) }],
    };
    expect(entryOf([1, 2, 3], group)).toEqual([false, false, true]);
  });

  it("nests and/or groups", () => {
    const group: PaperRuleGroup = {
      op: "and",
      conditions: [
        { left: close, op: "gt", right: constant(1) },
        {
          op: "or",
          conditions: [
            { left: close, op: "gt", right: constant(3) },
            { left: close, op: "lt", right: constant(2.5) },
          ],
        },
      ],
    };
    // >1 and (>3 or <2.5)
    expect(entryOf([1, 2, 3, 4], group)).toEqual([false, true, false, true]);
  });

  it("detects crosses only on the transition", () => {
    const above: PaperRuleGroup = {
      op: "and",
      conditions: [{ left: close, op: "crossAbove", right: constant(2) }],
    };
    expect(entryOf([1, 2, 3, 4], above)).toEqual([false, false, true, false]);

    const below: PaperRuleGroup = {
      op: "and",
      conditions: [{ left: close, op: "crossBelow", right: constant(2) }],
    };
    expect(entryOf([3, 2, 1, 0], below)).toEqual([false, false, true, false]);
  });

  it("never fires on a null warm-up operand", () => {
    const group: PaperRuleGroup = {
      op: "and",
      conditions: [{ left: close, op: "crossAbove", right: sma }],
    };
    // SMA(2) is null at index 0, so a cross can only be seen from index 2.
    expect(entryOf([2, 1, 4], group)).toEqual([false, false, true]);
  });

  it("never fires SMA(1) crossAbove the same close on decimals", () => {
    const definition: PaperStrategyDefinition = {
      assets: ["BTC"],
      interval: "1h",
      indicators: [{ id: "s", type: "SMA", params: { period: 1 } }],
      entry: {
        op: "and",
        conditions: [{ left: sma, op: "crossAbove", right: close }],
      },
      exit: { op: "and", conditions: [] },
    };
    const signals = evaluateSignals(definition, candles([0.1, 0.2, 0.3]));
    expect([...signals.entry]).toEqual([false, false, false]);
  });

  it("never looks at future candles", () => {
    let seed = 7;
    const closes = Array.from({ length: 30 }, () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return 100 + (seed % 1000) / 10;
    });
    const entry: PaperRuleGroup = {
      op: "and",
      conditions: [
        { left: close, op: "crossAbove", right: sma },
        { left: sma, op: "lt", right: constant(200) },
      ],
    };
    const exit: PaperRuleGroup = {
      op: "or",
      conditions: [{ left: close, op: "crossBelow", right: sma }],
    };
    const full = evaluateSignals(definition(entry, exit), candles(closes));
    for (let i = 0; i < closes.length; i += 1) {
      const prefix = evaluateSignals(
        definition(entry, exit),
        candles(closes.slice(0, i + 1)),
      );
      expect(prefix.entry[i]).toBe(full.entry[i]);
      expect(prefix.exit[i]).toBe(full.exit[i]);
    }
  });
});
