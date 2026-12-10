import { describe, expect, it } from "vitest";
import type {
  PaperCandle,
  PaperIndicatorRef,
  PaperStrategyDefinition,
} from "@chaintelescope/shared";
import { computeIndicators } from "../src/paper-trading/indicators.js";

function candles(
  closes: readonly number[],
  volumes?: readonly number[],
): PaperCandle[] {
  return closes.map((close, i) => ({
    timestamp: new Date(Date.UTC(2026, 0, 1, i)).toISOString(),
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume: volumes?.[i] ?? 1,
  }));
}

function definition(
  indicators: readonly PaperIndicatorRef[],
): PaperStrategyDefinition {
  return {
    assets: ["BTC"],
    interval: "1h",
    indicators,
    entry: { op: "and", conditions: [] },
    exit: { op: "and", conditions: [] },
  };
}

function output(
  ref: PaperIndicatorRef,
  closes: readonly number[],
  name = "value",
  volumes?: readonly number[],
): readonly (number | null)[] {
  const outputs = computeIndicators(
    definition([ref]),
    candles(closes, volumes),
  );
  return outputs.get(ref.id)![name]!;
}

describe("paper indicators", () => {
  it("computes SMA with warm-up nulls", () => {
    expect(
      output({ id: "x", type: "SMA", params: { period: 3 } }, [1, 2, 3, 4, 5]),
    ).toEqual([null, null, 2, 3, 4]);
  });

  it("keeps SMA(1) identical to the price", () => {
    expect(
      output({ id: "x", type: "SMA", params: { period: 1 } }, [0.1, 0.2]),
    ).toEqual([0.1, 0.2]);
  });

  it("computes EMA seeded by the first SMA", () => {
    expect(
      output({ id: "x", type: "EMA", params: { period: 3 } }, [1, 2, 3, 4, 5]),
    ).toEqual([null, null, 2, 3, 4]);
  });

  it("computes Wilder RSI including the flat and all-loss edges", () => {
    expect(
      output({ id: "x", type: "RSI", params: { period: 2 } }, [1, 2, 3, 2]),
    ).toEqual([null, null, 100, 50]);
    expect(
      output({ id: "x", type: "RSI", params: { period: 2 } }, [4, 3, 2, 3]),
    ).toEqual([null, null, 0, 50]);
    expect(
      output({ id: "x", type: "RSI", params: { period: 2 } }, [5, 5, 5, 5]),
    ).toEqual([null, null, 50, 50]);
  });

  it("computes MACD line, signal and histogram", () => {
    const ref: PaperIndicatorRef = {
      id: "m",
      type: "MACD",
      params: { fast: 2, slow: 3, signal: 2 },
    };
    expect(output(ref, [1, 2, 3, 4, 5], "macd")).toEqual([
      null,
      null,
      0.5,
      0.5,
      0.5,
    ]);
    expect(output(ref, [1, 2, 3, 4, 5], "signal")).toEqual([
      null,
      null,
      null,
      0.5,
      0.5,
    ]);
    expect(output(ref, [1, 2, 3, 4, 5], "histogram")).toEqual([
      null,
      null,
      null,
      0,
      0,
    ]);
  });

  it("computes Bollinger bands with population deviation", () => {
    const ref: PaperIndicatorRef = {
      id: "b",
      type: "BB",
      params: { period: 3, stdDev: 2 },
    };
    expect(output(ref, [1, 2, 3], "middle")).toEqual([null, null, 2]);
    const upper = output(ref, [1, 2, 3], "upper")[2]!;
    const lower = output(ref, [1, 2, 3], "lower")[2]!;
    expect(upper).toBeCloseTo(2 + 2 * Math.sqrt(2 / 3));
    expect(lower).toBeCloseTo(2 - 2 * Math.sqrt(2 / 3));
  });

  it("exposes raw volume", () => {
    expect(
      output(
        { id: "v", type: "VOLUME", params: {} },
        [1, 2, 3],
        "value",
        [10, 20, 30],
      ),
    ).toEqual([10, 20, 30]);
  });

  it("never looks at future candles", () => {
    let seed = 42;
    const closes = Array.from({ length: 40 }, () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return 100 + (seed % 1000) / 10;
    });
    const refs: PaperIndicatorRef[] = [
      { id: "s", type: "SMA", params: { period: 5 } },
      { id: "e", type: "EMA", params: { period: 5 } },
      { id: "r", type: "RSI", params: { period: 5 } },
      { id: "m", type: "MACD", params: { fast: 3, slow: 7, signal: 4 } },
      { id: "b", type: "BB", params: { period: 5, stdDev: 2 } },
    ];
    const full = computeIndicators(definition(refs), candles(closes));
    for (let i = 0; i < closes.length; i += 1) {
      const prefix = computeIndicators(
        definition(refs),
        candles(closes.slice(0, i + 1)),
      );
      for (const ref of refs) {
        for (const name of Object.keys(full.get(ref.id)!)) {
          expect(prefix.get(ref.id)![name]![i]).toBe(
            full.get(ref.id)![name]![i],
          );
        }
      }
    }
  });

  it("is deterministic", () => {
    const refs: PaperIndicatorRef[] = [
      { id: "s", type: "SMA", params: { period: 3 } },
      { id: "m", type: "MACD", params: { fast: 2, slow: 4, signal: 2 } },
    ];
    const input = candles([1, 5, 2, 8, 3, 9]);
    const first = computeIndicators(definition(refs), input);
    const second = computeIndicators(definition(refs), input);
    expect([...first]).toEqual([...second]);
  });
});
