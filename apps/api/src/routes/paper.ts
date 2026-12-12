/**
 * @fileoverview Rotas autenticadas de paper-trading: CRUD de estratégias do
 * dono com versões imutáveis, backtests históricos determinísticos e simulações
 * live (#219) dirigidas pelo `PaperLiveRunner`. Backtest roda o motor (#221)
 * na requisição; o live é pollado pelo runner com checkpoint restart-safe.
 * @module api/routes/paper
 */

import { randomUUID } from "node:crypto";
import {
  CreatePaperBacktestPayloadSchema,
  CreatePaperLivePayloadSchema,
  CreatePaperStrategyPayloadSchema,
  CreatePaperStrategyVersionPayloadSchema,
  INDICATOR_SET_VERSION,
  ListPaperBacktestsQuerySchema,
  ListPaperLedgerQuerySchema,
  ListPaperLiveQuerySchema,
  UpdatePaperStrategyPayloadSchema,
  decodeCursor,
  encodeCursor,
  validatePaperStrategyDefinition,
  type CreatePaperBacktestPayload,
  type CreatePaperLivePayload,
  type CreatePaperStrategyPayload,
  type CreatePaperStrategyVersionPayload,
  type ListPaperBacktestsQuery,
  type ListPaperLedgerQuery,
  type ListPaperLiveQuery,
  type PaperBacktestDto,
  type PaperBacktestMetricsDto,
  type PaperFillDto,
  type PaperLiveDto,
  type PaperLedgerPage,
  type PaperOrderDto,
  type PaperStrategyDefinition,
  type PaperStrategyDto,
  type PaperStrategyVersionDto,
  type PaperUniverseSnapshot,
  type UpdatePaperStrategyPayload,
} from "@chaintelescope/shared";
import type { Plugin, Request, Server } from "@hapi/hapi";
import { PaperLedgerRepo } from "../db/repos/paper-ledger.js";
import { PaperRunsRepo } from "../db/repos/paper-runs.js";
import { PaperStrategiesRepo } from "../db/repos/paper-strategies.js";
import { withTx } from "../db/tx.js";
import type {
  PaperFillRow,
  PaperOrderRow,
  PaperRunRow,
  PaperStrategyRow,
  PaperStrategyVersionRow,
} from "../db/schema.js";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
  UnauthorizedError,
  ValidationError,
} from "../errors/index.js";
import { runPaperBacktest } from "../paper-trading/backtest.js";
import { PaperLiveRunner } from "../paper-trading/live.js";
import { KrakenPaperMarketData } from "../paper-trading/market-data.js";
import { InvalidPaperRunTransitionError } from "../paper-trading/state-machine.js";

export interface PaperRouteOptions {
  /** Injetável nos testes; produção usa a Kraken pública. */
  readonly marketData?: Pick<
    KrakenPaperMarketData,
    "captureUniverse" | "fetchCandles"
  >;
  /** Poller do live; defaults vêm do env no `buildServer`. */
  readonly live?: {
    readonly enabled?: boolean;
    readonly pollIntervalMs?: number;
  };
  readonly now?: () => Date;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INTERVAL_MS = { "1h": 3_600_000, "1d": 86_400_000 } as const;
const MAX_CANDLES = 720;
// Definição válida fica em poucos KB; o teto corta padding estratégico
// que a validação semântica ignora mas o JSONB persistiria.
const MAX_DEFINITION_BYTES = 64 * 1024;

function ownerId(request: Request): string {
  const credentials = request.auth.credentials as { user?: unknown };
  if (typeof credentials.user !== "string") {
    throw new UnauthorizedError("no_token", "Missing authentication", "Bearer");
  }
  return credentials.user;
}

function paramId(request: Request, code: string): string {
  const { id } = request.params as { id: string };
  if (!UUID.test(id)) throw new NotFoundError(code, "Resource not found");
  return id;
}

function num(value: number | string): number {
  return Number(value);
}

function toStrategyDto(row: PaperStrategyRow): PaperStrategyDto {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    enabled: row.enabled,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function toVersionDto(row: PaperStrategyVersionRow): PaperStrategyVersionDto {
  return {
    id: row.id,
    strategyId: row.strategy_id,
    versionNo: row.version_no,
    definition: row.definition as PaperStrategyDefinition,
    indicatorSetVersion: row.indicator_set_version,
    createdAt: row.created_at.toISOString(),
  };
}

function toOrderDto(row: PaperOrderRow): PaperOrderDto {
  return {
    id: row.id,
    runId: row.run_id,
    side: row.side,
    type: row.type,
    asset: row.asset,
    quantity: num(row.quantity),
    limitPrice: row.limit_price === null ? null : num(row.limit_price),
    status: row.status,
    decidedCandle: row.decided_candle?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
  };
}

function toFillDto(
  row: PaperFillRow & { readonly side: "buy" | "sell" },
): PaperFillDto {
  return {
    id: row.id,
    orderId: row.order_id,
    side: row.side,
    asset: row.asset,
    quantity: num(row.quantity),
    price: num(row.price),
    fee: num(row.fee),
    candleTs: row.candle_ts.toISOString(),
    filledAt: row.filled_at.toISOString(),
  };
}

function runBaseDto(
  row: PaperRunRow,
): Omit<PaperBacktestDto, "metrics" | "equityCurve" | "gaps" | "staleAssets"> {
  return {
    id: row.id,
    strategyVersionId: row.strategy_version_id,
    kind: row.kind as "backtest",
    status: row.status,
    interval: row.interval,
    dateFrom: row.date_from?.toISOString() ?? "",
    dateTo: row.date_to?.toISOString() ?? "",
    startingBalance: num(row.starting_balance),
    feeBps: num(row.fee_bps),
    slippageBps: num(row.slippage_bps),
    dataSource: row.data_source,
    universe: row.universe as PaperUniverseSnapshot,
    failureReason: row.failure_reason,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at?.toISOString() ?? null,
    finishedAt: row.finished_at?.toISOString() ?? null,
  };
}

type MetricsRow = Awaited<ReturnType<PaperLedgerRepo["metricsByRun"]>>;

function toMetricsDto(metrics: MetricsRow): PaperBacktestMetricsDto | null {
  return metrics === undefined
    ? null
    : {
        netReturn: num(metrics.net_return),
        maxDrawdown: num(metrics.max_drawdown),
        winRate: num(metrics.win_rate),
        tradeCount: metrics.trade_count,
        feesTotal: num(metrics.fees_total),
      };
}

/** Run completo: métricas/equity da tabela de métricas, gaps do checkpoint. */
async function backtestDto(
  ledger: PaperLedgerRepo,
  owner: string,
  row: PaperRunRow,
): Promise<PaperBacktestDto> {
  const [metrics, checkpoint] = await Promise.all([
    ledger.metricsByRun(owner, row.id),
    ledger.latestCheckpoint(owner, row.id),
  ]);
  const state = checkpoint?.state as
    { gaps?: unknown; staleAssets?: unknown } | undefined;
  return {
    ...runBaseDto(row),
    metrics: toMetricsDto(metrics),
    equityCurve:
      metrics === undefined
        ? []
        : (metrics.equity_curve as PaperBacktestDto["equityCurve"]),
    gaps: Array.isArray(state?.gaps) ? (state.gaps as string[]) : [],
    staleAssets: Array.isArray(state?.staleAssets)
      ? (state.staleAssets as string[])
      : [],
  };
}

/**
 * Live completo num snapshot só (repeatable read no repo): run, carteira e
 * métricas não podem misturar o pré/pós-fill de um tick que commitou entre
 * leituras separadas. Se o run sumiu entre a rota e o snapshot, o `row` do
 * chamador vira a base com filhos vazios.
 */
async function liveDto(
  ledger: PaperLedgerRepo,
  owner: string,
  row: PaperRunRow,
): Promise<PaperLiveDto> {
  const snapshot = await ledger.liveSnapshot(owner, row.id);
  const run = snapshot?.run ?? row;
  const portfolio = snapshot?.portfolio;
  const holdings = snapshot?.holdings ?? [];
  const metrics = snapshot?.metrics;
  const checkpoint = snapshot?.checkpoint;
  const state = checkpoint?.state as
    { gaps?: unknown; staleAssets?: unknown } | undefined;
  return {
    id: run.id,
    strategyVersionId: run.strategy_version_id,
    kind: "live",
    status: run.status,
    interval: run.interval,
    startingBalance: num(run.starting_balance),
    feeBps: num(run.fee_bps),
    slippageBps: num(run.slippage_bps),
    dataSource: run.data_source,
    universe: run.universe as PaperUniverseSnapshot,
    failureReason: run.failure_reason,
    createdAt: run.created_at.toISOString(),
    startedAt: run.started_at?.toISOString() ?? null,
    finishedAt: run.finished_at?.toISOString() ?? null,
    cash: portfolio === undefined ? null : num(portfolio.cash),
    holdings: Object.fromEntries(
      holdings
        .filter((holding) => num(holding.quantity) > 0)
        .map((holding) => [holding.asset, num(holding.quantity)]),
    ),
    lastMarketDataAt: portfolio?.last_market_data_at?.toISOString() ?? null,
    metrics: toMetricsDto(metrics),
    equityCurve:
      metrics === undefined
        ? []
        : (metrics.equity_curve as PaperLiveDto["equityCurve"]),
    gaps: Array.isArray(state?.gaps) ? (state.gaps as string[]) : [],
    staleAssets: Array.isArray(state?.staleAssets)
      ? (state.staleAssets as string[])
      : [],
  };
}

async function ordersPageDto(
  ledger: PaperLedgerRepo,
  owner: string,
  runId: string,
  query: ListPaperLedgerQuery,
  cursor: { createdAt: string; id: string } | undefined,
): Promise<PaperLedgerPage<PaperOrderDto>> {
  const rows = await ledger.ordersPage(owner, runId, query.limit + 1, cursor);
  const items = rows.slice(0, query.limit);
  const last = items.at(-1);
  return {
    items: items.map(toOrderDto),
    nextCursor:
      rows.length > query.limit && last !== undefined
        ? encodeCursor({
            createdAt: (last.decided_candle ?? last.created_at).toISOString(),
            id: last.id,
          })
        : null,
  };
}

async function fillsPageDto(
  ledger: PaperLedgerRepo,
  owner: string,
  runId: string,
  query: ListPaperLedgerQuery,
  cursor: { createdAt: string; id: string } | undefined,
): Promise<PaperLedgerPage<PaperFillDto>> {
  const rows = await ledger.fillsPage(owner, runId, query.limit + 1, cursor);
  const items = rows.slice(0, query.limit);
  const last = items.at(-1);
  return {
    items: items.map(toFillDto),
    nextCursor:
      rows.length > query.limit && last !== undefined
        ? encodeCursor({ createdAt: last.candle_ts.toISOString(), id: last.id })
        : null,
  };
}

function ledgerCursor(request: Request):
  | {
      createdAt: string;
      id: string;
    }
  | undefined {
  const query = request.query as unknown as ListPaperLedgerQuery;
  if (query.cursor === undefined) return undefined;
  try {
    return decodeCursor(query.cursor);
  } catch {
    throw new BadRequestError("invalid_cursor", "Invalid cursor");
  }
}

export const paperPlugin: Plugin<PaperRouteOptions> = {
  name: "paper",
  version: "0.0.0",
  register(server: Server, options: PaperRouteOptions = {}) {
    const market =
      options.marketData ?? new KrakenPaperMarketData(fetch, () => new Date());
    const liveEnabled = options.live?.enabled ?? true;
    const liveRunner = new PaperLiveRunner({
      db: server.db,
      marketData: market,
      ...(options.now === undefined ? {} : { now: options.now }),
      onError: (error) => {
        server.log(["error", "paper"], {
          message: error instanceof Error ? error.message : "live tick failed",
        });
      },
    });
    server.app.paperLiveRunner = liveRunner;
    server.ext("onPreStart", async () => {
      if (liveEnabled) {
        await liveRunner.start(options.live?.pollIntervalMs ?? 60_000);
      }
    });
    server.ext("onPreStop", async () => {
      await liveRunner.stop();
    });
    /** Tick imediato pós-create/resume; o poller cobriria em até um ciclo. */
    const kickLive = (runId: string): void => {
      if (!liveEnabled) return;
      void liveRunner.tickRun(runId).catch((error: unknown) => {
        server.log(["error", "paper"], {
          message: error instanceof Error ? error.message : "live tick failed",
        });
      });
    };

    // Backtest é síncrono na requisição: `pending`/`running` além do lease
    // é órfão de processo morto. O corte de 10min protege o deploy rolante
    // (processo antigo vivo executando; um run real acaba em <30s). Roda no
    // boot e a cada minuto — um substituto que sobe antes do lease expirar
    // ainda reconcilia quando o run envelhece. Falha de banco só loga:
    // boot/teste sem Postgres não pode cair por causa disto.
    const reconcileOrphans = async (): Promise<void> => {
      try {
        const reconciled = await new PaperRunsRepo(
          server.db,
        ).failOrphanedBacktests("startup_reconciliation", 10 * 60_000);
        if (reconciled > 0) {
          server.log(
            ["paper", "startup"],
            `reconciled ${reconciled} orphaned backtest(s)`,
          );
        }
      } catch (error) {
        server.log(["error", "paper"], {
          message:
            error instanceof Error ? error.message : "reconciliation failed",
        });
      }
    };
    server.ext("onPreStart", reconcileOrphans);
    const timer = setInterval(() => {
      void reconcileOrphans();
    }, 60_000);
    timer.unref?.();
    server.ext("onPreStop", async () => {
      clearInterval(timer);
    });

    server.route({
      method: "POST",
      path: "/paper/strategies",
      options: {
        auth: "jwt",
        tags: ["paper"],
        validate: { payload: CreatePaperStrategyPayloadSchema },
      },
      handler: async (request, h) => {
        const payload = request.payload as CreatePaperStrategyPayload;
        const created = await new PaperStrategiesRepo(request.server.db).create(
          ownerId(request),
          {
            name: payload.name,
            description: payload.description ?? "",
          },
        );
        if (created === undefined) {
          throw new ConflictError(
            "duplicate_strategy_name",
            "Strategy name already exists",
          );
        }
        return h
          .response(toStrategyDto(created))
          .code(201)
          .location(`/paper/strategies/${created.id}`);
      },
    });

    server.route({
      method: "GET",
      path: "/paper/strategies",
      options: { auth: "jwt", tags: ["paper"] },
      handler: async (request) => {
        const rows = await new PaperStrategiesRepo(request.server.db).list(
          ownerId(request),
        );
        return { items: rows.map(toStrategyDto) };
      },
    });

    server.route({
      method: "GET",
      path: "/paper/strategies/{id}",
      options: { auth: "jwt", tags: ["paper"] },
      handler: async (request) => {
        const row = await new PaperStrategiesRepo(request.server.db).byId(
          ownerId(request),
          paramId(request, "strategy_not_found"),
        );
        if (row === undefined) {
          throw new NotFoundError("strategy_not_found", "Strategy not found");
        }
        return toStrategyDto(row);
      },
    });

    server.route({
      method: "PATCH",
      path: "/paper/strategies/{id}",
      options: {
        auth: "jwt",
        tags: ["paper"],
        validate: { payload: UpdatePaperStrategyPayloadSchema },
      },
      handler: async (request) => {
        const payload = request.payload as UpdatePaperStrategyPayload;
        let row: PaperStrategyRow | undefined;
        try {
          row = await new PaperStrategiesRepo(request.server.db).update(
            ownerId(request),
            paramId(request, "strategy_not_found"),
            {
              ...(payload.name !== undefined ? { name: payload.name } : {}),
              ...(payload.description !== undefined
                ? { description: payload.description }
                : {}),
              ...(payload.enabled !== undefined
                ? { enabled: payload.enabled }
                : {}),
            },
          );
        } catch (error) {
          if ((error as { code?: string }).code === "23505") {
            throw new ConflictError(
              "duplicate_strategy_name",
              "Strategy name already exists",
            );
          }
          throw error;
        }
        if (row === undefined) {
          throw new NotFoundError("strategy_not_found", "Strategy not found");
        }
        return toStrategyDto(row);
      },
    });

    server.route({
      method: "DELETE",
      path: "/paper/strategies/{id}",
      options: { auth: "jwt", tags: ["paper"] },
      handler: async (request, h) => {
        const deleted = await new PaperStrategiesRepo(request.server.db).remove(
          ownerId(request),
          paramId(request, "strategy_not_found"),
        );
        if (!deleted) {
          throw new NotFoundError("strategy_not_found", "Strategy not found");
        }
        return h.response().code(204);
      },
    });

    server.route({
      method: "POST",
      path: "/paper/strategies/{id}/versions",
      options: {
        auth: "jwt",
        tags: ["paper"],
        validate: { payload: CreatePaperStrategyVersionPayloadSchema },
      },
      handler: async (request, h) => {
        const owner = ownerId(request);
        const strategies = new PaperStrategiesRepo(request.server.db);
        const strategyId = paramId(request, "strategy_not_found");
        if ((await strategies.byId(owner, strategyId)) === undefined) {
          throw new NotFoundError("strategy_not_found", "Strategy not found");
        }
        const payload = request.payload as CreatePaperStrategyVersionPayload;
        // Normaliza antes de validar: o que é persistido é o que foi validado
        // (kind carimbado muda a validação de TP/SL de legado para explícito).
        // Só omissão (undefined) ganha default; null explícito vai ao validator.
        const normalizedDefinition = {
          ...payload.definition,
          kind:
            payload.definition.kind === undefined
              ? "signal"
              : payload.definition.kind,
        };
        if (
          Buffer.byteLength(JSON.stringify(normalizedDefinition), "utf8") >
          MAX_DEFINITION_BYTES
        ) {
          throw new ValidationError("Strategy definition too large", [
            { path: "definition", type: "definition_too_large" },
          ]);
        }
        const errors = validatePaperStrategyDefinition(normalizedDefinition);
        if (errors.length > 0) {
          throw new ValidationError(
            "Strategy definition validation failed",
            errors.map((error) => ({
              path: error.path,
              type: error.code,
            })),
          );
        }
        const version = await strategies.addVersion(owner, strategyId, {
          // Fronteira legado/novo (ADR-0015): versão salva a partir de agora
          // sempre sai com `kind` explícito; ausência dele nas linhas antigas
          // significa semântica pré-TP/SL no validator e no engine.
          definition: normalizedDefinition,
          indicatorSetVersion: INDICATOR_SET_VERSION,
        });
        if (version === undefined) {
          throw new NotFoundError("strategy_not_found", "Strategy not found");
        }
        return h
          .response(toVersionDto(version))
          .code(201)
          .location(`/paper/strategies/${strategyId}/versions`);
      },
    });

    server.route({
      method: "GET",
      path: "/paper/strategies/{id}/versions",
      options: {
        auth: "jwt",
        tags: ["paper"],
        validate: { query: ListPaperLedgerQuerySchema },
      },
      handler: async (request) => {
        const owner = ownerId(request);
        const strategies = new PaperStrategiesRepo(request.server.db);
        const strategyId = paramId(request, "strategy_not_found");
        if ((await strategies.byId(owner, strategyId)) === undefined) {
          throw new NotFoundError("strategy_not_found", "Strategy not found");
        }
        const query = request.query as unknown as ListPaperLedgerQuery;
        let after: number | undefined;
        if (query.cursor !== undefined) {
          try {
            const parsed = JSON.parse(
              Buffer.from(query.cursor, "base64url").toString("utf8"),
            ) as { v?: unknown };
            if (typeof parsed.v !== "number" || !Number.isInteger(parsed.v)) {
              throw new Error("invalid cursor");
            }
            after = parsed.v;
          } catch {
            throw new BadRequestError("invalid_cursor", "Invalid cursor");
          }
        }
        const rows = await strategies.versionsPage(
          owner,
          strategyId,
          query.limit + 1,
          after,
        );
        const items = rows.slice(0, query.limit);
        const last = items.at(-1);
        const page: PaperLedgerPage<PaperStrategyVersionDto> = {
          items: items.map(toVersionDto),
          nextCursor:
            rows.length > query.limit && last !== undefined
              ? Buffer.from(JSON.stringify({ v: last.version_no })).toString(
                  "base64url",
                )
              : null,
        };
        return page;
      },
    });

    server.route({
      method: "POST",
      path: "/paper/backtests",
      options: {
        auth: "jwt",
        tags: ["paper"],
        validate: { payload: CreatePaperBacktestPayloadSchema },
      },
      handler: async (request, h) => {
        const owner = ownerId(request);
        const payload = request.payload as CreatePaperBacktestPayload;
        const strategies = new PaperStrategiesRepo(request.server.db);
        const runs = new PaperRunsRepo(request.server.db);
        const ledger = new PaperLedgerRepo(request.server.db);

        // Retry seguro: mesma chave devolve o run já criado, sem reexecutar.
        const idempotencyKey = payload.idempotencyKey?.trim() || undefined;
        if (idempotencyKey !== undefined) {
          const existing = await runs.byIdempotencyKey(owner, idempotencyKey);
          if (existing !== undefined) {
            return h
              .response(await backtestDto(ledger, owner, existing))
              .code(200)
              .location(`/paper/backtests/${existing.id}`);
          }
        }
        const version = await strategies.versionById(
          owner,
          payload.strategyVersionId,
        );
        if (version === undefined) {
          throw new NotFoundError(
            "paper_strategy_version_not_found",
            "Strategy version not found",
          );
        }
        const definition = version.definition as PaperStrategyDefinition;
        const semantic = validatePaperStrategyDefinition(definition);
        if (semantic.length > 0) {
          throw new ValidationError(
            "Strategy definition validation failed",
            semantic.map((error) => ({ path: error.path, type: error.code })),
          );
        }

        const dateFrom = new Date(payload.dateFrom);
        const dateTo = new Date(payload.dateTo);
        if (dateFrom >= dateTo) {
          throw new ValidationError("Invalid date range", [
            { path: "dateFrom", type: "date_order" },
          ]);
        }
        if (
          dateTo.getTime() - dateFrom.getTime() >
          MAX_CANDLES * INTERVAL_MS[definition.interval]
        ) {
          throw new ValidationError("Date range too large", [
            { path: "dateTo", type: "range_too_large" },
          ]);
        }

        const signal = AbortSignal.timeout(30_000);
        let universe: PaperUniverseSnapshot;
        try {
          universe = await market.captureUniverse(signal);
        } catch {
          throw new ServiceUnavailableError(
            "paper_data_unavailable",
            "Market data unavailable",
            30,
          );
        }
        const available = new Set(
          universe.assets.map((asset) => asset.symbol.toUpperCase()),
        );
        // Uma forma para as duas pontas: o produtor não faz trim.
        const canonicalAssets = definition.assets.map((asset) =>
          asset.trim().toUpperCase(),
        );
        const unsupported = canonicalAssets.filter(
          (asset) => !available.has(asset),
        );
        if (unsupported.length > 0) {
          throw new ValidationError("Unsupported asset", [
            { path: "assets", type: "unsupported_asset" },
          ]);
        }

        const run = await runs.create(owner, {
          strategyVersionId: version.id,
          kind: "backtest",
          interval: definition.interval,
          dateFrom: dateFrom.toISOString(),
          dateTo: dateTo.toISOString(),
          startingBalance: payload.startingBalance,
          feeBps: payload.feeBps,
          slippageBps: payload.slippageBps,
          universe,
          idempotencyKey: idempotencyKey ?? randomUUID(),
        });
        // Mesma chave com inputs diferentes: `create` devolve a linha do
        // primeiro submit. Executar com os nossos inputs gravaria o ledger
        // de um payload no run de outro — devolve o run existente sem rodar.
        const sameInputs =
          run.strategy_version_id === version.id &&
          run.interval === definition.interval &&
          run.date_from?.getTime() === dateFrom.getTime() &&
          run.date_to?.getTime() === dateTo.getTime() &&
          num(run.starting_balance) === payload.startingBalance &&
          num(run.fee_bps) === payload.feeBps &&
          num(run.slippage_bps) === payload.slippageBps;
        if (!sameInputs) {
          return h
            .response(await backtestDto(ledger, owner, run))
            .code(200)
            .location(`/paper/backtests/${run.id}`);
        }
        // Claim atômico: dois submits com a mesma chave podem passar pelo
        // lookup acima, mas só um vence `pending -> running`. O perdedor
        // devolve o run existente sem executar nem poder falhá-lo.
        const claimed = await runs.transition(
          owner,
          run.id,
          "pending",
          "running",
        );
        if (claimed === undefined) {
          const existing = await runs.byId(owner, run.id);
          if (existing === undefined) {
            throw new NotFoundError("backtest_not_found", "Backtest not found");
          }
          return h
            .response(await backtestDto(ledger, owner, existing))
            .code(200)
            .location(`/paper/backtests/${existing.id}`);
        }

        // Heartbeat do lease: renova `started_at` a cada minuto enquanto
        // este processo executa; parar de renovar (morte/trava) é o que
        // autoriza a reconciliação a falhar o run depois do corte.
        const heartbeat = setInterval(() => {
          void runs.touchHeartbeat(owner, run.id).catch(() => undefined);
        }, 60_000);
        heartbeat.unref?.();

        let seriesList;
        try {
          seriesList = await Promise.all(
            canonicalAssets.map((asset) =>
              market.fetchCandles(
                universe,
                asset,
                definition.interval,
                dateFrom,
                dateTo,
                signal,
              ),
            ),
          );
        } catch {
          clearInterval(heartbeat);
          await runs.transition(owner, run.id, "running", "failed", {
            failureReason: "market_data_unavailable",
          });
          throw new ServiceUnavailableError(
            "paper_data_unavailable",
            "Market data unavailable for the requested range",
            30,
          );
        }

        // Ledger + conclusão numa transação só: rollback não deixa ordem
        // órfã nem run `running` com ledger pela metade. A resposta sai do
        // resultado commitado em memória — reler linhas deletáveis em
        // snapshots separados poderia montar um DTO inconsistente.
        let body: PaperBacktestDto;
        try {
          body = await withTx(request.server.db, async (tx) => {
            const txLedger = new PaperLedgerRepo(tx);
            const txRuns = new PaperRunsRepo(tx);
            const result = runPaperBacktest({
              definition,
              series: seriesList,
              config: {
                startingBalance: payload.startingBalance,
                feeBps: payload.feeBps,
                slippageBps: payload.slippageBps,
              },
            });
            await txLedger.initPortfolio(
              owner,
              run.id,
              payload.startingBalance,
            );
            const fillByOrder = new Map(
              result.fills.map((fill) => [fill.orderId, fill]),
            );
            for (const order of result.orders) {
              const fill = fillByOrder.get(order.id)!;
              const { order: placed } = await txLedger.placeOrder(
                owner,
                run.id,
                {
                  side: order.side,
                  type: order.type,
                  asset: order.asset,
                  quantity: fill.quantity,
                  limitPrice: order.limitPrice ?? null,
                  idempotencyKey: `engine:${order.id}`,
                  decidedCandle: order.decidedCandle,
                },
              );
              await txLedger.recordFill(owner, placed.id, {
                asset: fill.asset,
                quantity: fill.quantity,
                price: fill.price,
                fee: fill.fee,
                candleTs: fill.candleTs,
              });
              await txLedger.setOrderStatus(
                owner,
                placed.id,
                "pending",
                "filled",
              );
            }
            await txLedger.setCash(owner, run.id, result.cash);
            for (const [asset, quantity] of Object.entries(result.holdings)) {
              await txLedger.setHolding(owner, run.id, asset, quantity);
            }
            await txLedger.saveMetrics(owner, run.id, {
              equityCurve: result.equityCurve,
              netReturn: result.metrics.netReturn,
              maxDrawdown: result.metrics.maxDrawdown,
              winRate: result.metrics.winRate,
              tradeCount: result.metrics.tradeCount,
              feesTotal: result.metrics.feesTotal,
            });
            await txLedger.saveCheckpoint(owner, run.id, 0, {
              gaps: result.gaps,
              staleAssets: result.staleAssets,
            });
            const completed = await txRuns.transition(
              owner,
              run.id,
              "running",
              "completed",
            );
            if (completed === undefined) {
              throw new Error("paper run disappeared during backtest");
            }
            return {
              ...runBaseDto(completed),
              metrics: result.metrics,
              equityCurve: result.equityCurve,
              gaps: result.gaps,
              staleAssets: result.staleAssets,
            } satisfies PaperBacktestDto;
          });
        } catch (error) {
          try {
            await runs.transition(owner, run.id, "running", "failed", {
              failureReason: "backtest_failed",
            });
          } catch {
            // Best effort: o erro original é o que volta ao cliente.
          }
          clearInterval(heartbeat);
          throw error;
        }

        clearInterval(heartbeat);
        return h
          .response(body)
          .code(201)
          .location(`/paper/backtests/${run.id}`);
      },
    });

    server.route({
      method: "GET",
      path: "/paper/backtests",
      options: {
        auth: "jwt",
        tags: ["paper"],
        validate: { query: ListPaperBacktestsQuerySchema },
      },
      handler: async (request) => {
        const query = request.query as unknown as ListPaperBacktestsQuery;
        const rows = await new PaperRunsRepo(request.server.db).list(
          ownerId(request),
          {
            limit: query.limit,
            kind: "backtest",
            ...(query.status === undefined ? {} : { status: query.status }),
          },
        );
        // Lista sem métricas: o detalhe lê métricas/equity/gaps.
        return {
          items: rows.map((row) => ({
            ...runBaseDto(row),
            metrics: null,
            equityCurve: [],
            gaps: [],
            staleAssets: [],
          })),
        };
      },
    });

    server.route({
      method: "GET",
      path: "/paper/backtests/{id}",
      options: { auth: "jwt", tags: ["paper"] },
      handler: async (request) => {
        const owner = ownerId(request);
        const row = await new PaperRunsRepo(request.server.db).byId(
          owner,
          paramId(request, "backtest_not_found"),
        );
        if (row === undefined || row.kind !== "backtest") {
          throw new NotFoundError("backtest_not_found", "Backtest not found");
        }
        return backtestDto(new PaperLedgerRepo(request.server.db), owner, row);
      },
    });

    server.route({
      method: "GET",
      path: "/paper/backtests/{id}/orders",
      options: {
        auth: "jwt",
        tags: ["paper"],
        validate: { query: ListPaperLedgerQuerySchema },
      },
      handler: async (request) => {
        const owner = ownerId(request);
        const runId = paramId(request, "backtest_not_found");
        const run = await new PaperRunsRepo(request.server.db).byId(
          owner,
          runId,
        );
        if (run === undefined || run.kind !== "backtest") {
          throw new NotFoundError("backtest_not_found", "Backtest not found");
        }
        const query = request.query as unknown as ListPaperLedgerQuery;
        return ordersPageDto(
          new PaperLedgerRepo(request.server.db),
          owner,
          runId,
          query,
          ledgerCursor(request),
        );
      },
    });

    server.route({
      method: "GET",
      path: "/paper/backtests/{id}/fills",
      options: {
        auth: "jwt",
        tags: ["paper"],
        validate: { query: ListPaperLedgerQuerySchema },
      },
      handler: async (request) => {
        const owner = ownerId(request);
        const runId = paramId(request, "backtest_not_found");
        const run = await new PaperRunsRepo(request.server.db).byId(
          owner,
          runId,
        );
        if (run === undefined || run.kind !== "backtest") {
          throw new NotFoundError("backtest_not_found", "Backtest not found");
        }
        const query = request.query as unknown as ListPaperLedgerQuery;
        return fillsPageDto(
          new PaperLedgerRepo(request.server.db),
          owner,
          runId,
          query,
          ledgerCursor(request),
        );
      },
    });

    // --- Live (#219): criar já liga o run; pause/resume/stop pela máquina
    // de estados do repo. O registro de ordens/fills é o mesmo ledger.

    const liveNotFound = () =>
      new NotFoundError("live_not_found", "Live simulation not found");

    async function ownedLiveRun(request: Request): Promise<PaperRunRow> {
      const run = await new PaperRunsRepo(request.server.db).byId(
        ownerId(request),
        paramId(request, "live_not_found"),
      );
      if (run === undefined || run.kind !== "live") throw liveNotFound();
      return run;
    }

    server.route({
      method: "POST",
      path: "/paper/live-simulations",
      options: {
        auth: "jwt",
        tags: ["paper"],
        validate: { payload: CreatePaperLivePayloadSchema },
      },
      handler: async (request, h) => {
        const owner = ownerId(request);
        const payload = request.payload as CreatePaperLivePayload;
        const strategies = new PaperStrategiesRepo(request.server.db);
        const runs = new PaperRunsRepo(request.server.db);
        const ledger = new PaperLedgerRepo(request.server.db);

        const idempotencyKey = payload.idempotencyKey?.trim() || undefined;
        if (idempotencyKey !== undefined) {
          const existing = await runs.byIdempotencyKey(owner, idempotencyKey);
          if (existing !== undefined) {
            if (existing.kind !== "live") {
              throw new ConflictError(
                "paper_idempotency_key_conflict",
                "Idempotency key already used by another kind of run",
              );
            }
            // Crash entre create e start deixaria o run `pending` para
            // sempre (poller só pega `running`): o replay completa o start.
            if (existing.status === "pending") {
              const claimed = await runs.transition(
                owner,
                existing.id,
                "pending",
                "running",
              );
              if (claimed !== undefined) {
                await ledger.initPortfolioIfAbsent(
                  owner,
                  existing.id,
                  num(existing.starting_balance),
                );
                kickLive(existing.id);
                return h
                  .response(await liveDto(ledger, owner, claimed))
                  .code(200)
                  .location(`/paper/live-simulations/${existing.id}`);
              }
            }
            return h
              .response(await liveDto(ledger, owner, existing))
              .code(200)
              .location(`/paper/live-simulations/${existing.id}`);
          }
        }
        const version = await strategies.versionById(
          owner,
          payload.strategyVersionId,
        );
        if (version === undefined) {
          throw new NotFoundError(
            "paper_strategy_version_not_found",
            "Strategy version not found",
          );
        }
        const definition = version.definition as PaperStrategyDefinition;
        const semantic = validatePaperStrategyDefinition(definition);
        if (semantic.length > 0) {
          throw new ValidationError(
            "Strategy definition validation failed",
            semantic.map((error) => ({ path: error.path, type: error.code })),
          );
        }

        const signal = AbortSignal.timeout(30_000);
        let universe: PaperUniverseSnapshot;
        try {
          universe = await market.captureUniverse(signal);
        } catch {
          throw new ServiceUnavailableError(
            "paper_data_unavailable",
            "Market data unavailable",
            30,
          );
        }
        const available = new Set(
          universe.assets.map((asset) => asset.symbol.toUpperCase()),
        );
        const canonicalAssets = definition.assets.map((asset) =>
          asset.trim().toUpperCase(),
        );
        if (canonicalAssets.some((asset) => !available.has(asset))) {
          throw new ValidationError("Unsupported asset", [
            { path: "assets", type: "unsupported_asset" },
          ]);
        }

        const run = await runs.create(owner, {
          strategyVersionId: version.id,
          kind: "live",
          interval: definition.interval,
          startingBalance: payload.startingBalance,
          feeBps: payload.feeBps,
          slippageBps: payload.slippageBps,
          universe,
          idempotencyKey: idempotencyKey ?? randomUUID(),
        });
        // Replay concorrente com outros inputs: devolve o run alheio à
        // criação sem ligar nem executar nada por cima dele.
        const sameInputs =
          run.kind === "live" &&
          run.strategy_version_id === version.id &&
          run.interval === definition.interval &&
          num(run.starting_balance) === payload.startingBalance &&
          num(run.fee_bps) === payload.feeBps &&
          num(run.slippage_bps) === payload.slippageBps;
        if (!sameInputs) {
          if (run.kind !== "live") {
            throw new ConflictError(
              "paper_idempotency_key_conflict",
              "Idempotency key already used by another kind of run",
            );
          }
          return h
            .response(await liveDto(ledger, owner, run))
            .code(200)
            .location(`/paper/live-simulations/${run.id}`);
        }
        const claimed = await runs.transition(
          owner,
          run.id,
          "pending",
          "running",
        );
        if (claimed === undefined) {
          const existing = await runs.byId(owner, run.id);
          if (existing === undefined) throw liveNotFound();
          return h
            .response(await liveDto(ledger, owner, existing))
            .code(200)
            .location(`/paper/live-simulations/${existing.id}`);
        }
        await ledger.initPortfolioIfAbsent(
          owner,
          run.id,
          payload.startingBalance,
        );
        const body = await liveDto(ledger, owner, claimed);
        kickLive(run.id);
        return h
          .response(body)
          .code(201)
          .location(`/paper/live-simulations/${run.id}`);
      },
    });

    server.route({
      method: "GET",
      path: "/paper/live-simulations",
      options: {
        auth: "jwt",
        tags: ["paper"],
        validate: { query: ListPaperLiveQuerySchema },
      },
      handler: async (request) => {
        const query = request.query as unknown as ListPaperLiveQuery;
        const rows = await new PaperRunsRepo(request.server.db).list(
          ownerId(request),
          {
            limit: query.limit,
            kind: "live",
            ...(query.status === undefined ? {} : { status: query.status }),
          },
        );
        // Lista sem carteira/métricas: o detalhe lê o estado completo.
        return {
          items: rows.map((row): PaperLiveDto => ({
            id: row.id,
            strategyVersionId: row.strategy_version_id,
            kind: "live",
            status: row.status,
            interval: row.interval,
            startingBalance: num(row.starting_balance),
            feeBps: num(row.fee_bps),
            slippageBps: num(row.slippage_bps),
            dataSource: row.data_source,
            universe: row.universe as PaperUniverseSnapshot,
            failureReason: row.failure_reason,
            createdAt: row.created_at.toISOString(),
            startedAt: row.started_at?.toISOString() ?? null,
            finishedAt: row.finished_at?.toISOString() ?? null,
            cash: null,
            holdings: {},
            lastMarketDataAt: null,
            metrics: null,
            equityCurve: [],
            gaps: [],
            staleAssets: [],
          })),
        };
      },
    });

    server.route({
      method: "GET",
      path: "/paper/live-simulations/{id}",
      options: { auth: "jwt", tags: ["paper"] },
      handler: async (request) => {
        const owner = ownerId(request);
        const row = await ownedLiveRun(request);
        return liveDto(new PaperLedgerRepo(request.server.db), owner, row);
      },
    });

    const transitionLive =
      (from: "running" | "paused", to: "paused" | "running" | "stopped") =>
      async (request: Request) => {
        const owner = ownerId(request);
        const row = await ownedLiveRun(request);
        let updated: PaperRunRow | undefined;
        try {
          updated = await new PaperRunsRepo(request.server.db).transition(
            owner,
            row.id,
            from,
            to,
          );
        } catch (error) {
          if (error instanceof InvalidPaperRunTransitionError) {
            throw new ConflictError(
              "invalid_live_transition",
              `Cannot move a ${row.status} simulation to ${to}`,
            );
          }
          throw error;
        }
        if (updated === undefined) {
          throw new ConflictError(
            "invalid_live_transition",
            `Cannot move a ${row.status} simulation to ${to}`,
          );
        }
        const dto = await liveDto(
          new PaperLedgerRepo(request.server.db),
          owner,
          updated,
        );
        if (to === "running") kickLive(row.id);
        return dto;
      };

    server.route({
      method: "POST",
      path: "/paper/live-simulations/{id}/pause",
      options: { auth: "jwt", tags: ["paper"] },
      handler: transitionLive("running", "paused"),
    });

    server.route({
      method: "POST",
      path: "/paper/live-simulations/{id}/resume",
      options: { auth: "jwt", tags: ["paper"] },
      handler: transitionLive("paused", "running"),
    });

    server.route({
      method: "POST",
      path: "/paper/live-simulations/{id}/stop",
      options: { auth: "jwt", tags: ["paper"] },
      handler: async (request) => {
        const row = await ownedLiveRun(request);
        const dto =
          row.status === "running"
            ? await transitionLive("running", "stopped")(request)
            : row.status === "paused"
              ? await transitionLive("paused", "stopped")(request)
              : undefined;
        if (dto === undefined) {
          throw new ConflictError(
            "invalid_live_transition",
            `Cannot move a ${row.status} simulation to stopped`,
          );
        }
        return dto;
      },
    });

    server.route({
      method: "GET",
      path: "/paper/live-simulations/{id}/orders",
      options: {
        auth: "jwt",
        tags: ["paper"],
        validate: { query: ListPaperLedgerQuerySchema },
      },
      handler: async (request) => {
        const owner = ownerId(request);
        const row = await ownedLiveRun(request);
        const query = request.query as unknown as ListPaperLedgerQuery;
        return ordersPageDto(
          new PaperLedgerRepo(request.server.db),
          owner,
          row.id,
          query,
          ledgerCursor(request),
        );
      },
    });

    server.route({
      method: "GET",
      path: "/paper/live-simulations/{id}/fills",
      options: {
        auth: "jwt",
        tags: ["paper"],
        validate: { query: ListPaperLedgerQuerySchema },
      },
      handler: async (request) => {
        const owner = ownerId(request);
        const row = await ownedLiveRun(request);
        const query = request.query as unknown as ListPaperLedgerQuery;
        return fillsPageDto(
          new PaperLedgerRepo(request.server.db),
          owner,
          row.id,
          query,
          ledgerCursor(request),
        );
      },
    });
  },
};
