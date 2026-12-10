/**
 * @fileoverview Contratos Joi compartilhados entre API e cliente. O tipo TS é
 * ligado ao schema por `Joi.object<T, true>`: chave faltando, sobrando ou com
 * tipo incompatível quebra o typecheck, então schema e tipo não divergem.
 * @module shared/validation
 */

import Joi from "joi";

export interface RegisterPayload {
  email: string;
  password: string;
}

export const RegisterPayloadSchema = Joi.object<RegisterPayload, true>({
  email: Joi.string().trim().lowercase().email().max(320).required(),
  // O piso de 12 caracteres fica na política de senha, não no contrato de forma.
  password: Joi.string().max(128).required(),
}).meta({ className: "RegisterPayload" });

export type LoginPayload = RegisterPayload;

export const LoginPayloadSchema = Joi.object<LoginPayload, true>({
  email: Joi.string().trim().lowercase().email().max(320).required(),
  password: Joi.string().max(128).required(),
}).meta({ className: "LoginPayload" });

export type ScanKind = "upload" | "feed" | "snapshot";

export interface CreateScanPayload {
  kind: ScanKind;
  assetSymbol?: string;
}

export const CreateScanPayloadSchema = Joi.object<CreateScanPayload, true>({
  kind: Joi.string().valid("upload", "feed", "snapshot").required(),
  assetSymbol: Joi.string().min(1).max(12).uppercase().when("kind", {
    is: "snapshot",
    then: Joi.required(),
    otherwise: Joi.optional(),
  }),
}).meta({ className: "CreateScanPayload" });

export type ScanStatus =
  "pending" | "running" | "completed" | "failed" | "cancelled";

export interface ListScansQuery {
  cursor?: string;
  limit: number;
  status?: ScanStatus;
}

export const ListScansQuerySchema = Joi.object<ListScansQuery, true>({
  cursor: Joi.string().optional(),
  limit: Joi.number().integer().min(1).max(100).default(50),
  status: Joi.string()
    .valid("pending", "running", "completed", "failed", "cancelled")
    .optional(),
}).meta({ className: "ListScansQuery" });

export interface NewsletterSubscriptionPayload {
  email: string;
  frequency: "Daily" | "Weekly" | "Biweekly";
  format: "Summary" | "Deep Dive";
}

export const NewsletterSubscriptionSchema = Joi.object<
  NewsletterSubscriptionPayload,
  true
>({
  email: Joi.string().trim().lowercase().email().max(320).required(),
  frequency: Joi.string()
    .valid("Daily", "Weekly", "Biweekly")
    .default("Weekly"),
  format: Joi.string().valid("Summary", "Deep Dive").default("Summary"),
}).meta({ className: "NewsletterSubscriptionPayload" });

export interface NewsItem {
  readonly id: string;
  readonly source: string;
  readonly publishedAt: string;
  readonly title: string;
  readonly url: string;
  readonly tags: readonly string[];
}

export interface ListNewsQuery {
  /** Comma-separated watchlist, e.g. "BTC,ETH". Empty means everything. */
  readonly watchlist?: string;
  readonly limit: number;
}

export const ListNewsQuerySchema = Joi.object<ListNewsQuery, true>({
  // Empty string means no filter (same as omitting); the route maps both to [].
  watchlist: Joi.string().trim().max(200).allow("").default("BTC"),
  limit: Joi.number().integer().min(1).max(100).default(10),
}).meta({ className: "ListNewsQuery" });

export interface CreatePaperStrategyPayload {
  name: string;
  description?: string;
}

export const CreatePaperStrategyPayloadSchema = Joi.object<
  CreatePaperStrategyPayload,
  true
>({
  name: Joi.string().trim().min(1).max(200).required(),
  description: Joi.string().trim().max(2000).allow("").optional(),
}).meta({ className: "CreatePaperStrategyPayload" });

export interface UpdatePaperStrategyPayload {
  name?: string;
  description?: string;
  enabled?: boolean;
}

export const UpdatePaperStrategyPayloadSchema = Joi.object<
  UpdatePaperStrategyPayload,
  true
>({
  name: Joi.string().trim().min(1).max(200).optional(),
  description: Joi.string().trim().max(2000).allow("").optional(),
  enabled: Joi.boolean().optional(),
})
  .min(1)
  .meta({ className: "UpdatePaperStrategyPayload" });

export interface CreatePaperStrategyVersionPayload {
  /** Validada semanticamente na rota (#223); aqui só a forma externa. */
  definition: Record<string, unknown>;
}

export const CreatePaperStrategyVersionPayloadSchema = Joi.object<
  CreatePaperStrategyVersionPayload,
  true
>({
  definition: Joi.object().required(),
}).meta({ className: "CreatePaperStrategyVersionPayload" });

export interface CreatePaperBacktestPayload {
  strategyVersionId: string;
  dateFrom: string;
  dateTo: string;
  startingBalance: number;
  feeBps: number;
  slippageBps: number;
  idempotencyKey?: string;
}

export const CreatePaperBacktestPayloadSchema = Joi.object<
  CreatePaperBacktestPayload,
  true
>({
  strategyVersionId: Joi.string().uuid().required(),
  dateFrom: Joi.string().trim().isoDate().required(),
  dateTo: Joi.string().trim().isoDate().required(),
  startingBalance: Joi.number().positive().default(10_000),
  feeBps: Joi.number().min(0).max(9_999).default(40),
  slippageBps: Joi.number().min(0).max(9_999).default(10),
  idempotencyKey: Joi.string().trim().min(1).max(128).optional(),
}).meta({ className: "CreatePaperBacktestPayload" });

export interface CreatePaperLivePayload {
  strategyVersionId: string;
  startingBalance: number;
  feeBps: number;
  slippageBps: number;
  idempotencyKey?: string;
}

export const CreatePaperLivePayloadSchema = Joi.object<
  CreatePaperLivePayload,
  true
>({
  strategyVersionId: Joi.string().uuid().required(),
  startingBalance: Joi.number().positive().default(10_000),
  feeBps: Joi.number().min(0).max(9_999).default(40),
  slippageBps: Joi.number().min(0).max(9_999).default(10),
  idempotencyKey: Joi.string().trim().min(1).max(128).optional(),
}).meta({ className: "CreatePaperLivePayload" });

export interface ListPaperLiveQuery {
  status?: PaperRunStatusFilter;
  limit: number;
}

export const ListPaperLiveQuerySchema = Joi.object<ListPaperLiveQuery, true>({
  status: Joi.string()
    .valid(
      "pending",
      "running",
      "paused",
      "completed",
      "stopped",
      "failed",
      "cancelled",
    )
    .optional(),
  limit: Joi.number().integer().min(1).max(100).default(50),
}).meta({ className: "ListPaperLiveQuery" });

export type PaperRunStatusFilter =
  | "pending"
  | "running"
  | "paused"
  | "completed"
  | "stopped"
  | "failed"
  | "cancelled";

export interface ListPaperBacktestsQuery {
  status?: PaperRunStatusFilter;
  limit: number;
}

export const ListPaperBacktestsQuerySchema = Joi.object<
  ListPaperBacktestsQuery,
  true
>({
  status: Joi.string()
    .valid(
      "pending",
      "running",
      "paused",
      "completed",
      "stopped",
      "failed",
      "cancelled",
    )
    .optional(),
  limit: Joi.number().integer().min(1).max(100).default(50),
}).meta({ className: "ListPaperBacktestsQuery" });

export interface ListPaperLedgerQuery {
  cursor?: string;
  limit: number;
}

export const ListPaperLedgerQuerySchema = Joi.object<
  ListPaperLedgerQuery,
  true
>({
  cursor: Joi.string().optional(),
  limit: Joi.number().integer().min(1).max(100).default(50),
}).meta({ className: "ListPaperLedgerQuery" });
