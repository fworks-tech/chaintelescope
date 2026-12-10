import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PaperBacktestDto,
  PaperLiveDto,
  PaperStrategyDto,
} from "@chaintelescope/shared";
import { HttpApiError } from "../api/client.js";
import { authReducer } from "../store/auth/authSlice.js";
import { newsReducer } from "../store/news/newsSlice.js";
import { paperReducer } from "../store/paper/paperSlice.js";
import { scansReducer } from "../store/scans/scansSlice.js";
import { StoreProvider } from "../store/StoreProvider.tsx";
import { uploadProgressReducer } from "../store/uploadProgress/uploadProgressSlice.js";
import Paper from "./Paper.tsx";

vi.mock("../api/client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client.js")>()),
  listPaperStrategies: vi.fn(),
  createPaperStrategy: vi.fn(),
  updatePaperStrategy: vi.fn(),
  deletePaperStrategy: vi.fn(),
  listPaperBacktests: vi.fn(),
  listPaperLive: vi.fn(),
}));

async function loadMocks() {
  const client = await import("../api/client.js");
  return {
    listPaperStrategies: vi.mocked(client.listPaperStrategies),
    createPaperStrategy: vi.mocked(client.createPaperStrategy),
    updatePaperStrategy: vi.mocked(client.updatePaperStrategy),
    deletePaperStrategy: vi.mocked(client.deletePaperStrategy),
    listPaperBacktests: vi.mocked(client.listPaperBacktests),
    listPaperLive: vi.mocked(client.listPaperLive),
  };
}

const strategy = (over: Partial<PaperStrategyDto> = {}): PaperStrategyDto => ({
  id: "s1",
  name: "Trend",
  description: "rules",
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

const runBase = {
  strategyVersionId: "v1",
  interval: "1h" as const,
  startingBalance: 1000,
  feeBps: 40,
  slippageBps: 10,
  dataSource: "kraken",
  universe: {
    capturedAt: "2026-01-01T00:00:00.000Z",
    rankingSource: "coingecko" as const,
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
};

const backtest: PaperBacktestDto = {
  ...runBase,
  id: "b1",
  kind: "backtest",
  status: "completed",
  dateFrom: "2026-01-01T00:00:00.000Z",
  dateTo: "2026-01-02T00:00:00.000Z",
};

const live: PaperLiveDto = {
  ...runBase,
  id: "l1",
  kind: "live",
  status: "running",
  cash: 900,
  holdings: {},
  lastMarketDataAt: "2026-01-01T01:00:00.000Z",
};

function BuilderProbe() {
  const { id } = useParams();
  return <div>builder for {id}</div>;
}

function renderPaper() {
  const store = configureStore({
    reducer: {
      auth: authReducer,
      news: newsReducer,
      paper: paperReducer,
      scans: scansReducer,
      uploadProgress: uploadProgressReducer,
    },
  });
  // Seed an authenticated session directly (no login round-trip in page tests).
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
      <MemoryRouter initialEntries={["/paper"]}>
        <Routes>
          <Route path="/paper" element={<Paper />} />
          <Route
            path="/paper/strategies/:id/builder"
            element={<BuilderProbe />}
          />
          <Route
            path="/paper/backtests/:id"
            element={<div>backtest detail</div>}
          />
          <Route path="/paper/live/:id" element={<div>live detail</div>} />
        </Routes>
      </MemoryRouter>
    </StoreProvider>,
  );
  return { ...view, store };
}

async function mockReady() {
  const mocks = await loadMocks();
  mocks.listPaperStrategies.mockResolvedValue({ items: [strategy()] });
  mocks.listPaperBacktests.mockResolvedValue({ items: [backtest] });
  mocks.listPaperLive.mockResolvedValue({ items: [live] });
  return mocks;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Paper hub", () => {
  it("shows a loading state while fetching", async () => {
    const mocks = await loadMocks();
    mocks.listPaperStrategies.mockReturnValue(new Promise(() => {}));
    mocks.listPaperBacktests.mockResolvedValue({ items: [] });
    mocks.listPaperLive.mockResolvedValue({ items: [] });
    const { unmount } = renderPaper();
    expect(
      screen.getByText(/Loading your paper trading workspace/i),
    ).toBeInTheDocument();
    unmount();
  });

  it("lists strategies, backtests and live simulations with links", async () => {
    await mockReady();
    renderPaper();
    expect(
      await screen.findByRole("link", { name: "Trend" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Completed/ })).toHaveAttribute(
      "href",
      "/paper/backtests/b1",
    );
    expect(screen.getByRole("link", { name: /Running/ })).toHaveAttribute(
      "href",
      "/paper/live/l1",
    );
    expect(screen.getByText(/900\.00 USDT/)).toBeInTheDocument();
  });

  it("creates a strategy and opens its builder", async () => {
    const mocks = await mockReady();
    mocks.createPaperStrategy.mockResolvedValueOnce(
      strategy({ id: "s9", name: "New" }),
    );
    renderPaper();
    await screen.findByRole("link", { name: "Trend" });

    fireEvent.change(screen.getByLabelText(/Strategy name/), {
      target: { value: "New" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create strategy" }));

    expect(await screen.findByText("builder for s9")).toBeInTheDocument();
    expect(mocks.createPaperStrategy).toHaveBeenCalledWith(
      "tok",
      { name: "New", description: "" },
      expect.anything(),
    );
  });

  it("aborts an in-flight create when the hub unmounts", async () => {
    const mocks = await mockReady();
    let signal: AbortSignal | undefined;
    mocks.createPaperStrategy.mockImplementation(
      (_token, _payload, abortSignal) => {
        signal = abortSignal;
        return new Promise(() => {});
      },
    );
    const { unmount } = renderPaper();
    await screen.findByRole("link", { name: "Trend" });

    fireEvent.change(screen.getByLabelText(/Strategy name/), {
      target: { value: "New" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create strategy" }));
    await waitFor(() => expect(signal).toBeDefined());

    unmount();
    expect(signal?.aborted).toBe(true);
  });

  it("toggles the enabled state through the API", async () => {
    const mocks = await mockReady();
    mocks.updatePaperStrategy.mockResolvedValueOnce(
      strategy({ enabled: false }),
    );
    renderPaper();
    await screen.findByRole("link", { name: "Trend" });

    fireEvent.click(screen.getByRole("switch", { name: "Enable Trend" }));

    await waitFor(() =>
      expect(mocks.updatePaperStrategy).toHaveBeenCalledWith(
        "tok",
        "s1",
        { enabled: false },
        expect.anything(),
      ),
    );
  });

  it("shows a create error when the API rejects the strategy", async () => {
    const mocks = await mockReady();
    mocks.createPaperStrategy.mockRejectedValueOnce(
      new HttpApiError(409, "name exists", "duplicate_name"),
    );
    renderPaper();
    await screen.findByRole("link", { name: "Trend" });

    fireEvent.change(screen.getByLabelText(/Strategy name/), {
      target: { value: "New" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create strategy" }));

    expect(await screen.findByText(/name exists/)).toBeInTheDocument();
  });

  it("shows the error state and recovers through Try again", async () => {
    const mocks = await loadMocks();
    mocks.listPaperStrategies
      .mockRejectedValueOnce(
        new HttpApiError(503, "down", "paper_data_unavailable"),
      )
      .mockResolvedValueOnce({ items: [strategy()] });
    mocks.listPaperBacktests.mockResolvedValue({ items: [] });
    mocks.listPaperLive.mockResolvedValue({ items: [] });
    renderPaper();

    await waitFor(() =>
      expect(screen.getByText("Paper trading unavailable")).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("link", { name: "Trend" }),
    ).toBeInTheDocument();
  });
});
