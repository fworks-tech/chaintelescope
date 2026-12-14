import {
  ASSET_SYMBOLS,
  PAPER_PRICE_FIELDS,
  type PaperGroupOperator,
  type PaperIndicatorType,
  type PaperRuleOperator,
  type PaperStrategyDefinition,
  type PaperUniverseSnapshot,
} from "@chaintelescope/shared";
import { priceFormat } from "./format.ts";

/**
 * Asset choices for the builder. There is no universe endpoint: the server
 * captures the current Top-10 (CoinGecko rank cut at 10, USDT pair on
 * Kraken) when a run starts and rejects ineligible assets with a 422 the
 * builder surfaces. Until then the registry order is the candidate list,
 * minus the quote asset itself.
 */
export const PAPER_ASSET_CANDIDATES: readonly string[] = ASSET_SYMBOLS.filter(
  (symbol) => symbol !== "USDT",
).slice(0, 10);

const INDICATOR_DEFAULTS: Record<PaperIndicatorType, Record<string, number>> = {
  SMA: { period: 20 },
  EMA: { period: 20 },
  RSI: { period: 14 },
  MACD: { fast: 12, slow: 26, signal: 9 },
  BB: { period: 20, stdDev: 2 },
  VOLUME: {},
};

export function defaultIndicatorParams(
  type: PaperIndicatorType,
): Record<string, number> {
  return { ...INDICATOR_DEFAULTS[type] };
}

/** Smallest useful strategy: close crosses above/below SMA(20). */
export function defaultDefinition(): PaperStrategyDefinition {
  const sma = { kind: "indicator", id: "sma", output: "value" } as const;
  const close = { kind: "price", field: PAPER_PRICE_FIELDS[3]! } as const;
  return {
    kind: "signal",
    assets: ["BTC"],
    interval: "1h",
    indicators: [{ id: "sma", type: "SMA", params: { period: 20 } }],
    entry: {
      op: "and",
      conditions: [{ left: close, op: "crossAbove", right: sma }],
    },
    exit: {
      op: "and",
      conditions: [{ left: close, op: "crossBelow", right: sma }],
    },
  };
}

/** DCA curto: base de 100 USDT, uma safety order a -10% com o dobro do tamanho. */
export function defaultDcaDefinition(): PaperStrategyDefinition {
  return {
    ...defaultDefinition(),
    kind: "dca",
    baseOrderUsdt: 100,
    takeProfitPct: 3,
    stopLossPct: 20,
    safetyOrders: [{ priceDeviationPct: 10, sizeMultiplier: 2 }],
  };
}

/** GRID curto: faixa 90–110 em 5 linhas aritméticas, 20 USDT por rung. */
export function defaultGridDefinition(): PaperStrategyDefinition {
  return {
    ...defaultDefinition(),
    kind: "grid",
    lowerPrice: 90,
    upperPrice: 110,
    gridLevels: 5,
    spacingType: "arithmetic",
    orderSizeUsdt: 20,
    initialPosition: "flat",
  };
}

export function formatUsdt(value: number): string {
  return `${priceFormat.format(value)} USDT`;
}

export function formatSignedPercent(rate: number): string {
  const pct = rate * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(2)}%`;
}

/** Basis points (40) as a percent string ("0.40%"). */
export function formatBps(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`;
}

const quantityFormat = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 6,
});

export function formatQuantity(value: number): string {
  return quantityFormat.format(value);
}

const timestampFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: "UTC",
});

export function formatTimestamp(value: string | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : `${timestampFormat.format(date)} UTC`;
}

const STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  running: "Running",
  paused: "Paused",
  completed: "Completed",
  stopped: "Stopped",
  failed: "Failed",
  cancelled: "Cancelled",
};

export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

const OPERATOR_LABELS: Record<PaperRuleOperator, string> = {
  gt: ">",
  lt: "<",
  crossAbove: "crosses above",
  crossBelow: "crosses below",
};

export function operatorLabel(op: PaperRuleOperator): string {
  return OPERATOR_LABELS[op];
}

export function groupOpLabel(op: PaperGroupOperator): string {
  return op === "and" ? "AND" : "OR";
}

type ExclusionReason = PaperUniverseSnapshot["excluded"][number]["reason"];

const EXCLUSION_LABELS: Record<ExclusionReason, string> = {
  quote_asset: "Quote asset (USDT)",
  no_usdt_pair: "No online Kraken USDT pair",
  unmapped_asset: "Unmapped asset",
};

export function exclusionReasonLabel(reason: ExclusionReason): string {
  return EXCLUSION_LABELS[reason];
}

/** Human-readable failure reasons a paused/failed live run can carry. */
export function failureReasonLabel(reason: string): string {
  switch (reason) {
    case "market_data_unavailable":
      return "Market data unavailable — execution is paused and no fills were fabricated.";
    case "stale_market_data":
      return "Market data is stale or incomplete — execution is paused and no fills were fabricated.";
    case "startup_reconciliation":
      return "The previous process stopped mid-run; this run was reconciled at startup.";
    default:
      return reason;
  }
}

import type { ApiError } from "../api/client.ts";

/** One-line rendering of a normalized API error, with 422 field details. */
export function formatApiError(error: ApiError): string {
  const base =
    error.status !== undefined
      ? `API error ${error.status} (${error.message}) [${error.code}]`
      : `${error.message} [${error.code}]`;
  if (error.details === undefined || error.details.length === 0) return base;
  const details = error.details
    .map((d) => (d.path ? `${d.path}: ${d.type}` : d.type))
    .join("; ");
  return `${base} — ${details}`;
}

/**
 * RTK `unwrap()` rejects aborted thunks with an AbortError-shaped object
 * that carries no `code` in some versions — accept either marker so a
 * superseded request never paints a load error over its replacement.
 */
export function isAbortError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { code?: unknown; name?: unknown };
  return e.code === "aborted" || e.name === "AbortError";
}
