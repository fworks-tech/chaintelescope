/**
 * @fileoverview Live paper-trading (#219) contra PostgreSQL real:
 * checkpoint/restart, reprocessamento duplicado, workers concorrentes,
 * falha de provedor, dado stale/gap e reconciliação do ledger com o motor.
 * O market-data é um fake com relógio e store controláveis pelo teste.
 */

import type { Server } from "@hapi/hapi";
import type {
  PaperCandle,
  PaperCandleInterval,
  PaperCandleSeries,
  PaperStrategyDefinition,
  PaperUniverseSnapshot,
} from "@chaintelescope/shared";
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
import { migrate } from "../src/db/migrate.js";
import { PaperLedgerRepo } from "../src/db/repos/paper-ledger.js";
import { PaperRunsRepo } from "../src/db/repos/paper-runs.js";
import { runPaperBacktest } from "../src/paper-trading/backtest.js";
import { PaperLiveRunner } from "../src/paper-trading/live.js";
import { FAKE_UNIVERSE } from "./helpers/paper-market.js";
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

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 0, 1);
const iso = (ms: number): string => new Date(ms).toISOString();

const DEFINITION: PaperStrategyDefinition = {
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

function candle(at: number, price: number): PaperCandle {
  return {
    timestamp: iso(at),
    open: price,
    close: price,
    high: price + 1,
    low: Math.max(0.5, price - 1),
    volume: 1,
  };
}

class FakeLiveMarket {
  candles: PaperCandle[] = [];
  fail = false;
  delayMs = 0;
  fetchEntered = 0;
  gate: Promise<void> | null = null;
  #release: (() => void) | undefined;
  calls: { symbol: string; since: string; until: string }[] = [];

  reset(): void {
    this.candles = [];
    this.fail = false;
    this.delayMs = 0;
    this.fetchEntered = 0;
    this.gate = null;
    this.#release = undefined;
    this.calls = [];
  }

  /** Segura os fetches num gate que o teste abre na hora exata da corrida. */
  holdGate(): void {
    this.gate = new Promise<void>((resolve) => {
      this.#release = resolve;
    });
  }

  releaseGate(): void {
    this.#release?.();
    this.gate = null;
    this.#release = undefined;
  }

  async captureUniverse(): Promise<PaperUniverseSnapshot> {
    return FAKE_UNIVERSE;
  }

  async fetchCandles(
    _universe: PaperUniverseSnapshot,
    symbol: string,
    interval: PaperCandleInterval,
    since: Date,
    until: Date,
    _signal?: AbortSignal,
  ): Promise<PaperCandleSeries> {
    this.fetchEntered += 1;
    if (this.gate !== null) await this.gate;
    if (this.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }
    if (this.fail) throw new Error("kraken unavailable (fake)");
    this.calls.push({
      symbol,
      since: since.toISOString(),
      until: until.toISOString(),
    });
    const step = interval === "1h" ? HOUR : 86_400_000;
    return {
      asset: symbol.toUpperCase(),
      interval,
      candles: this.candles.filter((c) => {
        const at = Date.parse(c.timestamp);
        return at >= since.getTime() && at + step <= until.getTime();
      }),
      gaps: [],
      stale: false,
    };
  }
}

describe.skipIf(!DATABASE_URL)("paper live runner", () => {
  const handle = makeDb(DATABASE_URL ?? "");
  const market = new FakeLiveMarket();
  let server: Server;
  let aliceToken: string;
  let bobToken: string;
  let aliceId: string;
  let liveSeq = 0;
  let nowMs = T0;

  const asAlice = () => ({ authorization: `Bearer ${aliceToken}` });
  const asBob = () => ({ authorization: `Bearer ${bobToken}` });
  const runner = (workerId: string) =>
    new PaperLiveRunner({
      db: handle.db,
      marketData: market,
      now: () => new Date(nowMs),
      workerId,
    });
  const ledger = () => new PaperLedgerRepo(handle.db);
  const runs = () => new PaperRunsRepo(handle.db);

  beforeAll(async () => {
    await migrate(handle.pool, "up");
    const authRepo = new AuthRepo(handle.db);
    const alice =
      (await authRepo.createUser({
        email: "alice-paper-live@example.com",
        passwordHash: "unused",
      })) ?? (await authRepo.userByEmail("alice-paper-live@example.com"));
    const bob =
      (await authRepo.createUser({
        email: "bob-paper-live@example.com",
        passwordHash: "unused",
      })) ?? (await authRepo.userByEmail("bob-paper-live@example.com"));
    aliceId = alice!.id;
    aliceToken = signAccessToken(alice!.id, ["user"], JWT_SECRET, "15m").token;
    bobToken = signAccessToken(bob!.id, ["user"], JWT_SECRET, "15m").token;

    server = await buildServer(undefined, {
      rateLimit: { enabled: false },
      // Poller desligado: os ticks são disparados explicitamente nos testes.
      paper: { marketData: market, live: { enabled: false } },
    });
    await server.initialize();
  });

  beforeEach(async () => {
    market.reset();
    nowMs = T0;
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

  async function createLive(payloadExtra: Record<string, unknown> = {}) {
    const strategy = await server.inject({
      method: "POST",
      url: "/paper/strategies",
      payload: { name: `Live-${++liveSeq}`, description: "live" },
      headers: asAlice(),
    });
    expect(strategy.statusCode).toBe(201);
    const strategyId = (JSON.parse(strategy.payload) as { id: string }).id;
    const version = await server.inject({
      method: "POST",
      url: `/paper/strategies/${strategyId}/versions`,
      payload: { definition: DEFINITION },
      headers: asAlice(),
    });
    expect(version.statusCode).toBe(201);
    const versionId = (JSON.parse(version.payload) as { id: string }).id;
    const created = await server.inject({
      method: "POST",
      url: "/paper/live-simulations",
      payload: {
        strategyVersionId: versionId,
        startingBalance: 1000,
        feeBps: 0,
        slippageBps: 0,
        ...payloadExtra,
      },
      headers: asAlice(),
    });
    return { created, versionId };
  }

  /** Store com 48 candles de seed antes de T0 + run criado e `running`. */
  async function seededRun(): Promise<string> {
    market.candles = Array.from({ length: 48 }, (_, i) =>
      candle(T0 - (48 - i) * HOUR, 20),
    );
    const { created } = await createLive();
    expect(created.statusCode).toBe(201);
    const runId = (JSON.parse(created.payload) as { id: string }).id;
    // evaluateFrom nasce de created_at (ADR-0014): retroage para T0-30min.
    await handle.pool.query(
      "UPDATE paper_runs SET created_at = $1 WHERE id = $2",
      [iso(T0 - 30 * 60_000), runId],
    );
    const first = await runner("worker-a").tickRun(runId);
    expect(first.status).toBe("processed");
    return runId;
  }

  async function waitEntered(target: number): Promise<void> {
    for (let i = 0; i < 5_000 && market.fetchEntered < target; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(market.fetchEntered).toBeGreaterThanOrEqual(target);
  }

  test("creates, pauses, resumes and stops with ownership checks", async () => {
    const { created, versionId } = await createLive({
      idempotencyKey: "live-key-1",
    });
    expect(created.statusCode).toBe(201);
    const body = JSON.parse(created.payload) as {
      id: string;
      status: string;
      kind: string;
      cash: number;
      failureReason: string | null;
    };
    expect(body.kind).toBe("live");
    expect(body.status).toBe("running");
    expect(body.cash).toBe(1000);
    expect(created.headers.location).toBe(`/paper/live-simulations/${body.id}`);

    // Replay idempotente: mesma chave (mesmo com outro saldo) não duplica.
    const replay = await server.inject({
      method: "POST",
      url: "/paper/live-simulations",
      payload: {
        strategyVersionId: versionId,
        startingBalance: 5,
        feeBps: 0,
        slippageBps: 0,
        idempotencyKey: "live-key-1",
      },
      headers: asAlice(),
    });
    expect(replay.statusCode).toBe(200);
    const replayBody = JSON.parse(replay.payload) as {
      id: string;
      startingBalance: number;
    };
    expect(replayBody.id).toBe(body.id);
    expect(replayBody.startingBalance).toBe(1000);

    // Crash entre create e start: run `pending` é recuperado no replay.
    await handle.pool.query(
      "UPDATE paper_runs SET status = 'pending', started_at = NULL, claim_owner = NULL, claim_expires_at = NULL WHERE id = $1",
      [body.id],
    );
    const recovered = await server.inject({
      method: "POST",
      url: "/paper/live-simulations",
      payload: {
        strategyVersionId: versionId,
        startingBalance: 1000,
        feeBps: 0,
        slippageBps: 0,
        idempotencyKey: "live-key-1",
      },
      headers: asAlice(),
    });
    expect(recovered.statusCode).toBe(200);
    expect((JSON.parse(recovered.payload) as { status: string }).status).toBe(
      "running",
    );

    const otherCreate = await server.inject({
      method: "POST",
      url: "/paper/live-simulations",
      payload: { strategyVersionId: versionId },
      headers: asBob(),
    });
    expect(otherCreate.statusCode).toBe(404);

    const bobGet = await server.inject({
      method: "GET",
      url: `/paper/live-simulations/${body.id}`,
      headers: asBob(),
    });
    expect(bobGet.statusCode).toBe(404);

    const anon = await server.inject({
      method: "GET",
      url: `/paper/live-simulations/${body.id}`,
    });
    expect(anon.statusCode).toBe(401);

    const pause = await server.inject({
      method: "POST",
      url: `/paper/live-simulations/${body.id}/pause`,
      headers: asAlice(),
    });
    expect(pause.statusCode).toBe(200);
    expect((JSON.parse(pause.payload) as { status: string }).status).toBe(
      "paused",
    );

    const pauseAgain = await server.inject({
      method: "POST",
      url: `/paper/live-simulations/${body.id}/pause`,
      headers: asAlice(),
    });
    expect(pauseAgain.statusCode).toBe(409);

    const resume = await server.inject({
      method: "POST",
      url: `/paper/live-simulations/${body.id}/resume`,
      headers: asAlice(),
    });
    expect(resume.statusCode).toBe(200);
    expect((JSON.parse(resume.payload) as { status: string }).status).toBe(
      "running",
    );

    const stop = await server.inject({
      method: "POST",
      url: `/paper/live-simulations/${body.id}/stop`,
      headers: asAlice(),
    });
    expect(stop.statusCode).toBe(200);
    const stopped = JSON.parse(stop.payload) as {
      status: string;
      finishedAt: string | null;
    };
    expect(stopped.status).toBe("stopped");
    expect(stopped.finishedAt).not.toBeNull();

    const stopAgain = await server.inject({
      method: "POST",
      url: `/paper/live-simulations/${body.id}/stop`,
      headers: asAlice(),
    });
    expect(stopAgain.statusCode).toBe(409);
  });

  test("processes closed candles after restart and duplicate delivery without duplicating the ledger", async () => {
    const runId = await seededRun();
    const checkpoint0 = await ledger().latestCheckpoint(aliceId, runId);
    expect(checkpoint0?.seq).toBe(0);

    market.candles.push(candle(T0, 20));
    nowMs = T0 + HOUR;
    expect((await runner("worker-a").tickRun(runId)).status).toBe("processed");

    market.candles.push(candle(T0 + HOUR, 20));
    nowMs = T0 + 2 * HOUR;
    expect((await runner("worker-a").tickRun(runId)).status).toBe("processed");

    const fillsAfterBuy = await ledger().fillsByRun(aliceId, runId);
    expect(fillsAfterBuy).toHaveLength(1);
    expect(Number(fillsAfterBuy[0]?.quantity)).toBe(50);
    expect(fillsAfterBuy[0]?.candle_ts.toISOString()).toBe(iso(T0 + HOUR));

    // Duplicata exata do último evento: nada muda.
    const duplicate = await runner("worker-a").tickRun(runId);
    expect(duplicate.status).toBe("no_new_candles");
    expect(await ledger().fillsByRun(aliceId, runId)).toHaveLength(1);

    // Restart: outro processo/runner retoma do checkpoint — o fetch sai do
    // cursor persistido, não do seed — e o duplicado continua inócuo.
    const callsBefore = market.calls.length;
    const restarted = await runner("worker-restarted").tickRun(runId);
    expect(restarted.status).toBe("no_new_candles");
    expect(market.calls[callsBefore]?.since).toBe(iso(T0 + HOUR));
    expect(await ledger().fillsByRun(aliceId, runId)).toHaveLength(1);

    // Saída completa pelo mesmo motor: sinal em T0+2h, fill em T0+3h a 10.
    market.candles.push(candle(T0 + 2 * HOUR, 10));
    nowMs = T0 + 3 * HOUR;
    await runner("worker-restarted").tickRun(runId);
    market.candles.push(candle(T0 + 3 * HOUR, 10));
    nowMs = T0 + 4 * HOUR;
    await runner("worker-restarted").tickRun(runId);

    const fills = await ledger().fillsByRun(aliceId, runId);
    expect(fills).toHaveLength(2);
    const orders = await ledger().ordersByRun(aliceId, runId);
    expect(orders.map((o) => o.idempotency_key)).toEqual([
      `live:BTC:buy:${iso(T0)}`,
      `live:BTC:sell:${iso(T0 + 2 * HOUR)}`,
    ]);

    // Reconciliação: o ledger persistido é exatamente o replay do motor
    // sobre o histórico do checkpoint, com evaluateFrom = T0.
    const checkpoint = await ledger().latestCheckpoint(aliceId, runId);
    expect(checkpoint!.seq).toBeGreaterThan(0);
    const expected = runPaperBacktest({
      definition: DEFINITION,
      series: [
        {
          asset: "BTC",
          interval: "1h",
          candles: [...market.candles].sort((a, b) =>
            a.timestamp.localeCompare(b.timestamp),
          ),
          gaps: [],
          stale: false,
        },
      ],
      config: { startingBalance: 1000, feeBps: 0, slippageBps: 0 },
      evaluateFrom: iso(T0),
    });
    const portfolio = await ledger().portfolioByRun(aliceId, runId);
    expect(Number(portfolio?.cash)).toBe(expected.cash);
    const holdings = await ledger().holdingsByRun(aliceId, runId);
    expect(
      Object.fromEntries(
        holdings
          .filter((h) => Number(h.quantity) > 0)
          .map((h) => [h.asset, Number(h.quantity)]),
      ),
    ).toEqual(expected.holdings);
    const metrics = await ledger().metricsByRun(aliceId, runId);
    expect(Number(metrics?.net_return)).toBe(expected.metrics.netReturn);
    expect(metrics?.trade_count).toBe(expected.metrics.tradeCount);
    expect(portfolio?.last_market_data_at?.toISOString()).toBe(iso(nowMs));
  });

  test("competing workers claim the run exclusively", async () => {
    const runId = await seededRun();
    market.candles.push(candle(T0, 20), candle(T0 + HOUR, 20));
    nowMs = T0 + 2 * HOUR;
    market.delayMs = 75;

    const outcomes = await Promise.all([
      runner("worker-a").tickRun(runId),
      runner("worker-b").tickRun(runId),
    ]);

    expect(outcomes.map((o) => o.status).sort()).toEqual([
      "processed",
      "skipped",
    ]);
    const skipped = outcomes.find((o) => o.status === "skipped");
    expect(skipped).toMatchObject({ reason: "already_claimed" });
    expect(await ledger().fillsByRun(aliceId, runId)).toHaveLength(1);
  });

  test("provider failure pauses without advancing the checkpoint, then resumes", async () => {
    const runId = await seededRun();
    const before = await ledger().latestCheckpoint(aliceId, runId);

    market.candles.push(candle(T0, 20));
    nowMs = T0 + HOUR;
    market.fail = true;
    const failed = await runner("worker-a").tickRun(runId);
    expect(failed).toMatchObject({
      status: "paused",
      reason: "market_data_unavailable",
    });
    const pausedRow = await runs().byId(aliceId, runId);
    expect(pausedRow?.status).toBe("paused");
    expect(pausedRow?.failure_reason).toBe("market_data_unavailable");
    expect((await ledger().latestCheckpoint(aliceId, runId))?.seq).toBe(
      before?.seq,
    );
    expect(await ledger().fillsByRun(aliceId, runId)).toHaveLength(0);

    market.fail = false;
    await runs().transition(aliceId, runId, "paused", "running");
    const resumed = await runner("worker-a").tickRun(runId);
    expect(resumed.status).toBe("processed");
    const row = await runs().byId(aliceId, runId);
    expect(row?.failure_reason).toBeNull();
  });

  test("stale and gapped data pause without synthetic fills", async () => {
    const runId = await seededRun();
    const before = await ledger().latestCheckpoint(aliceId, runId);

    // Slot T0 existe, mas o relógio anda 5h sem candle novo: stale.
    market.candles.push(candle(T0, 20));
    nowMs = T0 + 5 * HOUR;
    const stale = await runner("worker-a").tickRun(runId);
    expect(stale).toMatchObject({
      status: "paused",
      reason: "stale_market_data",
    });
    expect((await ledger().latestCheckpoint(aliceId, runId))?.seq).toBe(
      before?.seq,
    );
    expect(await ledger().fillsByRun(aliceId, runId)).toHaveLength(0);

    await runs().transition(aliceId, runId, "paused", "running");

    // T0+1h nunca chega; T0+2h chega: gap interior também pausa.
    market.candles.push(candle(T0 + 2 * HOUR, 20));
    nowMs = T0 + 3 * HOUR;
    const gapped = await runner("worker-a").tickRun(runId);
    expect(gapped).toMatchObject({
      status: "paused",
      reason: "stale_market_data",
    });
    expect((await ledger().latestCheckpoint(aliceId, runId))?.seq).toBe(
      before?.seq,
    );
    expect(await ledger().fillsByRun(aliceId, runId)).toHaveLength(0);
    const orders = await ledger().ordersByRun(aliceId, runId);
    expect(orders).toHaveLength(0);
  });

  test("first tick works off-boundary and derives evaluateFrom from creation", async () => {
    const { created } = await createLive();
    expect(created.statusCode).toBe(201);
    const runId = (JSON.parse(created.payload) as { id: string }).id;
    await handle.pool.query(
      "UPDATE paper_runs SET created_at = $1 WHERE id = $2",
      [iso(T0), runId],
    );
    market.candles = [candle(T0 - 2 * HOUR, 20), candle(T0 - HOUR, 20)];
    nowMs = T0 + 30 * 60_000;
    const outcome = await runner("worker-a").tickRun(runId);
    expect(outcome.status).toBe("processed");
    const checkpoint = await ledger().latestCheckpoint(aliceId, runId);
    const state = checkpoint?.state as { evaluateFrom?: string };
    expect(state.evaluateFrom).toBe(iso(T0));
  });

  test("a missing warmup slot pauses the first tick without a checkpoint", async () => {
    const { created } = await createLive();
    expect(created.statusCode).toBe(201);
    const runId = (JSON.parse(created.payload) as { id: string }).id;
    await handle.pool.query(
      "UPDATE paper_runs SET created_at = $1 WHERE id = $2",
      [iso(T0 - 30 * 60_000), runId],
    );
    market.candles = [candle(T0 - 3 * HOUR, 100), candle(T0 - HOUR, 1)];
    const outcome = await runner("worker-a").tickRun(runId);
    expect(outcome).toMatchObject({
      status: "paused",
      reason: "stale_market_data",
    });
    expect(await ledger().latestCheckpoint(aliceId, runId)).toBeUndefined();
  });

  test("pause+resume during fetch discards the older tick via its claim token", async () => {
    const runId = await seededRun();
    market.candles.push(candle(T0, 20), candle(T0 + HOUR, 20));
    nowMs = T0 + 2 * HOUR;
    market.holdGate();
    const entered = market.fetchEntered;

    const older = runner("same-worker").tickRun(runId);
    await waitEntered(entered + 1);
    await runs().transition(aliceId, runId, "running", "paused");
    await runs().transition(aliceId, runId, "paused", "running");
    const newer = runner("same-worker").tickRun(runId);
    await waitEntered(entered + 2);
    market.releaseGate();

    expect((await older).status).toBe("skipped");
    expect((await newer).status).toBe("processed");
    expect(await ledger().fillsByRun(aliceId, runId)).toHaveLength(1);
    const checkpoint = await ledger().latestCheckpoint(aliceId, runId);
    const state = checkpoint?.state as {
      lastCandleAt?: Record<string, string>;
    };
    expect(state.lastCandleAt?.BTC).toBe(iso(T0 + HOUR));
  });

  test("stale tick failure does not pause a resumed run claimed by a newer tick", async () => {
    const runId = await seededRun();
    market.candles.push(candle(T0, 20));
    nowMs = T0 + HOUR;
    market.holdGate();
    const entered = market.fetchEntered;

    const older = runner("same-worker").tickRun(runId);
    await waitEntered(entered + 1);
    await runs().transition(aliceId, runId, "running", "paused");
    await runs().transition(aliceId, runId, "paused", "running");
    const newer = runner("same-worker").tickRun(runId);
    await waitEntered(entered + 2);
    market.fail = true;
    market.releaseGate();

    expect((await older).status).toBe("skipped");
    expect(await newer).toMatchObject({
      status: "paused",
      reason: "market_data_unavailable",
    });
    const row = await runs().byId(aliceId, runId);
    expect(row?.status).toBe("paused");
    expect(row?.failure_reason).toBe("market_data_unavailable");
  });

  test("runs list filters by kind before limit", async () => {
    const { created, versionId } = await createLive();
    expect(created.statusCode).toBe(201);
    const liveId = (JSON.parse(created.payload) as { id: string }).id;
    for (let i = 0; i < 3; i++) {
      await runs().create(aliceId, {
        strategyVersionId: versionId,
        kind: "backtest",
        interval: "1h",
        dateFrom: iso(T0),
        dateTo: iso(T0 + HOUR),
        startingBalance: 1000,
        feeBps: 0,
        slippageBps: 0,
        universe: FAKE_UNIVERSE,
      });
    }
    const liveOnly = await runs().list(aliceId, { kind: "live", limit: 1 });
    expect(liveOnly.map((r) => r.id)).toEqual([liveId]);
    const backtests = await runs().list(aliceId, {
      kind: "backtest",
      limit: 2,
    });
    expect(backtests).toHaveLength(2);
    expect(backtests.every((r) => r.kind === "backtest")).toBe(true);
  });

  test("tickAll pages past the first ten running runs", async () => {
    market.candles = Array.from({ length: 48 }, (_, i) =>
      candle(T0 - (48 - i) * HOUR, 20),
    );
    const runIds: string[] = [];
    for (let i = 0; i < 11; i++) {
      const { created } = await createLive();
      expect(created.statusCode).toBe(201);
      runIds.push((JSON.parse(created.payload) as { id: string }).id);
    }
    await handle.pool.query("UPDATE paper_runs SET created_at = $1", [
      iso(T0 - 30 * 60_000),
    ]);
    const outcomes = await runner("worker-a").tickAll();
    expect(outcomes).toHaveLength(11);
    expect(outcomes.every((o) => o.status === "processed")).toBe(true);
    for (const runId of runIds) {
      expect(await ledger().latestCheckpoint(aliceId, runId)).toBeDefined();
    }
  });
});
