/**
 * @fileoverview Runs de paper-trading: criação idempotente e máquina de
 * estados. O run pinna versão da estratégia, universo, intervalo, datas e
 * premissas — repetir o input produz o mesmo ledger.
 * @module api/db/repos/paper-runs
 */

import type { Kysely, Updateable } from "kysely";
import { sql } from "kysely";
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
  /** Filtro aplicado antes do LIMIT, senão runs do outro kind o escondem. */
  readonly kind?: PaperRunKind;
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
   * Renova o lease de execução (`started_at` como heartbeat): quem executa
   * chama periodicamente; processo morto para de chamar.
   *
   * @param {string} ownerId - Dono do run.
   * @param {string} id - UUID do run.
   */
  touchHeartbeat(ownerId: string, id: string): Promise<void> {
    return this.db
      .updateTable("paper_runs")
      .set({ started_at: new Date() })
      .where("id", "=", id)
      .where("owner_id", "=", ownerId)
      .where("status", "=", "running")
      .execute()
      .then(() => undefined);
  }

  /**
   * Runs live `running` de todos os donos, mais antigos primeiro. Uso
   * interno do runner (#219): o worker precisa enxergar além do dono, e o
   * claim exclusivo abaixo é o que impede dois workers no mesmo run.
   *
   * @param {number} limit - Máximo de runs devolvidos.
   * @param {{ createdAtText: string; id: string }} [after] - Cursor keyset
   *   da página anterior: sem ele, ticks bem-sucedidos (que não mudam
   *   estado nem ordem) fazem o poller reprocessar sempre os mesmos dez
   *   runs. O instante viaja como texto do Postgres (`created_at::text`)
   *   porque `now()` tem microssegundos que um `Date` JS perde — com a
   *   precisão truncada, a linha de fronteira passava `> cursor` de novo e
   *   as páginas a repetiam (laço sem fim com página de tamanho 1).
   * @returns {Promise<PaperRunRow[]>} Os runs ativos elegíveis a tick.
   */
  listActiveLiveRuns(
    limit = 10,
    after?: { createdAtText: string; id: string },
  ): Promise<(PaperRunRow & { created_at_text: string })[]> {
    let query = this.db
      .selectFrom("paper_runs")
      .selectAll()
      .select(sql<string>`created_at::text`.as("created_at_text"))
      .where("kind", "=", "live")
      .where("status", "=", "running");
    if (after !== undefined) {
      query = query.where(
        sql<boolean>`(created_at, id) > (${after.createdAtText}::timestamptz, ${after.id}::uuid)`,
      );
    }
    return query
      .orderBy("created_at", "asc")
      .orderBy("id", "asc")
      .limit(limit)
      .execute() as Promise<(PaperRunRow & { created_at_text: string })[]>;
  }

  /**
   * Reclama um run live para este worker com lease (ADR-0014). Um único
   * UPDATE condicional: o Postgres serializa os competidores e só quem
   * enxerga claim livre/vencido atualiza — os demais recebem `undefined`.
   *
   * @param {string} id - UUID do run.
   * @param {string} claimToken - Token único desta aquisição (um por tick:
   *   pause+resume do dono não pode deixar o tick antigo escrevendo com o
   *   claim do novo; ver `pauseLiveIfClaimed`).
   * @param {number} leaseMs - Duração do lease em ms.
   * @param {Date} [now] - Relógio injetável dos testes.
   * @returns {Promise<PaperRunRow | undefined>} O run reclamado, se venceu.
   */
  claimLiveRun(
    id: string,
    claimToken: string,
    leaseMs: number,
    now: Date = new Date(),
  ): Promise<PaperRunRow | undefined> {
    return this.db
      .updateTable("paper_runs")
      .set({
        claim_owner: claimToken,
        claim_expires_at: new Date(now.getTime() + leaseMs),
      })
      .where("id", "=", id)
      .where("kind", "=", "live")
      .where("status", "=", "running")
      .where((eb) =>
        eb.or([
          eb("claim_expires_at", "is", null),
          eb("claim_expires_at", "<=", now),
        ]),
      )
      .returningAll()
      .executeTakeFirst() as Promise<PaperRunRow | undefined>;
  }

  /**
   * Libera o claim só se ele ainda for deste token (outro tick já pode tê-lo
   * reclamado após pause+resume ou vencimento do lease).
   *
   * @param {string} id - UUID do run.
   * @param {string} claimToken - Token desta aquisição.
   */
  async releaseClaim(id: string, claimToken: string): Promise<void> {
    await this.db
      .updateTable("paper_runs")
      .set({ claim_owner: null, claim_expires_at: null })
      .where("id", "=", id)
      .where("claim_owner", "=", claimToken)
      .execute();
  }

  /**
   * Pausa por falha do tick somente se este tick ainda detém o claim: um
   * fetch que falhou durante pause+resume não pode pausar o run já
   * retomado (nem limpar o claim) do tick seguinte.
   *
   * @param {string} ownerId - Dono do run.
   * @param {string} id - UUID do run.
   * @param {string} claimToken - Token desta aquisição.
   * @param {string} reason - `failure_reason` gravado.
   * @returns {Promise<PaperRunRow | undefined>} O run pausado, se o claim era nosso.
   */
  pauseLiveIfClaimed(
    ownerId: string,
    id: string,
    claimToken: string,
    reason: string,
  ): Promise<PaperRunRow | undefined> {
    return this.db
      .updateTable("paper_runs")
      .set({
        status: "paused",
        failure_reason: reason,
        finished_at: null,
        claim_owner: null,
        claim_expires_at: null,
      })
      .where("id", "=", id)
      .where("owner_id", "=", ownerId)
      .where("kind", "=", "live")
      .where("status", "=", "running")
      .where("claim_owner", "=", claimToken)
      .returningAll()
      .executeTakeFirst() as Promise<PaperRunRow | undefined>;
  }

  /**
   * Reconciliação de boot: backtest roda síncrono na requisição, então
   * `pending`/`running` velho demais é órfão de processo morto — ninguém
   * retoma. O corte é sobre o lease (`started_at` renovado por heartbeat
   * de quem executa; `created_at` enquanto `pending`): deploy rolante com
   * o processo antigo vivo não perde o run, porque o heartbeat o mantém
   * quente mesmo se a persistência travar num lock.
   *
   * @param {string} reason - `failure_reason` gravado.
   * @param {number} olderThanMs - Só falha quem passou disto sem heartbeat.
   * @returns {Promise<number>} Quantas linhas foram encerradas.
   */
  async failOrphanedBacktests(
    reason: string,
    olderThanMs: number,
  ): Promise<number> {
    const cutoff = new Date(Date.now() - olderThanMs);
    const result = await this.db
      .updateTable("paper_runs")
      .set({
        status: "failed",
        failure_reason: reason,
        finished_at: new Date(),
      })
      .where("kind", "=", "backtest")
      .where("status", "in", ["pending", "running"])
      .where(sql<boolean>`coalesce(started_at, created_at) < ${cutoff}`)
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
    if (options.kind !== undefined) {
      query = query.where("kind", "=", options.kind);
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
    // Claim do live é por-tick: qualquer transição (inclusive reentrar em
    // `running` pelo resume) devolve o run sem dono para o próximo claim.
    values.claim_owner = null;
    values.claim_expires_at = null;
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
