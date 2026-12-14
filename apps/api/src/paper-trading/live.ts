/**
 * @fileoverview Runner live do paper-trading (#219, ADR-0014): reclama o run
 * com lease, busca só candles fechados novos, pausa em dado stale/falho sem
 * fabricar fill e reconcilia o ledger pelo replay determinístico do motor a
 * partir do checkpoint. Nenhum cliente de trading: só o market-data público
 * read-only injetado aqui.
 * @module api/paper-trading/live
 */

import { randomUUID } from "node:crypto";
import type {
  PaperCandle,
  PaperCandleSeries,
  PaperStrategyDefinition,
  PaperUniverseSnapshot,
} from "@chaintelescope/shared";
import { validatePaperStrategyDefinition } from "@chaintelescope/shared";
import type { Kysely, Transaction } from "kysely";
import { PaperLedgerRepo } from "../db/repos/paper-ledger.js";
import { PaperRunsRepo } from "../db/repos/paper-runs.js";
import { PaperStrategiesRepo } from "../db/repos/paper-strategies.js";
import type { DB, PaperRunRow } from "../db/schema.js";
import { withTx } from "../db/tx.js";
import { runPaperBacktest } from "./backtest.js";
import type { KrakenPaperMarketData } from "./market-data.js";

const INTERVAL_MS = { "1h": 3_600_000, "1d": 86_400_000 } as const;
const MAX_CANDLES = 720;
const DEFAULT_LEASE_MS = 120_000;
const DEFAULT_FETCH_TIMEOUT_MS = 30_000;

export interface PaperLiveRunnerDeps {
  readonly db: Kysely<DB>;
  /** Leitura pública de mercado; produção usa a Kraken pública. */
  readonly marketData: Pick<KrakenPaperMarketData, "fetchCandles">;
  readonly now?: () => Date;
  readonly workerId?: string;
  readonly leaseMs?: number;
  readonly fetchTimeoutMs?: number;
  readonly onError?: (error: unknown) => void;
}

export type PaperLiveTickOutcome =
  | {
      readonly status: "processed";
      readonly runId: string;
      readonly processedThrough: string | null;
      readonly newCandles: number;
    }
  | { readonly status: "no_new_candles"; readonly runId: string }
  | {
      readonly status: "paused";
      readonly runId: string;
      readonly reason: string;
    }
  | {
      readonly status: "skipped";
      readonly runId: string;
      readonly reason: "not_running" | "already_claimed";
    };

/** Estado persistido no checkpoint: histórico completo desde o seed. */
export interface LiveCheckpointState {
  readonly evaluateFrom: string;
  readonly candles: Readonly<Record<string, readonly PaperCandle[]>>;
  /** Último candle processado por ativo (cursor do fetch incremental). */
  readonly lastCandleAt: Readonly<Record<string, string>>;
  /** Fronteira comum já commitada: fills até aqui não são reemitidos. */
  readonly processedThrough?: string;
}

/** Pausa o run sem avançar o checkpoint (dado falho/stale). */
class PauseTick extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

/** O tick perdeu a corrida para pause/stop do dono: descarta em silêncio. */
class DiscardedTick extends Error {}

function parseCheckpoint(state: unknown): LiveCheckpointState {
  const value = state as Partial<LiveCheckpointState> | undefined;
  if (
    value === undefined ||
    typeof value.evaluateFrom !== "string" ||
    !Number.isFinite(Date.parse(value.evaluateFrom)) ||
    typeof value.candles !== "object" ||
    value.candles === null ||
    typeof value.lastCandleAt !== "object" ||
    value.lastCandleAt === null
  ) {
    throw new Error("invalid live checkpoint");
  }
  return value as LiveCheckpointState;
}

function num(value: number | string): number {
  return Number(value);
}

export class PaperLiveRunner {
  readonly #db: Kysely<DB>;
  readonly #marketData: PaperLiveRunnerDeps["marketData"];
  readonly #now: () => Date;
  readonly #workerId: string;
  readonly #leaseMs: number;
  readonly #fetchTimeoutMs: number;
  readonly #onError: ((error: unknown) => void) | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #current: Promise<void> | undefined;
  /** Ticks imediatos (create/resume) também drenam no shutdown. */
  readonly #inFlight = new Set<Promise<PaperLiveTickOutcome>>();

  constructor(deps: PaperLiveRunnerDeps) {
    this.#db = deps.db;
    this.#marketData = deps.marketData;
    this.#now = deps.now ?? (() => new Date());
    this.#workerId = deps.workerId ?? randomUUID();
    this.#leaseMs = deps.leaseMs ?? DEFAULT_LEASE_MS;
    this.#fetchTimeoutMs = deps.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
    this.#onError = deps.onError;
  }

  /** Identidade do claim deste processo (testes usam para competir). */
  get workerId(): string {
    return this.#workerId;
  }

  /** Começa a pollar runs `running` e já roda um tick imediato. */
  async start(intervalMs = 60_000): Promise<void> {
    if (this.#timer !== undefined) return;
    this.#timer = setInterval(() => {
      void this.#poll();
    }, intervalMs);
    this.#timer.unref?.();
    await this.#poll();
  }

  /**
   * Para de pollar e aguarda poll e ticks imediatos em voo: sair sem drenar
   * o tick do create/resume deixaria o run reclamado até o lease vencer,
   * depois do teardown do banco.
   */
  async stop(): Promise<void> {
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    await this.#current?.catch(() => undefined);
    await Promise.allSettled([...this.#inFlight]);
  }

  async #poll(): Promise<void> {
    if (this.#current !== undefined) return this.#current;
    const current = this.tickAll()
      .then(() => undefined)
      .catch((error: unknown) => {
        this.#onError?.(error);
      });
    this.#current = current;
    void current.finally(() => {
      if (this.#current === current) this.#current = undefined;
    });
    return current;
  }

  /**
   * Um tick por run live `running`, em sequência: o claim no banco é quem
   * exclui concorrentes entre processos; dentro do processo, sequência
   * basta porque cada run é independente. Pagina por cursor até esgotar a
   * lista — sem isso, os ticks bem-sucedidos (estado e ordem inalterados)
   * fariam todo poll reprocessar só os mesmos dez primeiros runs.
   *
   * @param {number} [pageSize] - Runs por página do cursor.
   * @returns {Promise<PaperLiveTickOutcome[]>} Desfecho de cada run tentado.
   */
  async tickAll(pageSize = 10): Promise<PaperLiveTickOutcome[]> {
    const outcomes: PaperLiveTickOutcome[] = [];
    let after: { createdAtText: string; id: string } | undefined;
    for (;;) {
      const runs = await new PaperRunsRepo(this.#db).listActiveLiveRuns(
        pageSize,
        after,
      );
      if (runs.length === 0) break;
      for (const run of runs) {
        outcomes.push(await this.tickRun(run.id));
      }
      const last = runs.at(-1)!;
      after = { createdAtText: last.created_at_text, id: last.id };
      if (runs.length < pageSize) break;
    }
    return outcomes;
  }

  async #skipOutcome(runId: string): Promise<PaperLiveTickOutcome> {
    const row = await this.#db
      .selectFrom("paper_runs")
      .select(["kind", "status"])
      .where("id", "=", runId)
      .executeTakeFirst();
    return {
      status: "skipped",
      runId,
      reason:
        row?.kind === "live" && row.status === "running"
          ? "already_claimed"
          : "not_running",
    };
  }

  /**
   * Tick imediato rastreado: `stop()` aguarda a conclusão mesmo dos ticks
   * disparados por create/resume, que não passam pelo poller.
   *
   * @param {string} runId - UUID do run live.
   * @returns {Promise<PaperLiveTickOutcome>} O desfecho do tick.
   */
  async tickRun(runId: string): Promise<PaperLiveTickOutcome> {
    const task = this.#tickRun(runId);
    this.#inFlight.add(task);
    try {
      return await task;
    } finally {
      this.#inFlight.delete(task);
    }
  }

  /**
   * Processa um run se este worker vencer o claim. Falha de provedor ou dado
   * stale pausa o run (sem checkpoint novo); qualquer outro erro também
   * pausa visível em vez de derrubar o poller — o ledger/checkpoint ficam
   * intactos porque a persistência é transacional.
   *
   * @param {string} runId - UUID do run live.
   * @returns {Promise<PaperLiveTickOutcome>} O desfecho do tick.
   */
  async #tickRun(runId: string): Promise<PaperLiveTickOutcome> {
    const runs = new PaperRunsRepo(this.#db);
    // Claim token único por tick (não workerId): pause+resume durante o
    // fetch deixa o tick antigo sem claim — seu guard transacional descarta
    // a escrita e seu release/pausa não tocam o claim do tick seguinte.
    const claimToken = randomUUID();
    const claimed = await runs.claimLiveRun(
      runId,
      claimToken,
      this.#leaseMs,
      this.#now(),
    );
    if (claimed === undefined) return this.#skipOutcome(runId);

    try {
      return await this.#process(claimed, claimToken);
    } catch (error) {
      if (error instanceof DiscardedTick) {
        return this.#skipOutcome(runId);
      }
      const reason =
        error instanceof PauseTick ? error.reason : "live_tick_failed";
      if (!(error instanceof PauseTick)) this.#onError?.(error);
      const paused = await runs
        .pauseLiveIfClaimed(claimed.owner_id, runId, claimToken, reason)
        .catch((pauseError: unknown) => {
          this.#onError?.(pauseError);
          return undefined;
        });
      return paused === undefined
        ? this.#skipOutcome(runId)
        : { status: "paused", runId, reason };
    } finally {
      await runs.releaseClaim(runId, claimToken).catch((error: unknown) => {
        this.#onError?.(error);
      });
    }
  }

  async #process(
    run: PaperRunRow,
    claimToken: string,
  ): Promise<PaperLiveTickOutcome> {
    const owner = run.owner_id;
    const ledger = new PaperLedgerRepo(this.#db);
    const version = await new PaperStrategiesRepo(this.#db).versionById(
      owner,
      run.strategy_version_id,
    );
    if (version === undefined) {
      throw new Error("paper strategy version not found");
    }
    const definition = version.definition as PaperStrategyDefinition;
    const semantic = validatePaperStrategyDefinition(definition);
    if (semantic.length > 0) {
      throw new Error("invalid strategy definition in live run");
    }
    const universe = run.universe as PaperUniverseSnapshot;
    const assets = definition.assets.map((asset) => asset.trim().toUpperCase());
    const step = INTERVAL_MS[definition.interval];

    const checkpoint = await ledger.latestCheckpoint(owner, run.id);
    const state =
      checkpoint === undefined ? undefined : parseCheckpoint(checkpoint.state);
    const tickNow = this.#now();
    // Corte inicial nasce da criação do run, não do primeiro tick: um
    // processo que só sobe uma hora depois não pode transformar a primeira
    // hora avaliada em warmup silencioso.
    const evaluateFromMs = state
      ? Date.parse(state.evaluateFrom)
      : Math.ceil(run.created_at.getTime() / step) * step;

    // Guarda transacional do claim: lock da linha do run confere status e
    // token deste tick. Pause/stop serializa antes ou depois do tick —
    // nunca no meio; sem o claim, a escrita inteira é descartada.
    const assertClaimed = async (tx: Transaction<DB>): Promise<void> => {
      const locked = await tx
        .selectFrom("paper_runs")
        .selectAll()
        .where("id", "=", run.id)
        .where("status", "=", "running")
        .where("claim_owner", "=", claimToken)
        .forUpdate()
        .executeTakeFirst();
      if (locked === undefined) throw new DiscardedTick();
    };

    const merged = new Map<string, PaperCandle[]>();
    let newCandles = 0;
    for (const asset of assets) {
      const previous = state?.candles[asset] ?? [];
      const previousLast = state?.lastCandleAt[asset];
      // Seed alinhado com MAX-1 intervalos: `floor - MAX*step` deixaria
      // `tickNow - since` acima do teto em qualquer minuto não-alinhado e o
      // primeiro tick pausaria antes de buscar um candle sequer.
      const sinceMs = previousLast
        ? Date.parse(previousLast)
        : Math.floor(tickNow.getTime() / step) * step -
          (MAX_CANDLES - 1) * step;
      if (tickNow.getTime() - sinceMs > MAX_CANDLES * step) {
        throw new PauseTick("stale_market_data");
      }
      let fetched;
      try {
        fetched = await this.#marketData.fetchCandles(
          universe,
          asset,
          definition.interval,
          new Date(sinceMs),
          tickNow,
          AbortSignal.timeout(this.#fetchTimeoutMs),
        );
      } catch {
        throw new PauseTick("market_data_unavailable");
      }
      if (
        fetched.asset.toUpperCase() !== asset ||
        fetched.interval !== definition.interval
      ) {
        throw new PauseTick("market_data_unavailable");
      }
      const byTimestamp = new Map(previous.map((c) => [c.timestamp, c]));
      const previousLastMs =
        previousLast === undefined ? undefined : Date.parse(previousLast);
      for (const candle of fetched.candles) {
        const at = Date.parse(candle.timestamp);
        if (!Number.isFinite(at) || at % step !== 0) {
          throw new PauseTick("market_data_unavailable");
        }
        // Histórico já processado é imutável: duplicata não reescreve candle.
        if (previousLastMs !== undefined && at <= previousLastMs) continue;
        byTimestamp.set(candle.timestamp, candle);
      }
      const candles = [...byTimestamp.values()].sort(
        (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp),
      );
      // Política do seed (ADR-0014): cobertura completa desde o início da
      // janela pedida. Série que começa depois disso é história truncada
      // (ativo sem 719h de pregão ou provedor que amostrou tarde) — pausar
      // visível em vez de aquecer indicador recursivo sobre um começo que
      // os ticks seguintes nunca vão buscar de novo.
      if (
        previousLastMs === undefined &&
        candles[0] !== undefined &&
        Date.parse(candles[0].timestamp) !== sinceMs
      ) {
        throw new PauseTick("stale_market_data");
      }
      merged.set(asset, candles);
      newCandles += candles.length - previous.length;
    }

    const latestByAsset = new Map<string, number>();
    for (const asset of assets) {
      const candles = merged.get(asset)!;
      const latest = candles.at(-1);
      if (latest === undefined) throw new PauseTick("stale_market_data");
      const latestMs = Date.parse(latest.timestamp);
      latestByAsset.set(asset, latestMs);
      // Continuidade da série inteira, warmup incluído: indicador recursivo
      // (EMA/RSI) sobre história com slot faltante no meio é outro número.
      for (let i = 1; i < candles.length; i++) {
        if (
          Date.parse(candles[i]!.timestamp) -
            Date.parse(candles[i - 1]!.timestamp) !==
          step
        ) {
          throw new PauseTick("stale_market_data");
        }
      }
      // Mesmo critério do `stale` do provedor: um slot fechado de atraso é
      // tolerado; dois ou mais pausam sem avançar o checkpoint.
      if (tickNow.getTime() - (latestMs + step) > step) {
        throw new PauseTick("stale_market_data");
      }
      if (latestMs >= evaluateFromMs) {
        const present = new Set(candles.map((c) => Date.parse(c.timestamp)));
        for (let slot = evaluateFromMs; slot <= latestMs; slot += step) {
          if (!present.has(slot)) throw new PauseTick("stale_market_data");
        }
      }
    }

    // Fronteira comum: o replay só enxerga até o candle mais antigo entre
    // os ativos. Um ativo atrasado um slot não pode deixar o outro
    // persistir fill calculado sem o candle que, ao chegar, reescreve a
    // sequência de caixa e a quantidade desse fill. Candles além da
    // fronteira ficam no checkpoint para o próximo tick.
    const commonLatestMs = Math.min(...latestByAsset.values());

    if (state !== undefined && newCandles <= 0) {
      await withTx(this.#db, async (tx) => {
        await assertClaimed(tx);
        await new PaperLedgerRepo(tx).touchMarketData(owner, run.id, tickNow);
      });
      return { status: "no_new_candles", runId: run.id };
    }

    // gaps/stale vazios são constatados acima (continuidade + atraso
    // pausam o tick), não copiados do provedor: o checkpoint nunca guarda
    // série descontínua.
    const result = runPaperBacktest({
      definition,
      series: assets.map((asset) => ({
        asset,
        interval: definition.interval,
        candles: merged
          .get(asset)!
          .filter((c) => Date.parse(c.timestamp) <= commonLatestMs),
        gaps: [],
        stale: false,
      })),
      config: {
        startingBalance: num(run.starting_balance),
        feeBps: num(run.fee_bps),
        slippageBps: num(run.slippage_bps),
      },
      evaluateFrom: new Date(evaluateFromMs).toISOString(),
    });

    const nextState: LiveCheckpointState = {
      processedThrough: new Date(commonLatestMs).toISOString(),
      evaluateFrom: new Date(evaluateFromMs).toISOString(),
      candles: Object.fromEntries(assets.map((a) => [a, merged.get(a)!])),
      lastCandleAt: Object.fromEntries(
        assets.map((a) => [a, merged.get(a)!.at(-1)!.timestamp]),
      ),
    };
    const seq = (checkpoint?.seq ?? -1) + 1;

    await withTx(this.#db, async (tx) => {
      await assertClaimed(tx);

      const txLedger = new PaperLedgerRepo(tx);
      const fillByOrder = new Map(result.fills.map((f) => [f.orderId, f]));
      // Só fills além da fronteira já commitada vão ao ledger: o replay
      // reemite o histórico, mas ele já está persistido (chaves idempotentes
      // continuam como rede de segurança para o tick que falhou no meio).
      const committedThrough =
        state?.processedThrough !== undefined
          ? Date.parse(state.processedThrough)
          : null;
      const newRows = result.orders.flatMap((order) => {
        const fill = fillByOrder.get(order.id)!;
        if (
          committedThrough !== null &&
          Date.parse(fill.candleTs) <= committedThrough
        )
          return [];
        return [
          {
            order: {
              side: order.side,
              type: order.type,
              asset: order.asset,
              quantity: fill.quantity,
              limitPrice: order.limitPrice ?? null,
              // Níveis do mesmo candle (GRID/DCA) não podem colidir na chave.
              idempotencyKey: `live:${order.asset}:${order.side}:${order.decidedCandle}${order.level ? `:${order.level}` : ""}`,
              decidedCandle: order.decidedCandle,
            },
            fill: {
              asset: fill.asset,
              quantity: fill.quantity,
              price: fill.price,
              fee: fill.fee,
              candleTs: fill.candleTs,
            },
          },
        ];
      });
      await txLedger.recordFilledOrders(owner, run.id, newRows);
      await txLedger.initPortfolioIfAbsent(
        owner,
        run.id,
        num(run.starting_balance),
      );
      await txLedger.setCash(owner, run.id, result.cash);
      for (const asset of assets) {
        await txLedger.setHolding(
          owner,
          run.id,
          asset,
          result.holdings[asset] ?? 0,
        );
      }
      await txLedger.saveMetrics(owner, run.id, {
        equityCurve: result.equityCurve,
        netReturn: result.metrics.netReturn,
        maxDrawdown: result.metrics.maxDrawdown,
        winRate: result.metrics.winRate,
        tradeCount: result.metrics.tradeCount,
        feesTotal: result.metrics.feesTotal,
      });
      await txLedger.saveCheckpoint(owner, run.id, seq, nextState);
      await txLedger.touchMarketData(owner, run.id, tickNow);
    });

    return {
      status: "processed",
      runId: run.id,
      processedThrough: new Date(commonLatestMs).toISOString(),
      newCandles,
    };
  }
}
