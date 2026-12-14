/**
 * @fileoverview Ledger virtual do paper-trading: carteira, posições, ordens,
 * fills, checkpoints e métricas. Toda leitura/escrita confere o dono via
 * `paper_runs` — tabelas filhas não carregam `owner_id`.
 * @module api/db/repos/paper-ledger
 */

import type { Kysely, Selectable } from "kysely";
import { sql } from "kysely";
import type {
  DB,
  PaperFillRow,
  PaperOrderRow,
  PaperOrderSide,
  PaperOrderStatus,
  PaperOrderType,
  PaperRunRow,
} from "../schema.js";

export interface NewPaperOrder {
  readonly side: PaperOrderSide;
  readonly type: PaperOrderType;
  readonly asset: string;
  readonly quantity: number | string;
  readonly limitPrice?: number | string | null;
  readonly idempotencyKey: string;
  readonly decidedCandle?: string | null;
}

export interface NewPaperFill {
  readonly asset: string;
  readonly quantity: number | string;
  readonly price: number | string;
  readonly fee: number | string;
  readonly candleTs: string;
}

/** Leitura do detalhe live num único snapshot (ver `liveSnapshot`). */
export interface PaperLiveSnapshot {
  readonly run: PaperRunRow;
  readonly portfolio: Selectable<DB["paper_portfolios"]> | undefined;
  readonly holdings: Selectable<DB["paper_holdings"]>[];
  readonly metrics: Selectable<DB["paper_run_metrics"]> | undefined;
  readonly checkpoint: Selectable<DB["paper_checkpoints"]> | undefined;
}

export interface PaperRunMetrics {
  readonly equityCurve: unknown;
  readonly netReturn: number | string;
  readonly maxDrawdown: number | string;
  readonly winRate: number | string;
  readonly tradeCount: number;
  readonly feesTotal: number | string;
}

async function ownedRunId(
  db: Kysely<DB>,
  ownerId: string,
  runId: string,
): Promise<string | undefined> {
  const row = await db
    .selectFrom("paper_runs")
    .select("id")
    .where("id", "=", runId)
    .where("owner_id", "=", ownerId)
    .executeTakeFirst();
  return row?.id;
}

export class PaperLedgerRepo {
  constructor(private readonly db: Kysely<DB>) {}

  /**
   * @param {string} ownerId - Dono do run.
   * @param {string} runId - UUID do run.
   * @param {number | string} cash - Saldo inicial virtual.
   */
  async initPortfolio(
    ownerId: string,
    runId: string,
    cash: number | string,
  ): Promise<void> {
    if ((await ownedRunId(this.db, ownerId, runId)) === undefined) {
      throw new Error("paper run not found");
    }
    await this.db
      .insertInto("paper_portfolios")
      .values({ run_id: runId, cash })
      .execute();
  }

  /**
   * Variante idempotente do init: o tick do live chama a cada execução, e o
   * replay não pode trocar o caixa já persistido pelo saldo inicial.
   *
   * @param {string} ownerId - Dono do run.
   * @param {string} runId - UUID do run.
   * @param {number | string} cash - Saldo inicial virtual.
   */
  async initPortfolioIfAbsent(
    ownerId: string,
    runId: string,
    cash: number | string,
  ): Promise<void> {
    if ((await ownedRunId(this.db, ownerId, runId)) === undefined) {
      throw new Error("paper run not found");
    }
    await this.db
      .insertInto("paper_portfolios")
      .values({ run_id: runId, cash })
      .onConflict((oc) => oc.column("run_id").doNothing())
      .execute();
  }

  /** @param {string} ownerId - Dono do run. */
  portfolioByRun(ownerId: string, runId: string) {
    return this.db
      .selectFrom("paper_portfolios as p")
      .selectAll("p")
      .innerJoin("paper_runs as r", "r.id", "p.run_id")
      .where("p.run_id", "=", runId)
      .where("r.owner_id", "=", ownerId)
      .executeTakeFirst();
  }

  /** @param {string} ownerId - Dono do run. */
  async setCash(
    ownerId: string,
    runId: string,
    cash: number | string,
  ): Promise<void> {
    if ((await ownedRunId(this.db, ownerId, runId)) === undefined) {
      throw new Error("paper run not found");
    }
    await this.db
      .updateTable("paper_portfolios")
      .set({ cash, updated_at: new Date() })
      .where("run_id", "=", runId)
      .execute();
  }

  /** @param {string} ownerId - Dono do run. */
  async touchMarketData(
    ownerId: string,
    runId: string,
    at: Date,
  ): Promise<void> {
    if ((await ownedRunId(this.db, ownerId, runId)) === undefined) {
      throw new Error("paper run not found");
    }
    await this.db
      .updateTable("paper_portfolios")
      .set({ last_market_data_at: at, updated_at: new Date() })
      .where("run_id", "=", runId)
      .execute();
  }

  /** @param {string} ownerId - Dono do run. */
  holdingsByRun(ownerId: string, runId: string) {
    return this.db
      .selectFrom("paper_holdings as h")
      .selectAll("h")
      .innerJoin("paper_runs as r", "r.id", "h.run_id")
      .where("h.run_id", "=", runId)
      .where("r.owner_id", "=", ownerId)
      .execute();
  }

  /**
   * @param {string} ownerId - Dono do run.
   * @param {string} runId - UUID do run.
   */
  async setHolding(
    ownerId: string,
    runId: string,
    asset: string,
    quantity: number | string,
  ): Promise<void> {
    if ((await ownedRunId(this.db, ownerId, runId)) === undefined) {
      throw new Error("paper run not found");
    }
    await this.db
      .insertInto("paper_holdings")
      .values({ run_id: runId, asset, quantity })
      .onConflict((oc) =>
        oc.columns(["run_id", "asset"]).doUpdateSet({ quantity }),
      )
      .execute();
  }

  /**
   * Ordem idempotente: o replay com a mesma chave devolve a ordem existente.
   *
   * @param {string} ownerId - Dono do run.
   * @param {string} runId - UUID do run.
   */
  async placeOrder(
    ownerId: string,
    runId: string,
    input: NewPaperOrder,
  ): Promise<{ order: PaperOrderRow; created: boolean }> {
    if ((await ownedRunId(this.db, ownerId, runId)) === undefined) {
      throw new Error("paper run not found");
    }
    const inserted = await this.db
      .insertInto("paper_orders")
      .values({
        run_id: runId,
        side: input.side,
        type: input.type,
        asset: input.asset,
        quantity: input.quantity,
        limit_price: input.limitPrice ?? null,
        idempotency_key: input.idempotencyKey,
        decided_candle: input.decidedCandle ?? null,
      })
      .onConflict((oc) => oc.columns(["run_id", "idempotency_key"]).doNothing())
      .returningAll()
      .executeTakeFirst();
    if (inserted) return { order: inserted, created: true };
    const existing = await this.db
      .selectFrom("paper_orders")
      .selectAll()
      .where("run_id", "=", runId)
      .where("idempotency_key", "=", input.idempotencyKey)
      .executeTakeFirstOrThrow();
    return { order: existing, created: false };
  }

  /**
   * Persiste ordens já preenchidas em lotes (chunks de 500): um owner check,
   * inserts em massa idempotentes e um update de status por chunk — em vez
   * de ~5 statements seriais por fill (GRID 100 linhas × 720 candles).
   * Deve rodar dentro de uma transação do chamador.
   */
  async recordFilledOrders(
    ownerId: string,
    runId: string,
    rows: readonly { order: NewPaperOrder; fill: NewPaperFill }[],
  ): Promise<void> {
    if (rows.length === 0) return;
    if ((await ownedRunId(this.db, ownerId, runId)) === undefined) {
      throw new Error("paper run not found");
    }
    const CHUNK = 500;
    for (let start = 0; start < rows.length; start += CHUNK) {
      const chunk = rows.slice(start, start + CHUNK);
      const inserted = await this.db
        .insertInto("paper_orders")
        .values(
          chunk.map(({ order }) => ({
            run_id: runId,
            side: order.side,
            type: order.type,
            asset: order.asset,
            quantity: order.quantity,
            limit_price: order.limitPrice ?? null,
            idempotency_key: order.idempotencyKey,
            decided_candle: order.decidedCandle ?? null,
          })),
        )
        .onConflict((oc) =>
          oc.columns(["run_id", "idempotency_key"]).doNothing(),
        )
        .returning(["id", "idempotency_key"])
        .execute();
      const idByKey = new Map(inserted.map((r) => [r.idempotency_key, r.id]));
      const missing = chunk.filter(
        ({ order }) => !idByKey.has(order.idempotencyKey),
      );
      if (missing.length > 0) {
        const existing = await this.db
          .selectFrom("paper_orders")
          .select(["id", "idempotency_key"])
          .where("run_id", "=", runId)
          .where(
            "idempotency_key",
            "in",
            missing.map(({ order }) => order.idempotencyKey),
          )
          .execute();
        for (const row of existing) idByKey.set(row.idempotency_key, row.id);
      }
      // Todas as linhas do chunk contra a ordem resolvida — inclusive as
      // recém-inseridas: duas linhas com a mesma chave nova e quantidades
      // distintas inseririam uma ordem só e o fill duplicado cairia no
      // onConflict. Conflito aborta (a transação do chamador desfaz);
      // retry exato continua no-op. Mesmo contrato do caminho serial.
      const resolved = await this.db
        .selectFrom("paper_orders")
        .select(["idempotency_key", "asset", "quantity"])
        .where("run_id", "=", runId)
        .where(
          "idempotency_key",
          "in",
          chunk.map(({ order }) => order.idempotencyKey),
        )
        .execute();
      const resolvedByKey = new Map(
        resolved.map((row) => [row.idempotency_key, row]),
      );
      for (const { order } of chunk) {
        const stored = resolvedByKey.get(order.idempotencyKey);
        if (
          stored === undefined ||
          stored.asset !== order.asset ||
          Number(stored.quantity) !== order.quantity
        ) {
          throw new Error("paper fill does not match the order");
        }
      }
      await this.db
        .insertInto("paper_fills")
        .values(
          chunk.map(({ order, fill }) => ({
            order_id: idByKey.get(order.idempotencyKey)!,
            asset: fill.asset,
            quantity: fill.quantity,
            price: fill.price,
            fee: fill.fee,
            candle_ts: fill.candleTs,
          })),
        )
        .onConflict((oc) => oc.column("order_id").doNothing())
        .execute();
      await this.db
        .updateTable("paper_orders")
        .set({ status: "filled" })
        .where("run_id", "=", runId)
        .where("status", "=", "pending")
        .where(
          "id",
          "in",
          chunk.map(({ order }) => idByKey.get(order.idempotencyKey)!),
        )
        .execute();
    }
  }

  /** @param {string} ownerId - Dono do run. */
  orderById(ownerId: string, orderId: string) {
    return this.db
      .selectFrom("paper_orders as o")
      .selectAll("o")
      .innerJoin("paper_runs as r", "r.id", "o.run_id")
      .where("o.id", "=", orderId)
      .where("r.owner_id", "=", ownerId)
      .executeTakeFirst();
  }

  /** @param {string} ownerId - Dono do run. */
  ordersByRun(
    ownerId: string,
    runId: string,
    status?: PaperOrderStatus,
  ): Promise<PaperOrderRow[]> {
    let query = this.db
      .selectFrom("paper_orders as o")
      .selectAll("o")
      .innerJoin("paper_runs as r", "r.id", "o.run_id")
      .where("o.run_id", "=", runId)
      .where("r.owner_id", "=", ownerId);
    if (status !== undefined) {
      query = query.where("o.status", "=", status);
    }
    return query.orderBy("o.created_at", "asc").execute();
  }

  /**
   * @param {string} ownerId - Dono do run.
   * @param {string} orderId - UUID da ordem.
   */
  setOrderStatus(
    ownerId: string,
    orderId: string,
    from: PaperOrderStatus,
    to: PaperOrderStatus,
  ): Promise<PaperOrderRow | undefined> {
    return this.db
      .updateTable("paper_orders as o")
      .set({ status: to })
      .from("paper_runs as r")
      .whereRef("r.id", "=", "o.run_id")
      .where("o.id", "=", orderId)
      .where("r.owner_id", "=", ownerId)
      .where("o.status", "=", from)
      .returningAll("o")
      .executeTakeFirst();
  }

  /**
   * Um fill por ordem (MVP, sem parcial): o replay devolve o fill existente.
   *
   * @param {string} ownerId - Dono do run.
   * @param {string} orderId - UUID da ordem.
   */
  async recordFill(
    ownerId: string,
    orderId: string,
    input: NewPaperFill,
  ): Promise<{ fill: PaperFillRow; created: boolean }> {
    // Quantidade comparada como NUMERIC no banco: Number() equipara decimais
    // distintos ("1" vs "1.000000000000000001").
    const order = await this.db
      .selectFrom("paper_orders as o")
      .innerJoin("paper_runs as r", "r.id", "o.run_id")
      .selectAll("o")
      .select(
        sql<boolean>`o.quantity = ${input.quantity}::numeric`.as(
          "same_quantity",
        ),
      )
      .where("o.id", "=", orderId)
      .where("r.owner_id", "=", ownerId)
      .executeTakeFirst();
    if (!order) throw new Error("paper order not found");
    // MVP: um fill integral por ordem (#225) — nada de parcial ou outro ativo.
    if (order.asset !== input.asset || !order.same_quantity) {
      throw new Error("paper fill does not match the order");
    }
    const inserted = await this.db
      .insertInto("paper_fills")
      .values({
        order_id: orderId,
        asset: input.asset,
        quantity: input.quantity,
        price: input.price,
        fee: input.fee,
        candle_ts: input.candleTs,
      })
      .onConflict((oc) => oc.column("order_id").doNothing())
      .returningAll()
      .executeTakeFirst();
    if (inserted) return { fill: inserted, created: true };
    const existing = await this.db
      .selectFrom("paper_fills")
      .selectAll()
      .where("order_id", "=", orderId)
      .executeTakeFirstOrThrow();
    return { fill: existing, created: false };
  }

  /** @param {string} ownerId - Dono do run. */
  fillsByRun(ownerId: string, runId: string) {
    return this.db
      .selectFrom("paper_fills as f")
      .selectAll("f")
      .innerJoin("paper_orders as o", "o.id", "f.order_id")
      .innerJoin("paper_runs as r", "r.id", "o.run_id")
      .where("o.run_id", "=", runId)
      .where("r.owner_id", "=", ownerId)
      .orderBy("f.filled_at", "asc")
      .execute();
  }

  /**
   * @param {string} ownerId - Dono do run.
   * @param {string} runId - UUID do run.
   */
  async saveCheckpoint(
    ownerId: string,
    runId: string,
    seq: number,
    state: unknown,
  ): Promise<void> {
    if ((await ownedRunId(this.db, ownerId, runId)) === undefined) {
      throw new Error("paper run not found");
    }
    await this.db
      .insertInto("paper_checkpoints")
      .values({ run_id: runId, seq, state: JSON.stringify(state) })
      .onConflict((oc) =>
        oc.columns(["run_id", "seq"]).doUpdateSet({
          state: JSON.stringify(state),
        }),
      )
      .execute();
  }

  /** @param {string} ownerId - Dono do run. */
  latestCheckpoint(ownerId: string, runId: string) {
    return this.db
      .selectFrom("paper_checkpoints as c")
      .selectAll("c")
      .innerJoin("paper_runs as r", "r.id", "c.run_id")
      .where("c.run_id", "=", runId)
      .where("r.owner_id", "=", ownerId)
      .orderBy("c.seq", "desc")
      .limit(1)
      .executeTakeFirst();
  }

  /**
   * @param {string} ownerId - Dono do run.
   * @param {string} runId - UUID do run.
   */
  async saveMetrics(
    ownerId: string,
    runId: string,
    metrics: PaperRunMetrics,
  ): Promise<void> {
    if ((await ownedRunId(this.db, ownerId, runId)) === undefined) {
      throw new Error("paper run not found");
    }
    await this.db
      .insertInto("paper_run_metrics")
      .values({
        run_id: runId,
        equity_curve: JSON.stringify(metrics.equityCurve),
        net_return: metrics.netReturn,
        max_drawdown: metrics.maxDrawdown,
        win_rate: metrics.winRate,
        trade_count: metrics.tradeCount,
        fees_total: metrics.feesTotal,
      })
      .onConflict((oc) =>
        oc.column("run_id").doUpdateSet({
          equity_curve: JSON.stringify(metrics.equityCurve),
          net_return: metrics.netReturn,
          max_drawdown: metrics.maxDrawdown,
          win_rate: metrics.winRate,
          trade_count: metrics.tradeCount,
          fees_total: metrics.feesTotal,
        }),
      )
      .execute();
  }

  /** @param {string} ownerId - Dono do run. */
  metricsByRun(ownerId: string, runId: string) {
    return this.db
      .selectFrom("paper_run_metrics as m")
      .selectAll("m")
      .innerJoin("paper_runs as r", "r.id", "m.run_id")
      .where("m.run_id", "=", runId)
      .where("r.owner_id", "=", ownerId)
      .executeTakeFirst();
  }

  /**
   * Snapshot consistente do detalhe live: run, carteira, posições, métricas
   * e checkpoint lidos em repeatable read. Leituras separadas poderiam
   * misturar o caixa pré-fill com as posições pós-fill de um tick que
   * commitou entre elas.
   *
   * @param {string} ownerId - Dono do run.
   * @param {string} runId - UUID do run.
   * @returns {Promise<PaperLiveSnapshot | undefined>} O snapshot, se for do dono.
   */
  async liveSnapshot(
    ownerId: string,
    runId: string,
  ): Promise<PaperLiveSnapshot | undefined> {
    return this.db
      .transaction()
      .setIsolationLevel("repeatable read")
      .execute(async (tx) => {
        const run = (await tx
          .selectFrom("paper_runs")
          .selectAll()
          .where("id", "=", runId)
          .where("owner_id", "=", ownerId)
          .executeTakeFirst()) as PaperRunRow | undefined;
        if (run === undefined) return undefined;
        const [portfolio, holdings, metrics, checkpoint] = await Promise.all([
          tx
            .selectFrom("paper_portfolios")
            .selectAll()
            .where("run_id", "=", runId)
            .executeTakeFirst(),
          tx
            .selectFrom("paper_holdings")
            .selectAll()
            .where("run_id", "=", runId)
            .execute(),
          tx
            .selectFrom("paper_run_metrics")
            .selectAll()
            .where("run_id", "=", runId)
            .executeTakeFirst(),
          tx
            .selectFrom("paper_checkpoints")
            .selectAll()
            .where("run_id", "=", runId)
            .orderBy("seq", "desc")
            .limit(1)
            .executeTakeFirst(),
        ]);
        return { run, portfolio, holdings, metrics, checkpoint };
      });
  }

  /**
   * Página keyset de ordens por `(decided_candle, id)` crescente. A chave usa
   * o candle decidido (precisão de ms exata no cursor) em vez de `created_at`:
   * o `timestamptz` guarda microssegundos que o `Date` do cursor perde, e a
   * última linha voltaria repetida na página seguinte.
   *
   * @param {string} ownerId - Dono do run.
   * @param {string} runId - UUID do run.
   * @param {number} limit - Máximo de linhas (o chamador pede `limit + 1`).
   * @param {{ createdAt: string; id: string }} [cursor] - Cursor opaco decodificado.
   */
  ordersPage(
    ownerId: string,
    runId: string,
    limit: number,
    cursor?: { createdAt: string; id: string },
  ) {
    let query = this.db
      .selectFrom("paper_orders as o")
      .selectAll("o")
      .innerJoin("paper_runs as r", "r.id", "o.run_id")
      .where("o.run_id", "=", runId)
      .where("r.owner_id", "=", ownerId);
    if (cursor !== undefined) {
      const at = new Date(cursor.createdAt);
      query = query.where((eb) =>
        eb.or([
          eb("o.decided_candle", ">", at),
          eb.and([eb("o.decided_candle", "=", at), eb("o.id", ">", cursor.id)]),
        ]),
      );
    }
    return query
      .orderBy("o.decided_candle", "asc")
      .orderBy("o.id", "asc")
      .limit(limit)
      .execute();
  }

  /**
   * Página keyset de fills por `(candle_ts, id)` crescente, com o lado da
   * ordem. Mesma paginação de `ordersPage`.
   *
   * @param {string} ownerId - Dono do run.
   * @param {string} runId - UUID do run.
   * @param {number} limit - Máximo de linhas (o chamador pede `limit + 1`).
   * @param {{ createdAt: string; id: string }} [cursor] - Cursor opaco decodificado.
   */
  fillsPage(
    ownerId: string,
    runId: string,
    limit: number,
    cursor?: { createdAt: string; id: string },
  ) {
    let query = this.db
      .selectFrom("paper_fills as f")
      .selectAll("f")
      .select(sql<PaperOrderSide>`o.side`.as("side"))
      .innerJoin("paper_orders as o", "o.id", "f.order_id")
      .innerJoin("paper_runs as r", "r.id", "o.run_id")
      .where("o.run_id", "=", runId)
      .where("r.owner_id", "=", ownerId);
    if (cursor !== undefined) {
      const at = new Date(cursor.createdAt);
      query = query.where((eb) =>
        eb.or([
          eb("f.candle_ts", ">", at),
          eb.and([eb("f.candle_ts", "=", at), eb("f.id", ">", cursor.id)]),
        ]),
      );
    }
    return query
      .orderBy("f.candle_ts", "asc")
      .orderBy("f.id", "asc")
      .limit(limit)
      .execute();
  }
}
