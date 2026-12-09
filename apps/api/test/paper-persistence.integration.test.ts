/**
 * @fileoverview Persistência do paper-trading contra PostgreSQL real.
 * Sem `DATABASE_URL` a suíte é pulada — nunca falha silenciosamente.
 */

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { migrate } from "../src/db/migrate.js";
import { AuthRepo } from "../src/db/repos/auth.js";
import { PaperLedgerRepo } from "../src/db/repos/paper-ledger.js";
import { PaperRunsRepo } from "../src/db/repos/paper-runs.js";
import { PaperStrategiesRepo } from "../src/db/repos/paper-strategies.js";
import { InvalidPaperRunTransitionError } from "../src/paper-trading/state-machine.js";
import { makeDb } from "./helpers/db.js";

const DATABASE_URL = process.env.DATABASE_URL;

const UNIVERSE = {
  capturedAt: "2026-12-04T00:00:00.000Z",
  rankingSource: "coingecko",
  assets: [],
  excluded: [],
};

const DEFINITION = {
  assets: ["BTC"],
  interval: "1h",
  indicators: [],
  entry: { op: "and", conditions: [] },
  exit: { op: "and", conditions: [] },
};

describe.skipIf(!DATABASE_URL)("paper-trading persistence", () => {
  const handle = makeDb(DATABASE_URL ?? "");
  const auth = new AuthRepo(handle.db);
  const strategies = new PaperStrategiesRepo(handle.db);
  const runs = new PaperRunsRepo(handle.db);
  const ledger = new PaperLedgerRepo(handle.db);

  let alice = "";
  let bob = "";

  beforeAll(async () => {
    await migrate(handle.pool, "up");
    // createUser devolve undefined se o e-mail já existe: reaproveita o usuário
    // para a suíte rodar de novo no mesmo banco, sem reset.
    const a =
      (await auth.createUser({
        email: "alice-paper@example.com",
        passwordHash: "unused",
      })) ?? (await auth.userByEmail("alice-paper@example.com"));
    const b =
      (await auth.createUser({
        email: "bob-paper@example.com",
        passwordHash: "unused",
      })) ?? (await auth.userByEmail("bob-paper@example.com"));
    alice = a!.id;
    bob = b!.id;
  });

  beforeEach(async () => {
    await handle.pool.query(
      `TRUNCATE paper_run_metrics, paper_checkpoints, paper_fills,
        paper_orders, paper_holdings, paper_portfolios, paper_runs,
        paper_strategy_versions, paper_strategies CASCADE`,
    );
  });

  afterAll(async () => {
    await handle.destroy();
  });

  test("creates the paper tables", async () => {
    const { rows } = await handle.pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name LIKE 'paper\\_%'`,
    );
    expect(rows.map((row) => row.table_name).sort()).toEqual(
      [
        "paper_checkpoints",
        "paper_fills",
        "paper_holdings",
        "paper_orders",
        "paper_portfolios",
        "paper_run_metrics",
        "paper_runs",
        "paper_strategies",
        "paper_strategy_versions",
      ].sort(),
    );
  });

  test("same strategy name is isolated per owner", async () => {
    const a = await strategies.create(alice, { name: "Breakout" });
    const b = await strategies.create(bob, { name: "Breakout" });
    expect(a?.owner_id).toBe(alice);
    expect(b?.owner_id).toBe(bob);

    await expect(
      strategies.create(alice, { name: "Breakout" }),
    ).resolves.toBeUndefined();
    expect(await strategies.byId(bob, a!.id)).toBeUndefined();
    expect(await strategies.list(alice)).toHaveLength(1);
  });

  test("versions append and stay immutable per owner", async () => {
    const strategy = await strategies.create(alice, { name: "Trend" });
    const v1 = await strategies.addVersion(alice, strategy!.id, {
      definition: DEFINITION,
      indicatorSetVersion: "indicators-v1",
    });
    const v2 = await strategies.addVersion(alice, strategy!.id, {
      definition: DEFINITION,
      indicatorSetVersion: "indicators-v1",
    });
    expect(v1?.version_no).toBe(1);
    expect(v2?.version_no).toBe(2);

    expect(
      await strategies.addVersion(bob, strategy!.id, {
        definition: DEFINITION,
        indicatorSetVersion: "indicators-v1",
      }),
    ).toBeUndefined();
    expect(await strategies.versions(alice, strategy!.id)).toHaveLength(2);
  });

  test("run creation pins inputs and replays idempotently", async () => {
    const strategy = await strategies.create(alice, { name: "Idem" });
    const version = await strategies.addVersion(alice, strategy!.id, {
      definition: DEFINITION,
      indicatorSetVersion: "indicators-v1",
    });
    const input = {
      strategyVersionId: version!.id,
      kind: "backtest" as const,
      interval: "1h" as const,
      dateFrom: "2026-11-01T00:00:00.000Z",
      dateTo: "2026-12-01T00:00:00.000Z",
      startingBalance: 10000,
      feeBps: 40,
      slippageBps: 10,
      universe: UNIVERSE,
      idempotencyKey: "run-1",
    };
    const first = await runs.create(alice, input);
    const replay = await runs.create(alice, input);
    expect(replay.id).toBe(first.id);
    expect(await runs.list(alice, { status: "pending" })).toHaveLength(1);
  });

  test("run transitions enforce the graph and the owner", async () => {
    const strategy = await strategies.create(alice, { name: "States" });
    const version = await strategies.addVersion(alice, strategy!.id, {
      definition: DEFINITION,
      indicatorSetVersion: "indicators-v1",
    });
    const run = await runs.create(alice, {
      strategyVersionId: version!.id,
      kind: "live",
      interval: "1h",
      startingBalance: 1000,
      feeBps: 40,
      slippageBps: 10,
      universe: UNIVERSE,
    });

    expect(
      await runs.transition(alice, run.id, "pending", "running"),
    ).toMatchObject({ status: "running" });
    expect(
      await runs.transition(bob, run.id, "running", "paused"),
    ).toBeUndefined();
    expect(() =>
      runs.transition(alice, run.id, "running", "pending", {}),
    ).toThrow(InvalidPaperRunTransitionError);
    // Wrong `from`: no row matches, no throw.
    expect(
      await runs.transition(alice, run.id, "pending", "cancelled"),
    ).toBeUndefined();

    // Cross-owner pinned version is refused at creation.
    await expect(
      runs.create(bob, {
        strategyVersionId: version!.id,
        kind: "live",
        interval: "1h",
        startingBalance: 1000,
        feeBps: 40,
        slippageBps: 10,
        universe: UNIVERSE,
      }),
    ).rejects.toThrow("paper strategy version not found");

    // Backtests never pause, even from `running`.
    const backtest = await runs.create(alice, {
      strategyVersionId: version!.id,
      kind: "backtest",
      interval: "1h",
      dateFrom: "2026-11-01T00:00:00.000Z",
      dateTo: "2026-12-01T00:00:00.000Z",
      startingBalance: 1000,
      feeBps: 40,
      slippageBps: 10,
      universe: UNIVERSE,
    });
    await runs.transition(alice, backtest.id, "pending", "running");
    expect(
      await runs.transition(alice, backtest.id, "running", "paused"),
    ).toBeUndefined();
  });

  test("database CHECKs reject incoherent rows", async () => {
    // Backtest without a date range.
    await expect(
      handle.pool.query(
        `INSERT INTO paper_runs (owner_id, strategy_version_id, kind, interval,
          starting_balance, fee_bps, slippage_bps, universe)
         VALUES ($1, gen_random_uuid(), 'backtest', '1h', 100, 40, 10, '{}')`,
        [alice],
      ),
    ).rejects.toMatchObject({ code: "23514" });

    // Terminal status without finished_at.
    await expect(
      handle.pool.query(
        `INSERT INTO paper_runs (owner_id, strategy_version_id, kind, interval,
          starting_balance, fee_bps, slippage_bps, universe,
          status, date_from, date_to)
         VALUES ($1, gen_random_uuid(), 'backtest', '1h', 100, 40, 10, '{}',
          'completed', now(), now())`,
        [alice],
      ),
    ).rejects.toMatchObject({ code: "23514" });

    // Backtest with reversed dates (both present, from > to).
    await expect(
      handle.pool.query(
        `INSERT INTO paper_runs (owner_id, strategy_version_id, kind, interval,
          starting_balance, fee_bps, slippage_bps, universe,
          date_from, date_to)
         VALUES ($1, gen_random_uuid(), 'backtest', '1h', 100, 40, 10, '{}',
          '2026-12-01', '2026-11-01')`,
        [alice],
      ),
    ).rejects.toMatchObject({ code: "23514" });

    // Limit order without a price; market order with one.
    await expect(
      handle.pool.query(
        `INSERT INTO paper_orders (run_id, side, type, asset, quantity,
          idempotency_key)
         VALUES (gen_random_uuid(), 'buy', 'limit', 'BTC', 1, 'k1')`,
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      handle.pool.query(
        `INSERT INTO paper_orders (run_id, side, type, asset, quantity,
          limit_price, idempotency_key)
         VALUES (gen_random_uuid(), 'buy', 'market', 'BTC', 1, 10, 'k2')`,
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  test("ledger stays consistent and denies the other owner", async () => {
    const strategy = await strategies.create(alice, { name: "Ledger" });
    const version = await strategies.addVersion(alice, strategy!.id, {
      definition: DEFINITION,
      indicatorSetVersion: "indicators-v1",
    });
    const run = await runs.create(alice, {
      strategyVersionId: version!.id,
      kind: "backtest",
      interval: "1h",
      dateFrom: "2026-11-01T00:00:00.000Z",
      dateTo: "2026-12-01T00:00:00.000Z",
      startingBalance: 10000,
      feeBps: 40,
      slippageBps: 10,
      universe: UNIVERSE,
    });
    await ledger.initPortfolio(alice, run.id, 10000);
    await ledger.setHolding(alice, run.id, "BTC", 0.5);

    const first = await ledger.placeOrder(alice, run.id, {
      side: "buy",
      type: "market",
      asset: "BTC",
      quantity: 0.1,
      idempotencyKey: "order-1",
      decidedCandle: "2026-11-02T00:00:00.000Z",
    });
    const replay = await ledger.placeOrder(alice, run.id, {
      side: "buy",
      type: "market",
      asset: "BTC",
      quantity: 999,
      idempotencyKey: "order-1",
    });
    expect(first.created).toBe(true);
    expect(replay.created).toBe(false);
    expect(replay.order.id).toBe(first.order.id);
    expect(await ledger.ordersByRun(alice, run.id)).toHaveLength(1);

    expect(
      await ledger.setOrderStatus(alice, first.order.id, "pending", "open"),
    ).toMatchObject({ status: "open" });
    // MVP: fill must be the order's asset and full quantity.
    await expect(
      ledger.recordFill(alice, first.order.id, {
        asset: "ETH",
        quantity: 0.1,
        price: 90000,
        fee: 36,
        candleTs: "2026-11-02T01:00:00.000Z",
      }),
    ).rejects.toThrow("paper fill does not match the order");
    await expect(
      ledger.recordFill(alice, first.order.id, {
        asset: "BTC",
        quantity: 0.05,
        price: 90000,
        fee: 36,
        candleTs: "2026-11-02T01:00:00.000Z",
      }),
    ).rejects.toThrow("paper fill does not match the order");
    // Exact decimals: differs from 0.1 only beyond double precision.
    await expect(
      ledger.recordFill(alice, first.order.id, {
        asset: "BTC",
        quantity: "0.100000000000000001",
        price: 90000,
        fee: 36,
        candleTs: "2026-11-02T01:00:00.000Z",
      }),
    ).rejects.toThrow("paper fill does not match the order");
    const fill = await ledger.recordFill(alice, first.order.id, {
      asset: "BTC",
      quantity: "0.1000", // same NUMERIC as the order's 0.1
      price: 90000,
      fee: 36,
      candleTs: "2026-11-02T01:00:00.000Z",
    });
    expect(fill.created).toBe(true);
    const fillReplay = await ledger.recordFill(alice, first.order.id, {
      asset: "BTC",
      quantity: 0.1,
      price: 1,
      fee: 0,
      candleTs: "2026-11-02T01:00:00.000Z",
    });
    expect(fillReplay.created).toBe(false);
    expect(await ledger.fillsByRun(alice, run.id)).toHaveLength(1);

    await ledger.saveCheckpoint(alice, run.id, 0, {
      cash: "1000",
      cursor: "x",
    });
    await ledger.saveMetrics(alice, run.id, {
      equityCurve: [],
      netReturn: 0.01,
      maxDrawdown: 0.02,
      winRate: 0.5,
      tradeCount: 1,
      feesTotal: 36,
    });
    expect((await ledger.latestCheckpoint(alice, run.id))?.seq).toBe(0);
    expect((await ledger.metricsByRun(alice, run.id))?.trade_count).toBe(1);

    // Bob sees nothing.
    expect(await ledger.ordersByRun(bob, run.id)).toHaveLength(0);
    expect(await ledger.fillsByRun(bob, run.id)).toHaveLength(0);
    expect(await ledger.portfolioByRun(bob, run.id)).toBeUndefined();
    expect(await ledger.metricsByRun(bob, run.id)).toBeUndefined();
    await expect(
      ledger.placeOrder(bob, run.id, {
        side: "buy",
        type: "market",
        asset: "BTC",
        quantity: 1,
        idempotencyKey: "order-1",
      }),
    ).rejects.toThrow("paper run not found");
  });

  test("removing a run cascades the ledger", async () => {
    const strategy = await strategies.create(alice, { name: "Cascade" });
    const version = await strategies.addVersion(alice, strategy!.id, {
      definition: DEFINITION,
      indicatorSetVersion: "indicators-v1",
    });
    const run = await runs.create(alice, {
      strategyVersionId: version!.id,
      kind: "backtest",
      interval: "1d",
      dateFrom: "2026-01-01T00:00:00.000Z",
      dateTo: "2026-02-01T00:00:00.000Z",
      startingBalance: 500,
      feeBps: 40,
      slippageBps: 10,
      universe: UNIVERSE,
    });
    await ledger.initPortfolio(alice, run.id, 500);
    await ledger.setHolding(alice, run.id, "ETH", 2);

    expect(await runs.remove(bob, run.id)).toBe(false);
    expect(await runs.remove(alice, run.id)).toBe(true);
    expect(await ledger.portfolioByRun(alice, run.id)).toBeUndefined();
    expect(await ledger.holdingsByRun(alice, run.id)).toHaveLength(0);
  });
});
