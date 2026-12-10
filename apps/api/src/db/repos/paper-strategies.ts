/**
 * @fileoverview Estratégias de paper-trading: CRUD do dono e versões
 * imutáveis. Editar regras insere uma versão nova, nunca UPDATE — os runs
 * pinnam `strategy_version_id` e a história fica reproduzível.
 * @module api/db/repos/paper-strategies
 */

import type { Kysely } from "kysely";
import type {
  DB,
  PaperStrategyRow,
  PaperStrategyVersionRow,
} from "../schema.js";
import { withTx } from "../tx.js";

export interface NewPaperStrategy {
  readonly name: string;
  readonly description?: string;
}

export interface PaperStrategyPatch {
  readonly name?: string;
  readonly description?: string;
  readonly enabled?: boolean;
}

export interface NewPaperStrategyVersion {
  /** Definição validada pelo builder (#223): ativos, intervalo, regras. */
  readonly definition: unknown;
  readonly indicatorSetVersion: string;
}

export class PaperStrategiesRepo {
  constructor(private readonly db: Kysely<DB>) {}

  /**
   * @param {string} ownerId - Dono da estratégia.
   * @param {NewPaperStrategy} input - Nome e descrição opcional.
   * @returns {Promise<PaperStrategyRow | undefined>} A linha, ou `undefined`
   *   se o dono já tiver estratégia com esse nome.
   */
  create(
    ownerId: string,
    input: NewPaperStrategy,
  ): Promise<PaperStrategyRow | undefined> {
    return this.db
      .insertInto("paper_strategies")
      .values({
        owner_id: ownerId,
        name: input.name,
        description: input.description ?? "",
      })
      .onConflict((oc) => oc.columns(["owner_id", "name"]).doNothing())
      .returningAll()
      .executeTakeFirst();
  }

  /**
   * @param {string} ownerId - Dono da estratégia.
   * @param {string} id - UUID da estratégia.
   * @returns {Promise<PaperStrategyRow | undefined>} A linha, se for do dono.
   */
  byId(ownerId: string, id: string): Promise<PaperStrategyRow | undefined> {
    return this.db
      .selectFrom("paper_strategies")
      .selectAll()
      .where("id", "=", id)
      .where("owner_id", "=", ownerId)
      .executeTakeFirst();
  }

  /** @param {string} ownerId - Dono das estratégias. */
  list(ownerId: string): Promise<PaperStrategyRow[]> {
    return this.db
      .selectFrom("paper_strategies")
      .selectAll()
      .where("owner_id", "=", ownerId)
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .execute();
  }

  /**
   * @param {string} ownerId - Dono da estratégia.
   * @param {string} id - UUID da estratégia.
   * @param {PaperStrategyPatch} patch - Campos a atualizar.
   * @returns {Promise<PaperStrategyRow | undefined>} A linha nova, ou
   *   `undefined` se não for do dono.
   */
  update(
    ownerId: string,
    id: string,
    patch: PaperStrategyPatch,
  ): Promise<PaperStrategyRow | undefined> {
    if (
      patch.name === undefined &&
      patch.description === undefined &&
      patch.enabled === undefined
    ) {
      return this.byId(ownerId, id);
    }
    return this.db
      .updateTable("paper_strategies")
      .set({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.description !== undefined
          ? { description: patch.description }
          : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        updated_at: new Date(),
      })
      .where("id", "=", id)
      .where("owner_id", "=", ownerId)
      .returningAll()
      .executeTakeFirst();
  }

  /**
   * @param {string} ownerId - Dono da estratégia.
   * @param {string} id - UUID da estratégia.
   * @returns {Promise<boolean>} `true` se uma linha foi removida. Os runs
   *   caem junto (CASCADE) — deletar estratégia apaga o histórico.
   */
  async remove(ownerId: string, id: string): Promise<boolean> {
    const result = await this.db
      .deleteFrom("paper_strategies")
      .where("id", "=", id)
      .where("owner_id", "=", ownerId)
      .executeTakeFirst();
    return Number(result.numDeletedRows) > 0;
  }

  /**
   * Anexa a próxima versão (`max + 1`) sob lock da linha da estratégia, para
   * duas chamadas concorrentes não disputarem o mesmo `version_no`.
   *
   * @param {string} ownerId - Dono da estratégia.
   * @param {string} strategyId - UUID da estratégia.
   * @param {NewPaperStrategyVersion} input - Definição e versão dos indicadores.
   * @returns {Promise<PaperStrategyVersionRow | undefined>} A versão, ou
   *   `undefined` se a estratégia não for do dono.
   */
  addVersion(
    ownerId: string,
    strategyId: string,
    input: NewPaperStrategyVersion,
  ): Promise<PaperStrategyVersionRow | undefined> {
    return withTx(this.db, async (tx) => {
      const owned = await tx
        .selectFrom("paper_strategies")
        .select("id")
        .where("id", "=", strategyId)
        .where("owner_id", "=", ownerId)
        .forUpdate()
        .executeTakeFirst();
      if (!owned) return undefined;

      const latest = await tx
        .selectFrom("paper_strategy_versions")
        .select((eb) => eb.fn.max<number>("version_no").as("max"))
        .where("strategy_id", "=", strategyId)
        .executeTakeFirst();

      return tx
        .insertInto("paper_strategy_versions")
        .values({
          strategy_id: strategyId,
          version_no: Number(latest?.max ?? 0) + 1,
          definition: JSON.stringify(input.definition),
          indicator_set_version: input.indicatorSetVersion,
        })
        .returningAll()
        .executeTakeFirst();
    });
  }

  /**
   * @param {string} ownerId - Dono da estratégia.
   * @param {string} strategyId - UUID da estratégia.
   * @returns {Promise<PaperStrategyVersionRow[]>} Versões em ordem crescente.
   */
  versions(
    ownerId: string,
    strategyId: string,
  ): Promise<PaperStrategyVersionRow[]> {
    return this.db
      .selectFrom("paper_strategy_versions as v")
      .selectAll("v")
      .innerJoin("paper_strategies as s", "s.id", "v.strategy_id")
      .where("v.strategy_id", "=", strategyId)
      .where("s.owner_id", "=", ownerId)
      .orderBy("v.version_no", "asc")
      .execute();
  }

  /**
   * @param {string} ownerId - Dono da estratégia.
   * @param {string} versionId - UUID da versão.
   * @returns {Promise<PaperStrategyVersionRow | undefined>} A versão, se for
   *   de uma estratégia do dono.
   */
  versionById(ownerId: string, versionId: string) {
    return this.db
      .selectFrom("paper_strategy_versions as v")
      .selectAll("v")
      .innerJoin("paper_strategies as s", "s.id", "v.strategy_id")
      .where("v.id", "=", versionId)
      .where("s.owner_id", "=", ownerId)
      .executeTakeFirst();
  }

  /**
   * Página de versões por `version_no` crescente a partir de um cursor.
   *
   * @param {string} ownerId - Dono da estratégia.
   * @param {string} strategyId - UUID da estratégia.
   * @param {number} limit - Máximo de linhas (o chamador pede `limit + 1`).
   * @param {number} [afterVersionNo] - Versões estritamente acima disto.
   */
  versionsPage(
    ownerId: string,
    strategyId: string,
    limit: number,
    afterVersionNo?: number,
  ) {
    let query = this.db
      .selectFrom("paper_strategy_versions as v")
      .selectAll("v")
      .innerJoin("paper_strategies as s", "s.id", "v.strategy_id")
      .where("v.strategy_id", "=", strategyId)
      .where("s.owner_id", "=", ownerId);
    if (afterVersionNo !== undefined) {
      query = query.where("v.version_no", ">", afterVersionNo);
    }
    return query.orderBy("v.version_no", "asc").limit(limit).execute();
  }
}
