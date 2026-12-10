/**
 * @fileoverview Rotas de paper-trading contra PostgreSQL real, com
 * market-data falso determinístico: CRUD/versionamento do dono, isolamento,
 * 409/422/404/503 e o ledger paginado do backtest.
 */

import type { Server } from "@hapi/hapi";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { signAccessToken } from "../src/auth/tokens.js";
import { AuthRepo } from "../src/db/repos/auth.js";
import { PaperRunsRepo } from "../src/db/repos/paper-runs.js";
import { migrate } from "../src/db/migrate.js";
import { fakePaperMarketData } from "./helpers/paper-market.js";
import { makeDb } from "./helpers/db.js";

const DATABASE_URL = process.env.DATABASE_URL;
process.env["DATABASE_URL"] ??= DATABASE_URL;
process.env["ARGON2_PEPPER"] ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const JWT_SECRET =
  process.env["JWT_ACCESS_SECRET"] ??
  "test-only-access-secret-0123456789abcdef";
process.env["JWT_ACCESS_SECRET"] = JWT_SECRET;

const { buildServer } = await import("../src/server.js");

const DEFINITION = {
  assets: ["BTC"],
  interval: "1h",
  indicators: [{ id: "sma", type: "SMA", params: { period: 2 } }],
  entry: {
    op: "and",
    conditions: [
      {
        left: { kind: "price", field: "close" },
        op: "gt",
        right: { kind: "constant", value: 15 },
      },
    ],
  },
  exit: {
    op: "and",
    conditions: [
      {
        left: { kind: "price", field: "close" },
        op: "lt",
        right: { kind: "constant", value: 15 },
      },
    ],
  },
};

interface ErrorBody {
  error: { code: string; message: string; requestId: string };
  details?: { path: string; type: string }[];
}

describe.skipIf(!DATABASE_URL)("paper routes", () => {
  const handle = makeDb(DATABASE_URL ?? "");
  let server: Server;
  let aliceToken: string;
  let bobToken: string;
  let aliceId: string;

  const auth = (token: string) => ({ authorization: `Bearer ${token}` });
  const asAlice = (token = aliceToken) => auth(token);

  beforeAll(async () => {
    await migrate(handle.pool, "up");
    const authRepo = new AuthRepo(handle.db);
    const alice =
      (await authRepo.createUser({
        email: "alice-paper-routes@example.com",
        passwordHash: "unused",
      })) ?? (await authRepo.userByEmail("alice-paper-routes@example.com"));
    const bob =
      (await authRepo.createUser({
        email: "bob-paper-routes@example.com",
        passwordHash: "unused",
      })) ?? (await authRepo.userByEmail("bob-paper-routes@example.com"));
    aliceId = alice!.id;
    aliceToken = signAccessToken(alice!.id, ["user"], JWT_SECRET, "15m").token;
    bobToken = signAccessToken(bob!.id, ["user"], JWT_SECRET, "15m").token;

    server = await buildServer(undefined, {
      rateLimit: { enabled: false },
      paper: { marketData: fakePaperMarketData() },
    });
    await server.initialize();
  });

  beforeEach(async () => {
    await handle.pool.query(
      `TRUNCATE paper_run_metrics, paper_checkpoints, paper_fills,
        paper_orders, paper_holdings, paper_portfolios, paper_runs,
        paper_strategy_versions, paper_strategies CASCADE`,
    );
  });

  afterAll(async () => {
    await server.stop({ timeout: 1_000 });
    await handle.destroy();
  });

  async function createStrategy(name = "Trend") {
    const created = await server.inject({
      method: "POST",
      url: "/paper/strategies",
      payload: { name, description: "rules" },
      headers: asAlice(),
    });
    expect(created.statusCode).toBe(201);
    return JSON.parse(created.payload) as { id: string; name: string };
  }

  async function createVersion(strategyId: string, definition = DEFINITION) {
    const created = await server.inject({
      method: "POST",
      url: `/paper/strategies/${strategyId}/versions`,
      payload: { definition },
      headers: asAlice(),
    });
    expect(created.statusCode).toBe(201);
    return JSON.parse(created.payload) as { id: string; versionNo: number };
  }

  test("strategy CRUD is owner-scoped with name conflicts", async () => {
    const strategy = await createStrategy();

    const duplicate = await server.inject({
      method: "POST",
      url: "/paper/strategies",
      payload: { name: "Trend" },
      headers: asAlice(),
    });
    expect(duplicate.statusCode).toBe(409);
    expect((JSON.parse(duplicate.payload) as ErrorBody).error.code).toBe(
      "duplicate_strategy_name",
    );

    const bobView = await server.inject({
      method: "GET",
      url: `/paper/strategies/${strategy.id}`,
      headers: asAlice(bobToken),
    });
    expect(bobView.statusCode).toBe(404);

    const other = await createStrategy("MeanRev");
    const clash = await server.inject({
      method: "PATCH",
      url: `/paper/strategies/${other.id}`,
      payload: { name: "Trend" },
      headers: asAlice(),
    });
    expect(clash.statusCode).toBe(409);

    const patched = await server.inject({
      method: "PATCH",
      url: `/paper/strategies/${other.id}`,
      payload: { enabled: false },
      headers: asAlice(),
    });
    expect(patched.statusCode).toBe(200);
    expect(JSON.parse(patched.payload).enabled).toBe(false);

    const list = await server.inject({
      method: "GET",
      url: "/paper/strategies",
      headers: asAlice(),
    });
    expect(
      (JSON.parse(list.payload) as { items: unknown[] }).items,
    ).toHaveLength(2);
    const bobList = await server.inject({
      method: "GET",
      url: "/paper/strategies",
      headers: asAlice(bobToken),
    });
    expect(
      (JSON.parse(bobList.payload) as { items: unknown[] }).items,
    ).toHaveLength(0);

    const removed = await server.inject({
      method: "DELETE",
      url: `/paper/strategies/${other.id}`,
      headers: asAlice(),
    });
    expect(removed.statusCode).toBe(204);
    expect(removed.payload).toBe("");
    const gone = await server.inject({
      method: "GET",
      url: `/paper/strategies/${other.id}`,
      headers: asAlice(),
    });
    expect(gone.statusCode).toBe(404);
  });

  test("versions validate semantics and append immutably", async () => {
    const strategy = await createStrategy();

    const invalid = await server.inject({
      method: "POST",
      url: `/paper/strategies/${strategy.id}/versions`,
      payload: {
        definition: {
          ...DEFINITION,
          entry: {
            op: "and",
            conditions: [
              {
                left: { kind: "indicator", id: "nope", output: "value" },
                op: "gt",
                right: { kind: "constant", value: 1 },
              },
            ],
          },
        },
      },
      headers: asAlice(),
    });
    expect(invalid.statusCode).toBe(422);
    const body = JSON.parse(invalid.payload) as ErrorBody;
    expect(body.error.code).toBe("semantic_validation");
    expect(body.details?.some((d) => d.type === "unknown_indicator_ref")).toBe(
      true,
    );

    const v1 = await createVersion(strategy.id);
    const v2 = await createVersion(strategy.id);
    expect(v1.versionNo).toBe(1);
    expect(v2.versionNo).toBe(2);

    const canonicalDuplicate = await server.inject({
      method: "POST",
      url: `/paper/strategies/${strategy.id}/versions`,
      payload: { definition: { ...DEFINITION, assets: ["BTC", "btc"] } },
      headers: asAlice(),
    });
    expect(canonicalDuplicate.statusCode).toBe(422);
    expect(
      (JSON.parse(canonicalDuplicate.payload) as ErrorBody).details?.some(
        (d) => d.type === "duplicate_asset",
      ),
    ).toBe(true);

    const oversized = await server.inject({
      method: "POST",
      url: `/paper/strategies/${strategy.id}/versions`,
      payload: {
        // 30k code units, ~90KB em UTF-8: o teto é em bytes, não em chars.
        definition: { ...DEFINITION, padding: "界".repeat(30_000) },
      },
      headers: asAlice(),
    });
    expect(oversized.statusCode).toBe(422);
    expect(
      (JSON.parse(oversized.payload) as ErrorBody).details?.[0]?.type,
    ).toBe("definition_too_large");

    const list = await server.inject({
      method: "GET",
      url: `/paper/strategies/${strategy.id}/versions`,
      headers: asAlice(),
    });
    expect(
      (JSON.parse(list.payload) as { items: unknown[] }).items,
    ).toHaveLength(2);

    const page1 = await server.inject({
      method: "GET",
      url: `/paper/strategies/${strategy.id}/versions?limit=1`,
      headers: asAlice(),
    });
    const versions1 = JSON.parse(page1.payload) as {
      items: { versionNo: number }[];
      nextCursor: string | null;
    };
    expect(versions1.items).toHaveLength(1);
    expect(versions1.nextCursor).not.toBeNull();
    const page2 = await server.inject({
      method: "GET",
      url: `/paper/strategies/${strategy.id}/versions?limit=1&cursor=${versions1.nextCursor}`,
      headers: asAlice(),
    });
    const versions2 = JSON.parse(page2.payload) as {
      items: { versionNo: number }[];
    };
    expect(versions2.items[0]!.versionNo).toBe(
      versions1.items[0]!.versionNo + 1,
    );

    const bobVersion = await server.inject({
      method: "POST",
      url: `/paper/strategies/${strategy.id}/versions`,
      payload: { definition: DEFINITION },
      headers: asAlice(bobToken),
    });
    expect(bobVersion.statusCode).toBe(404);
  });

  test("backtest runs end-to-end and persists a paginated ledger", async () => {
    const strategy = await createStrategy();
    const version = await createVersion(strategy.id);

    const dispatch = {
      strategyVersionId: version.id,
      dateFrom: "2026-01-01T00:00:00.000Z",
      dateTo: "2026-01-03T00:00:00.000Z",
      idempotencyKey: "submit-1",
    };
    const submitted = await server.inject({
      method: "POST",
      url: "/paper/backtests",
      payload: dispatch,
      headers: asAlice(),
    });
    expect(submitted.statusCode).toBe(201);
    expect(submitted.headers["location"]).toMatch(/^\/paper\/backtests\//);
    const run = JSON.parse(submitted.payload) as {
      id: string;
      status: string;
      startingBalance: number;
      feeBps: number;
      metrics: {
        tradeCount: number;
        feesTotal: number;
        winRate: number;
        netReturn: number;
      } | null;
      equityCurve: unknown[];
      universe: { assets: { symbol: string }[] };
    };
    expect(run.status).toBe("completed");
    expect(run.startingBalance).toBe(10_000);
    expect(run.feeBps).toBe(40);
    expect(run.metrics).not.toBeNull();
    expect(run.metrics!.tradeCount).toBeGreaterThanOrEqual(10);
    expect(run.metrics!.feesTotal).toBeGreaterThan(0);
    expect(run.metrics!.winRate).toBe(0);
    expect(run.equityCurve).toHaveLength(48);
    expect(run.universe.assets[0]!.symbol).toBe("BTC");

    // Retry com a mesma chave: mesmo run, sem reexecutar.
    const replay = await server.inject({
      method: "POST",
      url: "/paper/backtests",
      payload: dispatch,
      headers: asAlice(),
    });
    expect(replay.statusCode).toBe(200);
    expect((JSON.parse(replay.payload) as { id: string }).id).toBe(run.id);
    // Mesma chave, inputs diferentes: devolve o run original, sem executar.
    const mismatched = await server.inject({
      method: "POST",
      url: "/paper/backtests",
      payload: { ...dispatch, startingBalance: 5 },
      headers: asAlice(),
    });
    expect(mismatched.statusCode).toBe(200);
    const mismatchedBody = JSON.parse(mismatched.payload) as {
      id: string;
      startingBalance: number;
    };
    expect(mismatchedBody.id).toBe(run.id);
    expect(mismatchedBody.startingBalance).toBe(10_000);
    const runsList = await server.inject({
      method: "GET",
      url: "/paper/backtests?status=completed",
      headers: asAlice(),
    });
    expect(
      (JSON.parse(runsList.payload) as { items: unknown[] }).items,
    ).toHaveLength(1);

    const detail = await server.inject({
      method: "GET",
      url: `/paper/backtests/${run.id}`,
      headers: asAlice(),
    });
    expect(detail.statusCode).toBe(200);
    expect(JSON.parse(detail.payload).id).toBe(run.id);

    const bobDetail = await server.inject({
      method: "GET",
      url: `/paper/backtests/${run.id}`,
      headers: asAlice(bobToken),
    });
    expect(bobDetail.statusCode).toBe(404);

    const page1 = await server.inject({
      method: "GET",
      url: `/paper/backtests/${run.id}/orders?limit=1`,
      headers: asAlice(),
    });
    const orders1 = JSON.parse(page1.payload) as {
      items: { id: string }[];
      nextCursor: string | null;
    };
    expect(orders1.items).toHaveLength(1);
    expect(orders1.nextCursor).not.toBeNull();
    const page2 = await server.inject({
      method: "GET",
      url: `/paper/backtests/${run.id}/orders?limit=1&cursor=${orders1.nextCursor}`,
      headers: asAlice(),
    });
    const orders2 = JSON.parse(page2.payload) as {
      items: { id: string }[];
    };
    expect(orders2.items[0]!.id).not.toBe(orders1.items[0]!.id);

    const fills = await server.inject({
      method: "GET",
      url: `/paper/backtests/${run.id}/fills?limit=100`,
      headers: asAlice(),
    });
    const fillBody = JSON.parse(fills.payload) as {
      items: { id: string; side: string; fee: number }[];
      nextCursor: string | null;
    };
    expect(fillBody.items.length).toBeGreaterThan(0);
    expect(fillBody.items[0]!.side).toBe("buy");
    expect(fillBody.nextCursor).toBeNull();

    const fillPage1 = await server.inject({
      method: "GET",
      url: `/paper/backtests/${run.id}/fills?limit=1`,
      headers: asAlice(),
    });
    const fills1 = JSON.parse(fillPage1.payload) as {
      items: { id: string }[];
      nextCursor: string | null;
    };
    expect(fills1.nextCursor).not.toBeNull();
    const fillPage2 = await server.inject({
      method: "GET",
      url: `/paper/backtests/${run.id}/fills?limit=1&cursor=${fills1.nextCursor}`,
      headers: asAlice(),
    });
    const fills2 = JSON.parse(fillPage2.payload) as {
      items: { id: string }[];
    };
    expect(fills2.items[0]!.id).not.toBe(fills1.items[0]!.id);

    const badCursor = await server.inject({
      method: "GET",
      url: `/paper/backtests/${run.id}/orders?cursor=garbage`,
      headers: asAlice(),
    });
    expect(badCursor.statusCode).toBe(400);
    expect((JSON.parse(badCursor.payload) as ErrorBody).error.code).toBe(
      "invalid_cursor",
    );
  });

  test("unsupported asset and oversized range are 422", async () => {
    const strategy = await createStrategy("Unsupported");
    const version = await createVersion(strategy.id, {
      ...DEFINITION,
      assets: ["DOGE"],
    });
    const unsupported = await server.inject({
      method: "POST",
      url: "/paper/backtests",
      payload: {
        strategyVersionId: version.id,
        dateFrom: "2026-01-01T00:00:00.000Z",
        dateTo: "2026-01-02T00:00:00.000Z",
      },
      headers: asAlice(),
    });
    expect(unsupported.statusCode).toBe(422);
    expect(
      (JSON.parse(unsupported.payload) as ErrorBody).details?.[0]?.type,
    ).toBe("unsupported_asset");

    const strategy2 = await createStrategy("BigRange");
    const version2 = await createVersion(strategy2.id);
    const big = await server.inject({
      method: "POST",
      url: "/paper/backtests",
      payload: {
        strategyVersionId: version2.id,
        dateFrom: "2026-01-01T00:00:00.000Z",
        dateTo: "2026-03-01T00:00:00.000Z",
      },
      headers: asAlice(),
    });
    expect(big.statusCode).toBe(422);
    expect((JSON.parse(big.payload) as ErrorBody).details?.[0]?.type).toBe(
      "range_too_large",
    );
  });

  test("unavailable candle data fails the run with 503", async () => {
    const strategy = await createStrategy("NoData");
    const version = await createVersion(strategy.id);

    const failing = await buildServer(undefined, {
      rateLimit: { enabled: false },
      paper: {
        marketData: fakePaperMarketData({ failCandles: true }),
      },
    });
    await failing.initialize();
    try {
      const response = await failing.inject({
        method: "POST",
        url: "/paper/backtests",
        payload: {
          strategyVersionId: version.id,
          dateFrom: "2026-01-01T00:00:00.000Z",
          dateTo: "2026-01-02T00:00:00.000Z",
        },
        headers: asAlice(),
      });
      expect(response.statusCode).toBe(503);
      expect((JSON.parse(response.payload) as ErrorBody).error.code).toBe(
        "paper_data_unavailable",
      );
    } finally {
      await failing.stop({ timeout: 1_000 });
    }

    const list = await server.inject({
      method: "GET",
      url: "/paper/backtests?status=failed",
      headers: asAlice(),
    });
    const items = (
      JSON.parse(list.payload) as {
        items: { status: string; failureReason: string | null }[];
      }
    ).items;
    expect(items).toHaveLength(1);
    expect(items[0]!.failureReason).toBe("market_data_unavailable");
    expect(aliceId).toBeTruthy();
  });

  test("accepts an uppercase strategy version uuid", async () => {
    const strategy = await createStrategy("Upper");
    const version = await createVersion(strategy.id);
    const submitted = await server.inject({
      method: "POST",
      url: "/paper/backtests",
      payload: {
        strategyVersionId: version.id.toUpperCase(),
        dateFrom: "2026-01-01T00:00:00.000Z",
        dateTo: "2026-01-02T00:00:00.000Z",
      },
      headers: asAlice(),
    });
    expect(submitted.statusCode).toBe(201);
    expect(JSON.parse(submitted.payload).status).toBe("completed");
  });

  test("boot reconciliation fails orphaned backtests", async () => {
    const strategy = await createStrategy("Orphan");
    const version = await createVersion(strategy.id);
    const runs = new PaperRunsRepo(handle.db);
    const orphan = await runs.create(aliceId, {
      strategyVersionId: version.id,
      kind: "backtest",
      interval: "1h",
      dateFrom: "2026-01-01T00:00:00.000Z",
      dateTo: "2026-01-02T00:00:00.000Z",
      startingBalance: 1000,
      feeBps: 40,
      slippageBps: 10,
      universe: {},
    });
    await runs.transition(aliceId, orphan.id, "pending", "running");
    // Lease de 10min: recém-criado não é órfão (deploy rolante); volta a data.
    const fresh = await server.inject({
      method: "GET",
      url: `/paper/backtests/${orphan.id}`,
      headers: asAlice(),
    });
    expect(JSON.parse(fresh.payload).status).toBe("running");
    await handle.pool.query(
      "UPDATE paper_runs SET created_at = now() - interval '11 minutes', started_at = now() - interval '11 minutes' WHERE id = $1",
      [orphan.id],
    );

    const rebooted = await buildServer(undefined, {
      rateLimit: { enabled: false },
      paper: { marketData: fakePaperMarketData() },
    });
    await rebooted.initialize();
    try {
      const after = await runs.byId(aliceId, orphan.id);
      expect(after?.status).toBe("failed");
      expect(after?.failure_reason).toBe("startup_reconciliation");
    } finally {
      await rebooted.stop({ timeout: 1_000 });
    }
  });
});
