/**
 * @fileoverview Estratégias de paper-trading: CRUD do dono e versões
 * imutáveis. Editar regras insere uma versão nova, nunca UPDATE — os runs
 * pinnam `strategy_version_id` e a história fica reproduzível.
 * @module api/db/repos/paper-strategies
 */

import type { Kysely } from "kysely";
import { sql } from "kysely";
import type {
  DB,
  PaperStrategyRow,
  PaperStrategyVersionRow,
} from "../schema.js";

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
   * Anexa a próxima versão (`max + 1`) numa única instrução.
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
    return this.db
      .insertInto("paper_strategy_versions")
      .columns([
        "strategy_id",
        "version_no",
        "definition",
        "indicator_set_version",
      ])
      .expression((eb) =>
        eb
          .selectFrom("paper_strategies")
          .select([
            "id as strategy_id",
            (qb) =>
              qb
                .selectFrom("paper_strategy_versions as v")
                .select(
                  sql<number>`coalesce(max("v"."version_no"), 0) + 1`.as(
                    "next",
                  ),
                )
                .whereRef("v.strategy_id", "=", "paper_strategies.id")
                .as("version_no"),
            eb.val(JSON.stringify(input.definition)).as("definition"),
            eb.val(input.indicatorSetVersion).as("indicator_set_version"),
          ])
          .where("paper_strategies.id", "=", strategyId)
          .where("paper_strategies.owner_id", "=", ownerId),
      )
      .returningAll()
      .executeTakeFirst();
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
}
