export const TIME_WINDOWS = ["24H", "7D", "30D", "90D"] as const;
export type TimeWindow = (typeof TIME_WINDOWS)[number];

export const TIME_WINDOW_DAYS: Record<TimeWindow, number> = {
  "24H": 1,
  "7D": 7,
  "30D": 30,
  "90D": 90,
};

export const MARKET_PROVIDER_IDS = [
  "binance",
  "coingecko",
  "coinbase",
  "mock",
] as const;
export type MarketProviderId = (typeof MARKET_PROVIDER_IDS)[number];

export type MarketProviderSelection = MarketProviderId | "auto";

export interface MarketSeries {
  readonly asset: string;
  readonly dates: readonly string[];
  readonly prices: readonly number[];
  readonly trend: readonly number[];
  readonly source: MarketProviderId;
}

/** Normalised market snapshot returned by provider chain (#138). */
export interface Snapshot {
  readonly series: readonly MarketSeries[];
  readonly window: TimeWindow;
  readonly provider: MarketProviderId;
}

/** Single-asset price trend shape, parity with Python /api/price-trend. */
export interface PriceTrend {
  readonly asset: string;
  readonly dates: readonly string[];
  readonly prices: readonly number[];
  readonly trend: readonly number[];
  readonly source: MarketProviderId;
}

export const PAPER_CANDLE_INTERVALS = ["1h", "1d"] as const;
export type PaperCandleInterval = (typeof PAPER_CANDLE_INTERVALS)[number];

export interface PaperCandle {
  readonly timestamp: string;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
}

export interface PaperAsset {
  readonly rank: number;
  readonly symbol: string;
  readonly coinGeckoId: string;
  readonly krakenPair: string;
}

export interface PaperUniverseSnapshot {
  readonly capturedAt: string;
  readonly rankingSource: "coingecko";
  readonly ranking: readonly {
    readonly rank: number;
    readonly symbol: string;
    readonly coinGeckoId: string;
    readonly marketCapUsd: number | null;
  }[];
  readonly assets: readonly PaperAsset[];
  readonly excluded: readonly {
    readonly rank: number;
    readonly symbol: string;
    readonly reason: "quote_asset" | "unmapped_asset" | "no_usdt_pair";
  }[];
}

export interface PaperCandleSeries {
  readonly asset: string;
  readonly interval: PaperCandleInterval;
  readonly candles: readonly PaperCandle[];
  readonly gaps: readonly string[];
  readonly stale: boolean;
}

/** Indicator reference inside a strategy definition (formulas in #223). */
export interface PaperIndicatorRef {
  readonly id: string;
  readonly type: "SMA" | "EMA" | "RSI" | "MACD" | "BB" | "VOLUME";
  readonly params: Readonly<Record<string, number>>;
}

/** Single comparison; combinators below form AND/OR groups. */
export interface PaperRuleCondition {
  readonly left: string;
  readonly op: "gt" | "lt" | "crossAbove" | "crossBelow";
  readonly right: string;
}

export interface PaperRuleGroup {
  readonly op: "and" | "or";
  readonly conditions: readonly (PaperRuleCondition | PaperRuleGroup)[];
}

/** Validated rule set stored in `paper_strategy_versions.definition`. */
export interface PaperStrategyDefinition {
  readonly assets: readonly string[];
  readonly interval: PaperCandleInterval;
  readonly indicators: readonly PaperIndicatorRef[];
  readonly entry: PaperRuleGroup;
  readonly exit: PaperRuleGroup;
}
