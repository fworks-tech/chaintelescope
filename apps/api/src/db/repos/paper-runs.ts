/**
 * @fileoverview Runs de paper-trading: criação idempotente e máquina de
 * estados. O run pinna versão da estratégia, universo, intervalo, datas e
 * premissas — repetir o input produz o mesmo ledger.
 * @module api/db/repos/paper-runs
 */

import type { Kysely, Updateable } from "kysely";
import { assertPaperRunTransition } from "../../paper-trading/state-machine.js";
import type {
  DB,
  PaperRunKind,
  PaperRunRow,
  PaperRunStatus,
} from "../schema.js";

const TERMINAL: ReadonlySet<PaperRunStatus> = new Set([
  "completed",
  "stopped",
  "failed",
  "cancelled",
]);

export interface NewPaperRun {
  readonly strategyVersionId: string;
  readonly kind: PaperRunKind;
  readonly interval: "1h" | "1d";
  readonly dateFrom?: string | null;
  readonly dateTo?: string | null;
  readonly startingBalance: number | string;
  readonly feeBps: number | string;
  readonly slippageBps: number | string;
  readonly dataSource?: string;
  /** `PaperUniverseSnapshot` pinnado na criação. */
  readonly universe: unknown;
  readonly idempotencyKey?: string | null;
}

export interface ListPaperRunsOptions {
  readonly status?: PaperRunStatus;
  readonly limit?: number;
}

const DEFAULT_LIMIT = 50;

export class PaperRunsRepo {
  constructor(private readonly db: Kysely<DB>) {}

  /**
   * Cria o run; com `idempotencyKey`, o replay devolve o run existente em
   * vez de duplicar.
   *
   * @param {string} ownerId - Dono do run.
   * @param {NewPaperRun} input - Versão pinnada, premissas e universo.
   * @returns {Promise<PaperRunRow>} O run novo ou o já existente.
   */
  async create(ownerId: string, input: NewPaperRun): Promise<PaperRunRow> {
    // O FK só garante que a versão existe; o dono da estratégia é conferido aqui.
    const version = await this.db
      .selectFrom("paper_strategy_versions as v")
      .innerJoin("paper_strategies as s", "s.id", "v.strategy_id")
      .select("v.id")
      .where("v.id", "=", input.strategyVersionId)
      .where("s.owner_id", "=", ownerId)
      .executeTakeFirst();
    if (!version) throw new Error("paper strategy version not found");

    // Chave vazia não identifica nada: mesmo tratamento de `null` no insert e no replay.
    const idempotencyKey = input.idempotencyKey || null;
    const row = await this.db
      .insertInto("paper_runs")
      .values({
        owner_id: ownerId,
        strategy_version_id: input.strategyVersionId,
        kind: input.kind,
        interval: input.interval,
        date_from: input.dateFrom ?? null,
        date_to: input.dateTo ?? null,
        starting_balance: input.startingBalance,
        fee_bps: input.feeBps,
        slippage_bps: input.slippageBps,
        data_source: input.dataSource ?? "kraken",
        universe: JSON.stringify(input.universe),
        idempotency_key: idempotencyKey,
      })
      .onConflict((oc) =>
        idempotencyKey
          ? oc.columns(["owner_id", "idempotency_key"]).doNothing()
          : oc.columns(["id"]).doNothing(),
      )
      .returningAll()
      .executeTakeFirst();
    if (row) return row;
    if (idempotencyKey === null) {
      throw new Error("paper run insert returned no row");
    }
    return (await this.db
      .selectFrom("paper_runs")
      .selectAll()
      .where("owner_id", "=", ownerId)
      .where("idempotency_key", "=", idempotencyKey)
      .executeTakeFirstOrThrow()) as PaperRunRow;
  }

  /**
   * @param {string} ownerId - Dono do run.
   * @param {string} key - Chave de idempotência do submit.
   * @returns {Promise<PaperRunRow | undefined>} O run já criado com a chave.
   */
  byIdempotencyKey(ownerId: string, key: string) {
    return this.db
      .selectFrom("paper_runs")
      .selectAll()
      .where("owner_id", "=", ownerId)
      .where("idempotency_key", "=", key)
      .executeTakeFirst();
  }

  /**
   * Reconciliação de boot: backtest roda síncrono na requisição, então
   * `pending`/`running` velho demais é órfão de processo morto — ninguém
   * retoma. O corte por idade é o lease: deploy rolante sobe o processo
   * novo com o antigo ainda executando, e um run vivo nunca passa do
   * timeout de mercado (30s), bem abaixo dos 10min usados pela rota.
   *
   * @param {string} reason - `failure_reason` gravado.
   * @param {number} olderThanMs - Só falha quem passou disto desde a criação.
   * @returns {Promise<number>} Quantas linhas foram encerradas.
   */
  async failOrphanedBacktests(
    reason: string,
    olderThanMs: number,
  ): Promise<number> {
    const result = await this.db
      .updateTable("paper_runs")
      .set({
        status: "failed",
        failure_reason: reason,
        finished_at: new Date(),
      })
      .where("kind", "=", "backtest")
      .where("status", "in", ["pending", "running"])
      .where("created_at", "<", new Date(Date.now() - olderThanMs))
      .executeTakeFirst();
    return Number(result.numUpdatedRows);
  }

  /**
   * @param {string} ownerId - Dono do run.
   * @param {string} id - UUID do run.
   * @returns {Promise<PaperRunRow | undefined>} O run, se for do dono.
   */
  byId(ownerId: string, id: string): Promise<PaperRunRow | undefined> {
    return this.db
      .selectFrom("paper_runs")
      .selectAll()
      .where("id", "=", id)
      .where("owner_id", "=", ownerId)
      .executeTakeFirst();
  }

  /** @param {string} ownerId - Dono dos runs. */
  list(
    ownerId: string,
    options: ListPaperRunsOptions = {},
  ): Promise<PaperRunRow[]> {
    let query = this.db
      .selectFrom("paper_runs")
      .selectAll()
      .where("owner_id", "=", ownerId);
    if (options.status !== undefined) {
      query = query.where("status", "=", options.status);
    }
    return query
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .limit(options.limit ?? DEFAULT_LIMIT)
      .execute();
  }

  /**
   * Transição otimista: só atualiza se o run estiver no estado esperado e
   * for do dono.
   *
   * @param {string} ownerId - Dono do run.
   * @param {string} id - UUID do run.
   * @param {PaperRunStatus} from - Estado exigido.
   * @param {PaperRunStatus} to - Estado destino.
   * @returns {Promise<PaperRunRow | undefined>} A linha nova, ou `undefined`
   *   se o run não estiver em `from` ou não for do dono.
   */
  transition(
    ownerId: string,
    id: string,
    from: PaperRunStatus,
    to: PaperRunStatus,
    patch: { failureReason?: string } = {},
  ): Promise<PaperRunRow | undefined> {
    assertPaperRunTransition(from, to);

    const values: Updateable<DB["paper_runs"]> = { status: to };
    if (TERMINAL.has(to)) {
      values.finished_at = new Date();
    } else {
      values.finished_at = null;
      values.failure_reason = null;
      if (to === "running") values.started_at = new Date();
      if (to === "pending") values.started_at = null;
    }
    if (patch.failureReason !== undefined) {
      values.failure_reason = patch.failureReason;
    }

    // `paused` é só do live; um backtest não tem o que pausar.
    let query = this.db
      .updateTable("paper_runs")
      .set(values)
      .where("id", "=", id)
      .where("owner_id", "=", ownerId)
      .where("status", "=", from);
    if (to === "paused") query = query.where("kind", "=", "live");
    return query.returningAll().executeTakeFirst();
  }

  /**
   * @param {string} ownerId - Dono do run.
   * @param {string} id - UUID do run.
   * @returns {Promise<boolean>} `true` se uma linha foi removida, com o
   *   ledger junto (CASCADE).
   */
  async remove(ownerId: string, id: string): Promise<boolean> {
    const result = await this.db
      .deleteFrom("paper_runs")
      .where("id", "=", id)
      .where("owner_id", "=", ownerId)
      .executeTakeFirst();
    return Number(result.numDeletedRows) > 0;
  }
}
