import { describe, expect, it } from "vitest";
import type {
  PaperCandle,
  PaperCandleSeries,
  PaperRuleGroup,
  PaperStrategyDefinition,
} from "@chaintelescope/shared";
import {
  limitFillPrice,
  runPaperBacktest,
  type PaperBacktestInput,
} from "../src/paper-trading/backtest.js";

const HOUR = 3_600_000;
const START = Date.UTC(2026, 0, 1);
const ts = (i: number): string => new Date(START + i * HOUR).toISOString();

function candle(
  i: number,
  open: number,
  close: number,
  extra: Partial<PaperCandle> = {},
): PaperCandle {
  return {
    timestamp: ts(i),
    open,
    close,
    high: Math.max(open, close) + 1,
    low: Math.max(0.5, Math.min(open, close) - 1),
    volume: 1,
    ...extra,
  };
}

function series(
  asset: string,
  candles: readonly PaperCandle[],
  gaps: string[] = [],
): PaperCandleSeries {
  return { asset, interval: "1h", candles, gaps, stale: false };
}

const close = { kind: "price", field: "close" } as const;

function group(op: "gt" | "lt", value: number): PaperRuleGroup {
  return {
    op: "and",
    conditions: [{ left: close, op, right: { kind: "constant", value } }],
  };
}

function strategy(
  entry: PaperRuleGroup,
  exit: PaperRuleGroup,
): PaperStrategyDefinition {
  return { assets: ["BTC"], interval: "1h", indicators: [], entry, exit };
}

function input(
  definition: PaperStrategyDefinition,
  candles: readonly PaperCandle[],
  config: Partial<PaperBacktestInput["config"]> = {},
  gaps: string[] = [],
): PaperBacktestInput {
  return {
    definition,
    series: [series("BTC", candles, gaps)],
    config: {
      startingBalance: 1000,
      feeBps: 0,
      slippageBps: 0,
      ...config,
    },
  };
}

describe("paper backtest", () => {
  it("fills a market order at the next candle open with adverse slippage", () => {
    const result = runPaperBacktest(
      input(
        strategy(group("gt", 15), group("lt", 15)),
        [candle(0, 10, 20), candle(1, 50, 50), candle(2, 5, 5)],
        { slippageBps: 10 },
      ),
    );
    expect(result.fills).toHaveLength(1);
    const fill = result.fills[0]!;
    expect(fill.side).toBe("buy");
    expect(fill.decidedCandle).toBe(ts(0));
    expect(fill.candleTs).toBe(ts(1));
    expect(fill.price).toBeCloseTo(50.05);
    expect(fill.quantity * fill.price).toBeCloseTo(1000);
    expect(result.orders).toHaveLength(result.fills.length);
    expect(result.orders[0]!.id).toBe(fill.orderId);
  });

  it("sells at the next open with adverse slippage and records the trade", () => {
    const candles = [10, 10, 5, 5, 20, 20].map((price, i) =>
      candle(i, price, price),
    );
    const result = runPaperBacktest(
      input(strategy(group("lt", 15), group("gt", 15)), candles, {
        slippageBps: 10,
      }),
    );
    const buy = result.fills.find((fill) => fill.side === "buy")!;
    const sell = result.fills.find((fill) => fill.side === "sell")!;
    expect(sell.decidedCandle).toBe(ts(4));
    expect(sell.candleTs).toBe(ts(5));
    expect(sell.price).toBeCloseTo(20 * 0.999);
    expect(sell.quantity).toBeCloseTo(buy.quantity);
    expect(result.metrics.tradeCount).toBe(1);
    expect(result.metrics.winRate).toBe(1);
    expect(result.holdings).toEqual({});
  });

  it("never reads future candles (prefix equity equals the full run)", () => {
    const closes = [10, 12, 8, 14, 20, 18, 6, 9, 25, 4, 30, 7];
    const candles = closes.map((price, i) => candle(i, price, price));
    const definition = strategy(group("lt", 15), group("gt", 15));
    const full = runPaperBacktest(input(definition, candles));
    for (const k of [0, 3, 6, 9]) {
      const prefix = runPaperBacktest(
        input(definition, candles.slice(0, k + 1)),
      );
      expect(prefix.equityCurve).toEqual(full.equityCurve.slice(0, k + 1));
      expect(prefix.fills).toEqual(
        full.fills.filter((fill) => fill.candleTs <= ts(k)),
      );
    }
  });

  it("skips gaps, surfaces them, and fills at the next available candle", () => {
    const candles = [candle(0, 20, 20), candle(1, 10, 10), candle(3, 5, 5)];
    const result = runPaperBacktest(
      input(strategy(group("gt", 15), group("lt", 15)), candles, {}, [ts(2)]),
    );
    const sell = result.fills.find((fill) => fill.side === "sell")!;
    expect(sell.decidedCandle).toBe(ts(1));
    expect(sell.candleTs).toBe(ts(3));
    expect(result.gaps).toContain(ts(2));
  });

  it("surfaces a stale series even when there are no gaps", () => {
    const base = input(strategy(group("gt", 15), group("lt", 15)), [
      candle(0, 20, 20),
    ]);
    const result = runPaperBacktest({
      ...base,
      series: [{ ...base.series[0]!, stale: true }],
    });
    expect(result.gaps).toEqual([]);
    expect(result.staleAssets).toEqual(["BTC"]);
  });

  it("caps each entry by the cash on hand, never overspending", () => {
    const candles = [
      candle(0, 10, 20),
      candle(1, 1000, 1000),
      candle(2, 1000, 1),
      candle(3, 1, 1),
      candle(4, 20, 20),
      candle(5, 10, 10),
    ];
    const result = runPaperBacktest(
      input(strategy(group("gt", 15), group("lt", 15)), candles, {
        feeBps: 40,
      }),
    );
    const buys = result.fills.filter((fill) => fill.side === "buy");
    expect(buys).toHaveLength(2);
    const cashBeforeSecond = result.equityCurve[3]!.cash;
    const secondCost = buys[1]!.quantity * buys[1]!.price + buys[1]!.fee;
    expect(secondCost).toBeCloseTo(cashBeforeSecond);
    expect(secondCost).toBeLessThan(1000);
    expect(result.equityCurve.every((point) => point.cash >= 0)).toBe(true);
    expect(result.cash).toBeGreaterThanOrEqual(0);
  });

  it("computes metrics and reconciles the ledger", () => {
    const candles = [10, 10, 5, 5, 20, 20].map((price, i) =>
      candle(i, price, price),
    );
    const result = runPaperBacktest(
      input(strategy(group("lt", 15), group("gt", 15)), candles),
    );
    expect(result.finalEquity).toBeCloseTo(2000);
    expect(result.metrics.netReturn).toBeCloseTo(1);
    expect(result.metrics.maxDrawdown).toBeCloseTo(0.5);
    expect(result.metrics.winRate).toBe(1);
    expect(result.metrics.tradeCount).toBe(1);
    expect(result.metrics.feesTotal).toBe(0);

    const bought = result.fills
      .filter((fill) => fill.side === "buy")
      .reduce((sum, fill) => sum + fill.quantity * fill.price + fill.fee, 0);
    const sold = result.fills
      .filter((fill) => fill.side === "sell")
      .reduce((sum, fill) => sum + fill.quantity * fill.price - fill.fee, 0);
    expect(result.cash).toBeCloseTo(1000 - bought + sold);
    expect(result.finalEquity).toBeCloseTo(result.cash);
    const ids = new Set(result.orders.map((order) => order.id));
    expect(ids.size).toBe(result.orders.length);
    expect(result.fills.every((fill) => ids.has(fill.orderId))).toBe(true);
  });

  it("is deterministic for the same input", () => {
    const candles = [10, 12, 8, 14, 20, 18, 6, 9].map((price, i) =>
      candle(i, price, price),
    );
    const definition = strategy(group("lt", 15), group("gt", 15));
    const config = { feeBps: 40, slippageBps: 10 };
    const first = runPaperBacktest(input(definition, candles, config));
    const second = runPaperBacktest(input(definition, candles, config));
    expect(JSON.parse(JSON.stringify(first))).toEqual(
      JSON.parse(JSON.stringify(second)),
    );
  });

  it("counts wins and losses into the win rate", () => {
    const candles = [
      candle(0, 10, 10),
      candle(1, 10, 10),
      candle(2, 5, 5),
      candle(3, 5, 5),
      candle(4, 20, 20),
      candle(5, 20, 20),
      candle(6, 5, 5),
      candle(7, 5, 5),
      candle(8, 20, 20),
      candle(9, 2, 20),
      candle(10, 5, 5),
      candle(11, 5, 5),
    ];
    const result = runPaperBacktest(
      input(strategy(group("lt", 15), group("gt", 15)), candles),
    );
    expect(result.metrics.tradeCount).toBe(2);
    expect(result.metrics.winRate).toBe(0.5);
  });

  it("rejects a degenerate execution price", () => {
    expect(() =>
      runPaperBacktest(
        input(strategy(group("gt", 15), group("lt", 15)), [
          candle(0, 10, 20),
          candle(1, 0, 10),
        ]),
      ),
    ).toThrow(/candle open/);
  });

  it("canonicalises asset pins to the producer's uppercase symbols", () => {
    const candles = [candle(0, 10, 20), candle(1, 50, 50)];
    const definition = {
      ...strategy(group("gt", 15), group("lt", 15)),
      assets: ["btc"],
    };
    const result = runPaperBacktest({
      definition,
      series: [series("BTC", candles)],
      config: { startingBalance: 1000, feeBps: 0, slippageBps: 0 },
    });
    expect(result.fills[0]!.asset).toBe("BTC");

    const duplicate = { ...definition, assets: ["btc", "BTC"] };
    expect(() =>
      runPaperBacktest({
        definition: duplicate,
        series: [series("BTC", candles)],
        config: { startingBalance: 1000, feeBps: 0, slippageBps: 0 },
      }),
    ).toThrow(/duplicate assets/);
  });

  it("rejects invalid assumptions and mismatched series", () => {
    const candles = [candle(0, 10, 10)];
    expect(() =>
      runPaperBacktest(
        input(strategy(group("gt", 1), group("lt", 1)), candles, {
          startingBalance: 0,
        }),
      ),
    ).toThrow(/starting balance/);
    expect(() =>
      runPaperBacktest(
        input(strategy(group("gt", 1), group("lt", 1)), candles, {
          feeBps: -1,
        }),
      ),
    ).toThrow(/fee bps/);
    const wrongAsset = strategy(group("gt", 1), group("lt", 1));
    expect(() =>
      runPaperBacktest({
        definition: wrongAsset,
        series: [series("ETH", candles)],
        config: { startingBalance: 1000, feeBps: 0, slippageBps: 0 },
      }),
    ).toThrow(/unpinned asset/);
    expect(() =>
      runPaperBacktest({
        definition: wrongAsset,
        series: [],
        config: { startingBalance: 1000, feeBps: 0, slippageBps: 0 },
      }),
    ).toThrow(/missing series/);
  });

  it("evaluateFrom warms up indicators without trading before the cut", () => {
    const definition = strategy(group("gt", 15), group("lt", 15));
    const candles = [20, 20, 10, 20, 20].map((price, i) =>
      candle(i, price, price),
    );
    const result = runPaperBacktest({
      ...input(definition, candles),
      evaluateFrom: ts(3),
    });
    expect(result.fills).toHaveLength(1);
    expect(result.fills[0]?.decidedCandle).toBe(ts(3));
    expect(result.fills[0]?.candleTs).toBe(ts(4));
    expect(result.equityCurve[0]?.timestamp).toBe(ts(3));
    expect(result.cash).toBeLessThan(1000);
  });
});

describe("paper limit fills", () => {
  const row = (low: number, high: number): PaperCandle => ({
    timestamp: ts(0),
    open: (low + high) / 2,
    high,
    low,
    close: (low + high) / 2,
    volume: 1,
  });

  it("fills a buy limit only when the low reaches it", () => {
    expect(limitFillPrice("buy", 10, row(12, 20))).toBeNull();
    expect(limitFillPrice("buy", 10, row(9, 20))).toBe(10);
  });

  it("fills a sell limit only when the high reaches it", () => {
    expect(limitFillPrice("sell", 10, row(1, 9))).toBeNull();
    expect(limitFillPrice("sell", 10, row(1, 11))).toBe(10);
  });

  it("rejects a non-positive limit", () => {
    expect(() => limitFillPrice("buy", 0, row(1, 2))).toThrow(/limit price/);
  });
});
