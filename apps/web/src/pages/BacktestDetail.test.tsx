import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PaperBacktestDto } from "@chaintelescope/shared";
import { HttpApiError } from "../api/client.js";
import { authReducer } from "../store/auth/authSlice.js";
import { newsReducer } from "../store/news/newsSlice.js";
import { paperReducer } from "../store/paper/paperSlice.js";
import { scansReducer } from "../store/scans/scansSlice.js";
import { StoreProvider } from "../store/StoreProvider.tsx";
import { uploadProgressReducer } from "../store/uploadProgress/uploadProgressSlice.js";
import BacktestDetail from "./BacktestDetail.tsx";

vi.mock("../api/client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client.js")>()),
  getPaperBacktest: vi.fn(),
  getPaperOrders: vi.fn(),
  getPaperFills: vi.fn(),
}));

// Recharts stays out of jsdom timing here; the chart has its own test.
vi.mock("../components/EquityChart.tsx", () => ({
  default: () => <h2>Equity curve</h2>,
}));

async function loadMocks() {
  const client = await import("../api/client.js");
  return {
    getPaperBacktest: vi.mocked(client.getPaperBacktest),
    getPaperOrders: vi.mocked(client.getPaperOrders),
    getPaperFills: vi.mocked(client.getPaperFills),
  };
}

const backtest: PaperBacktestDto = {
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
    ranking: [
      { rank: 1, symbol: "BTC", coinGeckoId: "bitcoin", marketCapUsd: 1 },
    ],
    assets: [
      {
        rank: 1,
        symbol: "BTC",
        coinGeckoId: "bitcoin",
        krakenPair: "XXBTZUSDT",
      },
    ],
    excluded: [],
  },
  failureReason: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:05:00.000Z",
  metrics: {
    netReturn: 0.1234,
    maxDrawdown: 0.05,
    winRate: 0.5,
    tradeCount: 4,
    feesTotal: 12.3,
  },
  equityCurve: [
    { timestamp: "2026-01-01T00:00:00.000Z", cash: 1000, equity: 1000 },
    { timestamp: "2026-01-01T01:00:00.000Z", cash: 900, equity: 1123 },
  ],
  gaps: ["2026-01-01T03:00:00.000Z", "2026-01-01T04:00:00.000Z"],
  staleAssets: ["BTC"],
};

const emptyPage = { items: [], nextCursor: null };

function renderDetail() {
  const store = configureStore({
    reducer: {
      auth: authReducer,
      news: newsReducer,
      paper: paperReducer,
      scans: scansReducer,
      uploadProgress: uploadProgressReducer,
    },
  });
  store.dispatch({
    type: "auth/login/fulfilled",
    payload: {
      accessToken: "tok",
      expiresIn: 900,
      user: { id: "u1", email: "a@b.co", role: "user" },
    },
    meta: { arg: { email: "a@b.co", password: "pw" }, requestId: "r" },
  });
  const view = render(
    <StoreProvider store={store}>
      <MemoryRouter initialEntries={["/paper/backtests/b1"]}>
        <Routes>
          <Route path="/paper/backtests/:id" element={<BacktestDetail />} />
        </Routes>
      </MemoryRouter>
    </StoreProvider>,
  );
  return { ...view, store };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("BacktestDetail", () => {
  it("shows a loading state while fetching", async () => {
    const mocks = await loadMocks();
    mocks.getPaperBacktest.mockReturnValue(new Promise(() => {}));
    mocks.getPaperOrders.mockResolvedValue(emptyPage);
    mocks.getPaperFills.mockResolvedValue(emptyPage);
    const { unmount } = renderDetail();
    expect(screen.getByText(/Loading backtest/i)).toBeInTheDocument();
    unmount();
  });

  it("renders metrics, equity, assumptions, universe and ledger", async () => {
    const mocks = await loadMocks();
    mocks.getPaperBacktest.mockResolvedValue(backtest);
    mocks.getPaperFills.mockResolvedValue({
      items: [
        {
          id: "f1",
          orderId: "o1",
          side: "buy",
          asset: "BTC",
          quantity: 0.5,
          price: 100,
          fee: 0.4,
          candleTs: "2026-01-01T02:00:00.000Z",
          filledAt: "2026-01-01T02:00:00.000Z",
        },
      ],
      nextCursor: null,
    });
    mocks.getPaperOrders.mockResolvedValueOnce({
      items: [
        {
          id: "o1",
          runId: "b1",
          side: "buy",
          type: "market",
          asset: "BTC",
          quantity: 0.5,
          limitPrice: null,
          status: "filled",
          decidedCandle: "2026-01-01T01:00:00.000Z",
          createdAt: "2026-01-01T01:00:00.000Z",
        },
      ],
      nextCursor: "c2",
    });
    mocks.getPaperOrders.mockResolvedValueOnce({
      items: [
        {
          id: "o2",
          runId: "b1",
          side: "sell",
          type: "market",
          asset: "ETH",
          quantity: 2,
          limitPrice: null,
          status: "filled",
          decidedCandle: "2026-01-01T05:00:00.000Z",
          createdAt: "2026-01-01T05:00:00.000Z",
        },
      ],
      nextCursor: null,
    });
    renderDetail();

    expect(await screen.findByText("+12.34%")).toBeInTheDocument();
    expect(
      await screen.findByRole(
        "heading",
        { name: "Equity curve" },
        { timeout: 5000 },
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("XXBTZUSDT")).toBeInTheDocument();
    expect(screen.getByText(/2 missing candles/)).toBeInTheDocument();
    expect(screen.getByText(/Stale assets: BTC/)).toBeInTheDocument();
    expect(
      screen.getByRole("table", { name: "Paper orders" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Load more orders" }));
    expect(await screen.findByText("ETH")).toBeInTheDocument();
    await waitFor(() =>
      expect(mocks.getPaperOrders).toHaveBeenLastCalledWith(
        "tok",
        "backtests",
        "b1",
        { cursor: "c2", limit: 50 },
        expect.anything(),
      ),
    );
  });

  it("shows the error state and recovers through Try again", async () => {
    const mocks = await loadMocks();
    mocks.getPaperBacktest
      .mockRejectedValueOnce(
        new HttpApiError(404, "gone", "backtest_not_found"),
      )
      .mockResolvedValueOnce(backtest);
    mocks.getPaperOrders.mockResolvedValue(emptyPage);
    mocks.getPaperFills.mockResolvedValue(emptyPage);
    renderDetail();

    expect(await screen.findByText("Backtest unavailable")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("+12.34%")).toBeInTheDocument();
  });
});

describe("BacktestDetail ledger failures", () => {
  it("shows an orders error with retry instead of an empty table", async () => {
    const mocks = await loadMocks();
    mocks.getPaperBacktest.mockResolvedValue(backtest);
    mocks.getPaperOrders
      .mockRejectedValueOnce(new HttpApiError(503, "down"))
      .mockResolvedValueOnce({
        items: [
          {
            id: "o1",
            runId: "b1",
            side: "buy",
            type: "market",
            asset: "BTC",
            quantity: 0.5,
            limitPrice: null,
            status: "filled",
            decidedCandle: "2026-01-01T01:00:00.000Z",
            createdAt: "2026-01-01T01:00:00.000Z",
          },
        ],
        nextCursor: null,
      });
    mocks.getPaperFills.mockResolvedValue(emptyPage);
    renderDetail();

    expect(await screen.findByText(/Orders unavailable/)).toBeInTheDocument();
    expect(screen.getByText(/Could not load orders/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry orders" }));
    expect(
      await screen.findByRole("table", { name: "Paper orders" }),
    ).toBeInTheDocument();
  });
});

describe("BacktestDetail load-more failures", () => {
  it("retries the failed cursor page without discarding loaded pages", async () => {
    const mocks = await loadMocks();
    mocks.getPaperBacktest.mockResolvedValue(backtest);
    mocks.getPaperOrders
      .mockResolvedValueOnce({
        items: [
          {
            id: "o1",
            runId: "b1",
            side: "buy",
            type: "market",
            asset: "BTC",
            quantity: 0.5,
            limitPrice: null,
            status: "filled",
            decidedCandle: "2026-01-01T01:00:00.000Z",
            createdAt: "2026-01-01T01:00:00.000Z",
          },
        ],
        nextCursor: "c2",
      })
      .mockRejectedValueOnce(new HttpApiError(503, "down"))
      .mockResolvedValueOnce({
        items: [
          {
            id: "o2",
            runId: "b1",
            side: "sell",
            type: "market",
            asset: "ETH",
            quantity: 2,
            limitPrice: null,
            status: "filled",
            decidedCandle: "2026-01-01T05:00:00.000Z",
            createdAt: "2026-01-01T05:00:00.000Z",
          },
        ],
        nextCursor: null,
      });
    mocks.getPaperFills.mockResolvedValue(emptyPage);
    renderDetail();
    await screen.findByRole("table", { name: "Paper orders" });

    fireEvent.click(screen.getByRole("button", { name: "Load more orders" }));
    expect(await screen.findByText(/Orders unavailable/)).toBeInTheDocument();
    expect(screen.getAllByText("BTC").length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole("button", { name: "Retry orders" }));
    expect(await screen.findByText("ETH")).toBeInTheDocument();
    expect(mocks.getPaperOrders).toHaveBeenLastCalledWith(
      "tok",
      "backtests",
      "b1",
      { cursor: "c2", limit: 50 },
      expect.anything(),
    );
  });
});
