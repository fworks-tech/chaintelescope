import { configureStore } from "@reduxjs/toolkit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PaperBacktestDto,
  PaperLiveDto,
  PaperStrategyDto,
  PaperStrategyVersionDto,
} from "@chaintelescope/shared";
import { HttpApiError } from "../../api/client.js";
import { authReducer, loginUser } from "../auth/authSlice.js";
import {
  createVersion,
  fetchLive,
  fetchOrders,
  fetchStrategies,
  paperReducer,
  pauseLive,
  selectAllStrategies,
  selectFillsByRun,
  selectLiveById,
  selectOrdersByRun,
  selectPaperError,
  selectVersionsFor,
  submitBacktest,
} from "./paperSlice.js";

vi.mock("../../api/client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client.js")>()),
  login: vi.fn(),
  listPaperStrategies: vi.fn(),
  createPaperVersion: vi.fn(),
  submitPaperBacktest: vi.fn(),
  getPaperOrders: vi.fn(),
  getPaperFills: vi.fn(),
  getPaperLive: vi.fn(),
  pausePaperLive: vi.fn(),
  refreshSession: vi.fn(),
}));

async function loadMocks() {
  const client = await import("../../api/client.js");
  return {
    listPaperStrategies: vi.mocked(client.listPaperStrategies),
    createPaperVersion: vi.mocked(client.createPaperVersion),
    submitPaperBacktest: vi.mocked(client.submitPaperBacktest),
    getPaperOrders: vi.mocked(client.getPaperOrders),
    getPaperFills: vi.mocked(client.getPaperFills),
    getPaperLive: vi.mocked(client.getPaperLive),
    pausePaperLive: vi.mocked(client.pausePaperLive),
    refreshSession: vi.mocked(client.refreshSession),
  };
}

const strategy = (id = "s1"): PaperStrategyDto => ({
  id,
  name: "Trend",
  description: "",
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const version = (versionNo = 1): PaperStrategyVersionDto => ({
  id: `v${versionNo}`,
  strategyId: "s1",
  versionNo,
  definition: {
    assets: ["BTC"],
    interval: "1h",
    indicators: [],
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
  },
  indicatorSetVersion: "indicators-v1",
  createdAt: "2026-01-01T00:00:00.000Z",
});

const backtest = (): PaperBacktestDto => ({
  id: "b1",
  strategyVersionId: "v1",
  kind: "backtest",
  status: "completed",
  interval: "1h",
  dateFrom: "2026-01-01T00:00:00.000Z",
  dateTo: "2026-01-02T00:00:00.000Z",
  startingBalance: 1000,
  feeBps: 40,
  slippageBps: 10,
  dataSource: "kraken",
  universe: {
    capturedAt: "2026-01-01T00:00:00.000Z",
    rankingSource: "coingecko",
    ranking: [],
    assets: [],
    excluded: [],
  },
  failureReason: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  startedAt: null,
  finishedAt: null,
  metrics: null,
  equityCurve: [],
  gaps: [],
  staleAssets: [],
});

const live = (status: PaperLiveDto["status"] = "running"): PaperLiveDto => ({
  id: "l1",
  strategyVersionId: "v1",
  kind: "live",
  status,
  interval: "1h",
  startingBalance: 1000,
  feeBps: 40,
  slippageBps: 10,
  dataSource: "kraken",
  universe: backtest().universe,
  failureReason: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  startedAt: null,
  finishedAt: null,
  cash: 1000,
  holdings: {},
  lastMarketDataAt: null,
  metrics: null,
  equityCurve: [],
  gaps: [],
  staleAssets: [],
});

async function makeAuthedStore() {
  const client = await import("../../api/client.js");
  vi.mocked(client.login).mockResolvedValueOnce({
    accessToken: "old-token",
    expiresIn: 900,
    user: { id: "u1", email: "a@b.co", role: "user" },
  });
  const store = configureStore({
    reducer: { auth: authReducer, paper: paperReducer },
  });
  await store.dispatch(loginUser({ email: "a@b.co", password: "pw" }));
  return store;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("paper store", () => {
  it("loads strategies through normalized selectors", async () => {
    const { listPaperStrategies } = await loadMocks();
    listPaperStrategies.mockResolvedValueOnce({ items: [strategy()] });
    const store = await makeAuthedStore();

    await store.dispatch(fetchStrategies());

    expect(listPaperStrategies).toHaveBeenCalledWith(
      "old-token",
      expect.anything(),
    );
    expect(selectAllStrategies(store.getState()).map((s) => s.id)).toEqual([
      "s1",
    ]);
  });

  it("appends created versions in order", async () => {
    const { createPaperVersion } = await loadMocks();
    createPaperVersion
      .mockResolvedValueOnce(version(1))
      .mockResolvedValueOnce(version(2));
    const store = await makeAuthedStore();
    const definition = version().definition;

    await store.dispatch(createVersion({ strategyId: "s1", definition }));
    await store.dispatch(createVersion({ strategyId: "s1", definition }));

    expect(
      selectVersionsFor("s1")(store.getState()).map((v) => v.versionNo),
    ).toEqual([1, 2]);
  });

  it("upserts a submitted backtest", async () => {
    const { submitPaperBacktest } = await loadMocks();
    submitPaperBacktest.mockResolvedValueOnce(backtest());
    const store = await makeAuthedStore();

    const result = await store.dispatch(
      submitBacktest({
        strategyVersionId: "v1",
        dateFrom: "2026-01-01T00:00:00.000Z",
        dateTo: "2026-01-02T00:00:00.000Z",
        startingBalance: 1000,
        feeBps: 40,
        slippageBps: 10,
      }),
    );

    expect(result.type).toBe("paper/submitBacktest/fulfilled");
    expect((result.payload as PaperBacktestDto).id).toBe("b1");
  });

  it("retries once with a refreshed token after a 401", async () => {
    const { listPaperStrategies, refreshSession } = await loadMocks();
    listPaperStrategies
      .mockRejectedValueOnce(new HttpApiError(401, "expired", "no_token"))
      .mockResolvedValueOnce({ items: [strategy()] });
    refreshSession.mockResolvedValueOnce({
      accessToken: "new-token",
      expiresIn: 900,
      user: { id: "u1", email: "a@b.co", role: "user" },
    });
    const store = await makeAuthedStore();

    await store.dispatch(fetchStrategies());

    expect(listPaperStrategies).toHaveBeenLastCalledWith(
      "new-token",
      expect.anything(),
    );
    expect(store.getState().auth.token).toBe("new-token");
    expect(selectAllStrategies(store.getState())).toHaveLength(1);
  });

  it("surfaces the original 401 when refresh also fails", async () => {
    const { listPaperStrategies, refreshSession } = await loadMocks();
    listPaperStrategies.mockRejectedValueOnce(
      new HttpApiError(401, "expired", "no_token"),
    );
    refreshSession.mockRejectedValueOnce(
      new HttpApiError(401, "no cookie", "no_token"),
    );
    const store = await makeAuthedStore();

    await store.dispatch(fetchStrategies());

    expect(selectPaperError(store.getState())).toMatchObject({
      code: "no_token",
      status: 401,
    });
  });

  it("appends ledger pages by cursor per run", async () => {
    const { getPaperOrders } = await loadMocks();
    const order = {
      id: "o1",
      runId: "b1",
      side: "buy" as const,
      type: "market" as const,
      asset: "BTC",
      quantity: 1,
      limitPrice: null,
      status: "filled",
      decidedCandle: "2026-01-01T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    getPaperOrders
      .mockResolvedValueOnce({ items: [order], nextCursor: "c2" })
      .mockResolvedValueOnce({ items: [], nextCursor: null });
    const store = await makeAuthedStore();

    await store.dispatch(fetchOrders({ kind: "backtests", runId: "b1" }));
    expect(
      selectOrdersByRun("backtests", "b1")(store.getState()).items,
    ).toHaveLength(1);
    expect(
      selectOrdersByRun("backtests", "b1")(store.getState()).nextCursor,
    ).toBe("c2");

    await store.dispatch(
      fetchOrders({ kind: "backtests", runId: "b1", cursor: "c2" }),
    );
    expect(
      selectOrdersByRun("backtests", "b1")(store.getState()).nextCursor,
    ).toBeNull();
    expect(selectFillsByRun("backtests", "b1")(store.getState()).items).toEqual(
      [],
    );
  });

  it("updates live status from lifecycle actions", async () => {
    const { pausePaperLive } = await loadMocks();
    pausePaperLive.mockResolvedValueOnce(live("paused"));
    const store = await makeAuthedStore();

    await store.dispatch(pauseLive("l1"));

    expect(selectLiveById(store.getState(), "l1")?.status).toBe("paused");
  });

  it("loads one live simulation by id", async () => {
    const { getPaperLive } = await loadMocks();
    getPaperLive.mockResolvedValueOnce(live());
    const store = await makeAuthedStore();

    await store.dispatch(fetchLive("l1"));

    expect(selectLiveById(store.getState(), "l1")?.cash).toBe(1000);
  });
});
