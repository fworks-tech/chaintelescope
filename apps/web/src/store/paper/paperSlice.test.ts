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
  createStrategy,
  createVersion,
  stopLive,
  fetchBacktest,
  fetchBacktests,
  fetchVersions,
  updateStrategy,
  fetchLive,
  fetchOrders,
  deleteStrategy,
  pauseLive,
  fetchStrategies,
  paperReducer,
  selectAllStrategies,
  selectFillsByRun,
  selectLiveById,
  selectOrdersByRun,
  selectPaperError,
  selectVersionsFor,
  submitBacktest,
} from "./paperSlice.js";
import { logoutUser } from "../auth/authSlice.js";

vi.mock("../../api/client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client.js")>()),
  login: vi.fn(),
  listPaperStrategies: vi.fn(),
  createPaperStrategy: vi.fn(),
  listPaperVersions: vi.fn(),
  listPaperBacktests: vi.fn(),
  getPaperBacktest: vi.fn(),
  updatePaperStrategy: vi.fn(),
  deletePaperStrategy: vi.fn(),
  stopPaperLive: vi.fn(),
  logout: vi.fn(),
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
    createPaperStrategy: vi.mocked(client.createPaperStrategy),
    listPaperVersions: vi.mocked(client.listPaperVersions),
    listPaperBacktests: vi.mocked(client.listPaperBacktests),
    getPaperBacktest: vi.mocked(client.getPaperBacktest),
    updatePaperStrategy: vi.mocked(client.updatePaperStrategy),
    deletePaperStrategy: vi.mocked(client.deletePaperStrategy),
    stopPaperLive: vi.mocked(client.stopPaperLive),
    logout: vi.mocked(client.logout),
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
  vi.resetAllMocks();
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

  it("does not retry a write with a token refreshed across logout", async () => {
    const { createPaperStrategy, refreshSession, logout } = await loadMocks();
    createPaperStrategy
      .mockRejectedValueOnce(new HttpApiError(401, "expired", "no_token"))
      .mockResolvedValueOnce(strategy());
    let resolveRefresh!: (value: {
      accessToken: string;
      expiresIn: number;
      user: { id: string; email: string; role: "user" };
    }) => void;
    refreshSession.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRefresh = resolve;
      }),
    );
    logout.mockResolvedValueOnce(undefined);
    const store = await makeAuthedStore();

    const creating = store.dispatch(
      createStrategy({ name: "Trend", description: "" }),
    );
    await vi.waitFor(() => expect(refreshSession).toHaveBeenCalledOnce());
    await store.dispatch(logoutUser());
    resolveRefresh({
      accessToken: "new-token",
      expiresIn: 900,
      user: { id: "u1", email: "a@b.co", role: "user" },
    });
    await creating;

    expect(createPaperStrategy).toHaveBeenCalledOnce();
    expect(store.getState().auth.token).toBeNull();
  });

  it("does not retry a write after refresh switches to another account", async () => {
    const { createPaperStrategy, refreshSession } = await loadMocks();
    createPaperStrategy
      .mockRejectedValueOnce(new HttpApiError(401, "expired", "no_token"))
      .mockResolvedValueOnce(strategy());
    // Another tab signed in as B, so the shared refresh cookie now
    // resolves to B's session while this tab's write was captured for A.
    refreshSession.mockResolvedValueOnce({
      accessToken: "b-token",
      expiresIn: 900,
      user: { id: "u2", email: "b@b.co", role: "user" },
    });
    const store = await makeAuthedStore();

    const result = await store.dispatch(
      createStrategy({ name: "Trend", description: "" }),
    );

    expect(refreshSession).toHaveBeenCalledOnce();
    expect(createStrategy.rejected.match(result)).toBe(true);
    expect(createPaperStrategy).toHaveBeenCalledOnce();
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

describe("paper store hardening", () => {
  it("follows the version cursor instead of stopping at page one", async () => {
    const { listPaperVersions } = await loadMocks();
    listPaperVersions
      .mockResolvedValueOnce({
        items: [version(1)],
        nextCursor: "cursor-2",
      })
      .mockResolvedValueOnce({
        items: [version(2)],
        nextCursor: null,
      });
    const store = await makeAuthedStore();

    await store.dispatch(fetchVersions("s1"));

    expect(
      selectVersionsFor("s1")(store.getState()).map((v) => v.versionNo),
    ).toEqual([1, 2]);
    expect(listPaperVersions).toHaveBeenLastCalledWith(
      "old-token",
      "s1",
      { limit: 100, cursor: "cursor-2" },
      expect.anything(),
    );
  });

  it("follows more than twenty version pages to the newest revision", async () => {
    const { listPaperVersions } = await loadMocks();
    listPaperVersions.mockImplementation((_token, _strategyId, args) => {
      const page = args?.cursor === undefined ? 1 : Number(args.cursor) + 1;
      return Promise.resolve({
        items: [version(page)],
        nextCursor: page < 25 ? String(page) : null,
      });
    });
    const store = await makeAuthedStore();

    await store.dispatch(fetchVersions("s1"));

    expect(listPaperVersions).toHaveBeenCalledTimes(25);
    expect(
      selectVersionsFor("s1")(store.getState()).map((v) => v.versionNo),
    ).toEqual(Array.from({ length: 25 }, (_unused, index) => index + 1));
  });

  it("fails when version history never ends", async () => {
    const { listPaperVersions } = await loadMocks();
    listPaperVersions.mockImplementation((_token, _strategyId, args) => {
      const page = args?.cursor === undefined ? 1 : Number(args.cursor) + 1;
      return Promise.resolve({
        items: [version(page)],
        nextCursor: String(page),
      });
    });
    const store = await makeAuthedStore();

    const result = await store.dispatch(fetchVersions("s1"));

    expect(fetchVersions.rejected.match(result)).toBe(true);
    expect(listPaperVersions).toHaveBeenCalledTimes(200);
  });

  it("does not overwrite a full report with the list placeholder", async () => {
    const { getPaperBacktest, listPaperBacktests } = await loadMocks();
    const full = {
      ...backtest(),
      metrics: {
        netReturn: 0.1,
        maxDrawdown: 0.02,
        winRate: 0.5,
        tradeCount: 2,
        feesTotal: 3,
      },
      equityCurve: [
        { timestamp: "2026-01-01T00:00:00.000Z", cash: 1000, equity: 1000 },
      ],
    };
    getPaperBacktest.mockResolvedValueOnce(full);
    listPaperBacktests.mockResolvedValueOnce({ items: [backtest()] });
    const store = await makeAuthedStore();

    await store.dispatch(fetchBacktest("b1"));
    await store.dispatch(fetchBacktests());

    const saved = (await import("./paperSlice.js")).selectBacktestById(
      store.getState(),
      "b1",
    );
    expect(saved?.metrics?.netReturn).toBe(0.1);
    expect(saved?.equityCurve).toHaveLength(1);
  });

  it("applies overlapping mutations to different strategies independently", async () => {
    const { listPaperStrategies, updatePaperStrategy } = await loadMocks();
    listPaperStrategies.mockResolvedValueOnce({
      items: [strategy("s1"), strategy("s2")],
    });
    const resolvers = new Map<string, (v: PaperStrategyDto) => void>();
    updatePaperStrategy.mockImplementation(
      (_token: string, id: string) =>
        new Promise<PaperStrategyDto>((resolve) => {
          resolvers.set(id, resolve);
        }),
    );
    const store = await makeAuthedStore();
    await store.dispatch(fetchStrategies());

    const first = store.dispatch(
      updateStrategy({ id: "s1", patch: { enabled: false } }),
    );
    const second = store.dispatch(
      updateStrategy({ id: "s2", patch: { enabled: false } }),
    );
    resolvers.get("s2")!({ ...strategy("s2"), enabled: false });
    resolvers.get("s1")!({ ...strategy("s1"), enabled: false });
    await Promise.all([first, second]);

    const byId = (await import("./paperSlice.js")).selectAllStrategies(
      store.getState(),
    );
    expect(byId.map((s) => s.enabled)).toEqual([false, false]);
  });

  it("clears the private cache on logout", async () => {
    const { listPaperStrategies, logout } = await loadMocks();
    listPaperStrategies.mockResolvedValueOnce({ items: [strategy()] });
    logout.mockResolvedValueOnce(undefined);
    const store = await makeAuthedStore();
    await store.dispatch(fetchStrategies());
    expect(selectAllStrategies(store.getState())).toHaveLength(1);

    await store.dispatch(logoutUser());

    expect(selectAllStrategies(store.getState())).toEqual([]);
    expect(selectVersionsFor("s1")(store.getState())).toEqual([]);
  });
});

describe("paper mutation ordering", () => {
  it("does not resurrect a deleted strategy from a late update", async () => {
    const { listPaperStrategies, updatePaperStrategy, deletePaperStrategy } =
      await loadMocks();
    listPaperStrategies.mockResolvedValueOnce({ items: [strategy("s1")] });
    let resolveUpdate!: (v: PaperStrategyDto) => void;
    updatePaperStrategy.mockReturnValueOnce(
      new Promise<PaperStrategyDto>((resolve) => {
        resolveUpdate = resolve;
      }),
    );
    deletePaperStrategy.mockResolvedValueOnce(undefined);
    const store = await makeAuthedStore();
    await store.dispatch(fetchStrategies());

    const updating = store.dispatch(
      updateStrategy({ id: "s1", patch: { enabled: false } }),
    );
    await store.dispatch(deleteStrategy("s1"));
    resolveUpdate({ ...strategy("s1"), enabled: false });
    await updating;

    expect(selectAllStrategies(store.getState())).toEqual([]);
  });

  it("keeps the newest lifecycle result per simulation", async () => {
    const { getPaperLive, pausePaperLive, stopPaperLive } = await loadMocks();
    getPaperLive.mockResolvedValueOnce(live("running"));
    let resolvePause!: (v: PaperLiveDto) => void;
    let resolveStop!: (v: PaperLiveDto) => void;
    pausePaperLive.mockReturnValueOnce(
      new Promise<PaperLiveDto>((resolve) => {
        resolvePause = resolve;
      }),
    );
    stopPaperLive.mockReturnValueOnce(
      new Promise<PaperLiveDto>((resolve) => {
        resolveStop = resolve;
      }),
    );
    const store = await makeAuthedStore();
    const { fetchLive } = await import("./paperSlice.js");
    await store.dispatch(fetchLive("l1"));

    const pausing = store.dispatch(pauseLive("l1"));
    const stopping = store.dispatch(stopLive("l1"));
    resolveStop(live("stopped"));
    resolvePause(live("paused"));
    await Promise.all([pausing, stopping]);

    const { selectLiveById } = await import("./paperSlice.js");
    expect(selectLiveById(store.getState(), "l1")?.status).toBe("stopped");
  });
});

describe("paper mutation ordering on failure", () => {
  it("retains a successful update when the superseding delete fails", async () => {
    const { listPaperStrategies, updatePaperStrategy, deletePaperStrategy } =
      await loadMocks();
    listPaperStrategies.mockResolvedValueOnce({ items: [strategy("s1")] });
    let resolveUpdate!: (v: PaperStrategyDto) => void;
    updatePaperStrategy.mockReturnValueOnce(
      new Promise<PaperStrategyDto>((resolve) => {
        resolveUpdate = resolve;
      }),
    );
    deletePaperStrategy.mockRejectedValueOnce(
      new HttpApiError(503, "delete down"),
    );
    const store = await makeAuthedStore();
    await store.dispatch(fetchStrategies());

    const updating = store.dispatch(
      updateStrategy({ id: "s1", patch: { enabled: false } }),
    );
    await store.dispatch(deleteStrategy("s1"));
    resolveUpdate({ ...strategy("s1"), enabled: false });
    await updating;

    const { selectAllStrategies } = await import("./paperSlice.js");
    expect(selectAllStrategies(store.getState()).map((s) => s.enabled)).toEqual(
      [false],
    );
  });
});
