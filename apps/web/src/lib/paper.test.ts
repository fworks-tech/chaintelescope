import { describe, expect, it } from "vitest";
import {
  PAPER_ASSET_CANDIDATES,
  defaultDefinition,
  defaultIndicatorParams,
  exclusionReasonLabel,
  formatBps,
  formatQuantity,
  formatSignedPercent,
  formatTimestamp,
  formatUsdt,
  isAbortError,
  operatorLabel,
  statusLabel,
} from "./paper.ts";

describe("paper formatting", () => {
  it("offers ten Top-10 candidates without the USDT quote asset", () => {
    expect(PAPER_ASSET_CANDIDATES).toHaveLength(10);
    expect(PAPER_ASSET_CANDIDATES).not.toContain("USDT");
    expect(PAPER_ASSET_CANDIDATES[0]).toBe("BTC");
  });

  it("defaults every indicator type to spec-valid params", () => {
    expect(defaultIndicatorParams("SMA")).toEqual({ period: 20 });
    expect(defaultIndicatorParams("RSI")).toEqual({ period: 14 });
    expect(defaultIndicatorParams("MACD")).toEqual({
      fast: 12,
      slow: 26,
      signal: 9,
    });
    expect(defaultIndicatorParams("BB")).toEqual({ period: 20, stdDev: 2 });
    expect(defaultIndicatorParams("VOLUME")).toEqual({});
  });

  it("builds a valid default definition", async () => {
    const { validatePaperStrategyDefinition } =
      await import("@chaintelescope/shared");
    expect(validatePaperStrategyDefinition(defaultDefinition())).toEqual([]);
  });

  it("formats money, percents, bps and quantities", () => {
    expect(formatUsdt(1234.5)).toBe("1,234.50 USDT");
    expect(formatSignedPercent(0.1234)).toBe("+12.34%");
    expect(formatSignedPercent(-0.05)).toBe("-5.00%");
    expect(formatSignedPercent(0)).toBe("0.00%");
    expect(formatBps(40)).toBe("0.40%");
    expect(formatBps(10)).toBe("0.10%");
    expect(formatQuantity(0.5)).toBe("0.5");
    expect(formatQuantity(12.5000001)).toBe("12.5");
  });

  it("labels statuses, operators and exclusion reasons", () => {
    expect(statusLabel("running")).toBe("Running");
    expect(statusLabel("paused")).toBe("Paused");
    expect(operatorLabel("gt")).toBe(">");
    expect(operatorLabel("crossAbove")).toBe("crosses above");
    expect(operatorLabel("crossBelow")).toBe("crosses below");
    expect(exclusionReasonLabel("quote_asset")).toBe("Quote asset (USDT)");
    expect(exclusionReasonLabel("no_usdt_pair")).toBe(
      "No online Kraken USDT pair",
    );
    expect(exclusionReasonLabel("unmapped_asset")).toBe("Unmapped asset");
  });

  it("formats timestamps in UTC and passes garbage through", () => {
    expect(formatTimestamp("2026-01-02T03:04:05.000Z")).toBe(
      "Jan 2, 2026, 03:04 UTC",
    );
    expect(formatTimestamp("garbage")).toBe("garbage");
    expect(formatTimestamp(null)).toBe("—");
  });
});

describe("isAbortError", () => {
  it("accepts code and name markers, rejects real errors", () => {
    expect(isAbortError({ code: "aborted" })).toBe(true);
    expect(isAbortError({ name: "AbortError", message: "Aborted" })).toBe(true);
    expect(isAbortError(new DOMException("x", "AbortError"))).toBe(true);
    expect(isAbortError({ code: "no_token", status: 401 })).toBe(false);
    expect(isAbortError(new Error("boom"))).toBe(false);
    expect(isAbortError(null)).toBe(false);
    expect(isAbortError("aborted")).toBe(false);
  });
});
