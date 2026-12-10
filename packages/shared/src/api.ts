import type { PaperCandleInterval, PaperUniverseSnapshot } from "./market.js";
import type { PaperStrategyDefinition } from "./paper-strategy.js";
import type { MarketProviderId, TimeWindow } from "./market.js";
import type { ScanKind, ScanStatus } from "./validation.js";

export type PaperRunStatusDto =
  | "pending"
  | "running"
  | "paused"
  | "completed"
  | "stopped"
  | "failed"
  | "cancelled";

export interface PaperStrategyDto {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PaperStrategyVersionDto {
  readonly id: string;
  readonly strategyId: string;
  readonly versionNo: number;
  readonly definition: PaperStrategyDefinition;
  readonly indicatorSetVersion: string;
  readonly createdAt: string;
}

export interface PaperBacktestMetricsDto {
  readonly netReturn: number;
  readonly maxDrawdown: number;
  readonly winRate: number;
  readonly tradeCount: number;
  readonly feesTotal: number;
}

export interface PaperEquityPointDto {
  readonly timestamp: string;
  readonly cash: number;
  readonly equity: number;
}

export interface PaperBacktestDto {
  readonly id: string;
  readonly strategyVersionId: string;
  readonly kind: "backtest";
  readonly status: PaperRunStatusDto;
  readonly interval: PaperCandleInterval;
  readonly dateFrom: string;
  readonly dateTo: string;
  readonly startingBalance: number;
  readonly feeBps: number;
  readonly slippageBps: number;
  readonly dataSource: string;
  readonly universe: PaperUniverseSnapshot;
  readonly failureReason: string | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly metrics: PaperBacktestMetricsDto | null;
  readonly equityCurve: readonly PaperEquityPointDto[];
  /** Gaps/stale da entrada, do checkpoint do run; vazio enquanto não roda. */
  readonly gaps: readonly string[];
  readonly staleAssets: readonly string[];
}

export interface PaperLiveDto {
  readonly id: string;
  readonly strategyVersionId: string;
  readonly kind: "live";
  readonly status: PaperRunStatusDto;
  readonly interval: PaperCandleInterval;
  readonly startingBalance: number;
  readonly feeBps: number;
  readonly slippageBps: number;
  readonly dataSource: string;
  readonly universe: PaperUniverseSnapshot;
  readonly failureReason: string | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  /** Carteira virtual do checkpoint; `cash` nulo antes do primeiro tick. */
  readonly cash: number | null;
  readonly holdings: Readonly<Record<string, number>>;
  /** Último fetch de mercado bem-sucedido; nulo antes do primeiro tick. */
  readonly lastMarketDataAt: string | null;
  readonly metrics: PaperBacktestMetricsDto | null;
  readonly equityCurve: readonly PaperEquityPointDto[];
  /** Gaps/stale do checkpoint; no live, stale pausa em vez de seguir. */
  readonly gaps: readonly string[];
  readonly staleAssets: readonly string[];
}

export interface PaperOrderDto {
  readonly id: string;
  readonly runId: string;
  readonly side: "buy" | "sell";
  readonly type: "market" | "limit";
  readonly asset: string;
  readonly quantity: number;
  readonly limitPrice: number | null;
  readonly status: string;
  readonly decidedCandle: string | null;
  readonly createdAt: string;
}

export interface PaperFillDto {
  readonly id: string;
  readonly orderId: string;
  readonly side: "buy" | "sell";
  readonly asset: string;
  readonly quantity: number;
  readonly price: number;
  readonly fee: number;
  readonly candleTs: string;
  readonly filledAt: string;
}

export interface PaperLedgerPage<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

export interface ScanDto {
  readonly id: string;
  readonly kind: ScanKind;
  readonly status: ScanStatus;
  readonly assetSymbol: string | null;
  readonly contentHash: string | null;
  readonly failureReason: string | null;
  readonly durationMs: number | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

export interface ScanListResponse {
  readonly items: readonly ScanDto[];
  readonly nextCursor: string | null;
}

export interface AuthUser {
  readonly id: string;
  readonly email: string;
  readonly role: "user" | "admin";
}

export interface AuthSessionResponse {
  readonly accessToken: string;
  readonly expiresIn: number;
  readonly user: AuthUser;
}

export interface NewsletterSubscription {
  readonly id: string;
  readonly email: string;
  readonly frequency: "Daily" | "Weekly" | "Biweekly";
  readonly format: "Summary" | "Deep Dive";
  readonly createdAt: string;
}

export interface DashboardKpi {
  readonly label: string;
  readonly value: string;
  readonly delta: string;
  readonly color: string;
}

export interface DashboardSnapshot {
  readonly timeWindow: TimeWindow;
  readonly watchlist: readonly string[];
  readonly trendFilter: string;
  readonly primaryAsset: string;
  readonly priceDates: readonly string[];
  readonly priceValues: readonly number[];
  readonly priceSource: MarketProviderId;
  readonly kpis: readonly DashboardKpi[];
  readonly riskScores: readonly number[];
  readonly riskLabels: readonly string[];
  readonly riskColors: readonly string[];
  readonly alerts: readonly string[];
  readonly news: readonly string[];
}
