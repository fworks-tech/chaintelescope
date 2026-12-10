/**
 * @fileoverview Interface `DB` escrita à mão espelhando `apps/api/migrations/*.sql`.
 * Se a migração mudar e este arquivo não, o typecheck quebra — é o ponto.
 * @module api/db/schema
 */

import type { ColumnType, Generated, Selectable } from "kysely";

/** Leitura devolve `Date`; escrita aceita `Date` ou string ISO. */
type Timestamp = ColumnType<Date, Date | string, Date | string>;

export type ScanKind = "upload" | "feed" | "snapshot";

export type ScanStatus =
  "pending" | "running" | "completed" | "failed" | "cancelled";

export interface AssetsTable {
  symbol: string;
  name: string | null;
  coingecko_id: string | null;
  binance_pair: string | null;
  coinbase_id: string | null;
}

export interface NewsItemsTable {
  id: Generated<string>;
  content_hash: string;
  title: string;
  url: string;
  source: string;
  tags: string[];
  published_at: Timestamp;
  canonical_payload: string;
  first_seen_at: Generated<Date>;
}

export interface SnapshotsTable {
  id: Generated<string>;
  snapshot_hash: string;
  /** `JSONB`: o `pg` devolve objeto já parseado, nunca string. */
  payload: ColumnType<unknown, string, string>;
  created_at: Generated<Date>;
}

export interface UsersTable {
  id: Generated<string>;
  email: string;
  password_hash: string;
  role: Generated<"user" | "admin">;
  created_at: Generated<Date>;
}

export interface RefreshTokensTable {
  id: Generated<string>;
  user_id: string;
  family_id: string;
  token_hash: string;
  /** Token que este substituiu; `null` no primeiro da família (0008). */
  rotated_from: string | null;
  rotated_at: Timestamp | null;
  revoked_at: Timestamp | null;
  expires_at: Timestamp;
}

export interface ScansTable {
  id: Generated<string>;
  requestor: string | null;
  kind: ScanKind;
  status: Generated<ScanStatus>;
  digest_alg: Generated<string>;
  content_hash: string | null;
  failure_reason: string | null;
  /** Sem FK: o scan sobrevive à remoção do asset (ver `0007`). */
  asset_symbol: string | null;
  duration_ms: number | null;
  created_at: Generated<Date>;
  started_at: Timestamp | null;
  finished_at: Timestamp | null;
}

export interface ScanArtifactsTable {
  id: Generated<string>;
  scan_id: string;
  content_hash: string;
  bytes: ColumnType<string, string | number, string | number>;
  first_seen_at: Generated<Date>;
}

export interface ScanMatchesTable {
  scan_id: string;
  content_hash: string;
  matched_at: Generated<Date>;
}

export interface BlocklistHashesTable {
  content_hash: string;
  added_by: string | null;
  added_at: Generated<Date>;
}

export interface NewsletterSubscriptionsTable {
  id: Generated<string>;
  email: string;
  frequency: "Daily" | "Weekly" | "Biweekly";
  format: "Summary" | "Deep Dive";
  created_at: Generated<Date>;
}

export type PaperRunKind = "backtest" | "live";

export type PaperRunStatus =
  | "pending"
  | "running"
  | "paused"
  | "completed"
  | "stopped"
  | "failed"
  | "cancelled";

export type PaperOrderSide = "buy" | "sell";
export type PaperOrderType = "market" | "limit";
export type PaperOrderStatus =
  "pending" | "open" | "filled" | "cancelled" | "rejected";

export interface PaperStrategiesTable {
  id: Generated<string>;
  owner_id: string;
  name: string;
  description: Generated<string>;
  enabled: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface PaperStrategyVersionsTable {
  id: Generated<string>;
  strategy_id: string;
  version_no: number;
  /** `JSONB`: o `pg` devolve objeto já parseado, nunca string. */
  definition: ColumnType<unknown, string, string>;
  indicator_set_version: string;
  created_at: Generated<Date>;
}

export interface PaperRunsTable {
  id: Generated<string>;
  owner_id: string;
  strategy_version_id: string;
  kind: PaperRunKind;
  status: Generated<PaperRunStatus>;
  interval: "1h" | "1d";
  date_from: Timestamp | null;
  date_to: Timestamp | null;
  /** NUMERIC volta como string no driver `pg`; converter na leitura. */
  starting_balance: ColumnType<string, string | number, string | number>;
  fee_bps: ColumnType<string, string | number, string | number>;
  slippage_bps: ColumnType<string, string | number, string | number>;
  data_source: Generated<string>;
  /** `JSONB`: o `pg` devolve objeto já parseado, nunca string. */
  universe: ColumnType<unknown, string, string>;
  idempotency_key: string | null;
  failure_reason: string | null;
  /** Lease do worker do live (ADR-0014); nulo quando ninguém processa. */
  claim_owner: string | null;
  claim_expires_at: Timestamp | null;
  created_at: Generated<Date>;
  started_at: Timestamp | null;
  finished_at: Timestamp | null;
}

export interface PaperPortfoliosTable {
  run_id: string;
  cash: ColumnType<string, string | number, string | number>;
  last_market_data_at: Timestamp | null;
  updated_at: Generated<Date>;
}

export interface PaperHoldingsTable {
  run_id: string;
  asset: string;
  quantity: ColumnType<string, string | number, string | number>;
}

export interface PaperOrdersTable {
  id: Generated<string>;
  run_id: string;
  side: PaperOrderSide;
  type: PaperOrderType;
  asset: string;
  quantity: ColumnType<string, string | number, string | number>;
  limit_price: ColumnType<string, string | number, string | number> | null;
  status: Generated<PaperOrderStatus>;
  idempotency_key: string;
  decided_candle: Timestamp | null;
  created_at: Generated<Date>;
}

export interface PaperFillsTable {
  id: Generated<string>;
  order_id: string;
  asset: string;
  quantity: ColumnType<string, string | number, string | number>;
  price: ColumnType<string, string | number, string | number>;
  fee: ColumnType<string, string | number, string | number>;
  candle_ts: Timestamp;
  filled_at: Generated<Date>;
}

export interface PaperCheckpointsTable {
  run_id: string;
  seq: number;
  /** `JSONB`: o `pg` devolve objeto já parseado, nunca string. */
  state: ColumnType<unknown, string, string>;
  created_at: Generated<Date>;
}

export interface PaperRunMetricsTable {
  run_id: string;
  /** `JSONB`: o `pg` devolve objeto já parseado, nunca string. */
  equity_curve: ColumnType<unknown, string, string>;
  net_return: ColumnType<string, string | number, string | number>;
  max_drawdown: ColumnType<string, string | number, string | number>;
  win_rate: ColumnType<string, string | number, string | number>;
  trade_count: number;
  fees_total: ColumnType<string, string | number, string | number>;
  computed_at: Generated<Date>;
}

export interface DB {
  assets: AssetsTable;
  news_items: NewsItemsTable;
  snapshots: SnapshotsTable;
  users: UsersTable;
  refresh_tokens: RefreshTokensTable;
  scans: ScansTable;
  scan_artifacts: ScanArtifactsTable;
  scan_matches: ScanMatchesTable;
  blocklist_hashes: BlocklistHashesTable;
  newsletter_subscriptions: NewsletterSubscriptionsTable;
  paper_strategies: PaperStrategiesTable;
  paper_strategy_versions: PaperStrategyVersionsTable;
  paper_runs: PaperRunsTable;
  paper_portfolios: PaperPortfoliosTable;
  paper_holdings: PaperHoldingsTable;
  paper_orders: PaperOrdersTable;
  paper_fills: PaperFillsTable;
  paper_checkpoints: PaperCheckpointsTable;
  paper_run_metrics: PaperRunMetricsTable;
}

export type ScanRow = Selectable<ScansTable>;
export type NewsRow = Selectable<NewsItemsTable>;
export type AssetRow = Selectable<AssetsTable>;
export type PaperStrategyRow = Selectable<PaperStrategiesTable>;
export type PaperStrategyVersionRow = Selectable<PaperStrategyVersionsTable>;
export type PaperRunRow = Selectable<PaperRunsTable>;
export type PaperOrderRow = Selectable<PaperOrdersTable>;
export type PaperFillRow = Selectable<PaperFillsTable>;
