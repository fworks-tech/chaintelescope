import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PaperLiveDto } from "@chaintelescope/shared";
import { HttpApiError } from "../api/client.js";
import { authReducer } from "../store/auth/authSlice.js";
import { newsReducer } from "../store/news/newsSlice.js";
import { paperReducer } from "../store/paper/paperSlice.js";
import { scansReducer } from "../store/scans/scansSlice.js";
import { StoreProvider } from "../store/StoreProvider.tsx";
import { uploadProgressReducer } from "../store/uploadProgress/uploadProgressSlice.js";
import LiveDetail from "./LiveDetail.tsx";

vi.mock("../api/client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client.js")>()),
  getPaperLive: vi.fn(),
  getPaperOrders: vi.fn(),
  getPaperFills: vi.fn(),
  pausePaperLive: vi.fn(),
  resumePaperLive: vi.fn(),
  stopPaperLive: vi.fn(),
}));

// Recharts stays out of jsdom timing here; the chart has its own test.
vi.mock("../components/EquityChart.tsx", () => ({
  default: () => <h2>Equity curve</h2>,
}));

async function loadMocks() {
  const client = await import("../api/client.js");
  return {
    getPaperLive: vi.mocked(client.getPaperLive),
    getPaperOrders: vi.mocked(client.getPaperOrders),
    getPaperFills: vi.mocked(client.getPaperFills),
    pausePaperLive: vi.mocked(client.pausePaperLive),
    resumePaperLive: vi.mocked(client.resumePaperLive),
    stopPaperLive: vi.mocked(client.stopPaperLive),
  };
}

const live = (over: Partial<PaperLiveDto> = {}): PaperLiveDto => ({
  id: "l1",
  strategyVersionId: "v1",
  kind: "live",
  status: "running",
  interval: "1h",
  startingBalance: 1000,
  feeBps: 40,
  slippageBps: 10,
  dataSource: "kraken",
  universe: {
    capturedAt: "2026-01-01T00:00:00.000Z",
    rankingSource: "coingecko",
    ranking: [],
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
  finishedAt: null,
  cash: 900,
  holdings: { BTC: 0.5 },
  lastMarketDataAt: "2026-01-01T05:00:00.000Z",
  metrics: null,
  equityCurve: [
    { timestamp: "2026-01-01T00:00:00.000Z", cash: 1000, equity: 1000 },
  ],
  gaps: [],
  staleAssets: [],
  ...over,
});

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
      <MemoryRouter initialEntries={["/paper/live/l1"]}>
        <Routes>
          <Route path="/paper/live/:id" element={<LiveDetail />} />
        </Routes>
      </MemoryRouter>
    </StoreProvider>,
  );
  return { ...view, store };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("LiveDetail", () => {
  it("renders the virtual portfolio and lifecycle controls", async () => {
    const mocks = await loadMocks();
    mocks.getPaperLive.mockResolvedValue(live());
    mocks.getPaperOrders.mockResolvedValue(emptyPage);
    mocks.getPaperFills.mockResolvedValue(emptyPage);
    renderDetail();

    expect(await screen.findByText("900.00 USDT")).toBeInTheDocument();
    expect(screen.getAllByText("BTC").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("0.5")).toBeInTheDocument();
    expect(
      screen.getAllByText(/Last market data/).length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      screen.getByRole("button", { name: "Pause simulation" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Stop simulation" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Resume simulation" }),
    ).toBeDisabled();
  });

  it("pauses through the API and flips the controls", async () => {
    const mocks = await loadMocks();
    mocks.getPaperLive.mockResolvedValue(live());
    mocks.getPaperOrders.mockResolvedValue(emptyPage);
    mocks.getPaperFills.mockResolvedValue(emptyPage);
    mocks.pausePaperLive.mockResolvedValueOnce(live({ status: "paused" }));
    renderDetail();
    await screen.findByText("900.00 USDT");

    fireEvent.click(screen.getByRole("button", { name: "Pause simulation" }));

    await waitFor(() =>
      expect(mocks.pausePaperLive).toHaveBeenCalledWith(
        "tok",
        "l1",
        expect.anything(),
      ),
    );
    expect(
      await screen.findByRole("button", { name: "Resume simulation" }),
    ).toBeEnabled();
  });

  it("explains a stale-data pause without fabricated fills", async () => {
    const mocks = await loadMocks();
    mocks.getPaperLive.mockResolvedValue(
      live({ status: "paused", failureReason: "stale_market_data" }),
    );
    mocks.getPaperOrders.mockResolvedValue(emptyPage);
    mocks.getPaperFills.mockResolvedValue(emptyPage);
    renderDetail();

    expect(
      await screen.findByText(/paused and no fills were fabricated/i),
    ).toBeInTheDocument();
  });

  it("refreshes on demand", async () => {
    const mocks = await loadMocks();
    mocks.getPaperLive.mockResolvedValue(live());
    mocks.getPaperOrders.mockResolvedValue(emptyPage);
    mocks.getPaperFills.mockResolvedValue(emptyPage);
    renderDetail();
    await screen.findByText("900.00 USDT");

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

    await waitFor(() =>
      expect(mocks.getPaperLive.mock.calls.length).toBeGreaterThanOrEqual(2),
    );
  });

  it("shows the error state and recovers through Try again", async () => {
    const mocks = await loadMocks();
    mocks.getPaperLive
      .mockRejectedValueOnce(new HttpApiError(404, "gone", "live_not_found"))
      .mockResolvedValueOnce(live());
    mocks.getPaperOrders.mockResolvedValue(emptyPage);
    mocks.getPaperFills.mockResolvedValue(emptyPage);
    renderDetail();

    expect(
      await screen.findByText("Live simulation unavailable"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("900.00 USDT")).toBeInTheDocument();
  });
});

describe("LiveDetail lifecycle failures", () => {
  it("shows the server error when Pause fails", async () => {
    const mocks = await loadMocks();
    mocks.getPaperLive.mockResolvedValue(live());
    mocks.getPaperOrders.mockResolvedValue(emptyPage);
    mocks.getPaperFills.mockResolvedValue(emptyPage);
    mocks.pausePaperLive.mockRejectedValueOnce(
      new HttpApiError(503, "pause down"),
    );
    renderDetail();
    await screen.findByText("900.00 USDT");

    fireEvent.click(screen.getByRole("button", { name: "Pause simulation" }));

    expect(await screen.findByText(/pause down/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Pause simulation" }),
    ).toBeEnabled();
  });
});
