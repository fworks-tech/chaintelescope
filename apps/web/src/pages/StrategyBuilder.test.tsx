import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PaperStrategyDefinition,
  PaperStrategyVersionDto,
} from "@chaintelescope/shared";
import { HttpApiError } from "../api/client.js";
import { authReducer } from "../store/auth/authSlice.js";
import { newsReducer } from "../store/news/newsSlice.js";
import { paperReducer } from "../store/paper/paperSlice.js";
import { scansReducer } from "../store/scans/scansSlice.js";
import { StoreProvider } from "../store/StoreProvider.tsx";
import { uploadProgressReducer } from "../store/uploadProgress/uploadProgressSlice.js";
import StrategyBuilder from "./StrategyBuilder.tsx";

vi.mock("../api/client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client.js")>()),
  listPaperStrategies: vi.fn(),
  listPaperVersions: vi.fn(),
  createPaperVersion: vi.fn(),
  submitPaperBacktest: vi.fn(),
  createPaperLive: vi.fn(),
}));

async function loadMocks() {
  const client = await import("../api/client.js");
  return {
    listPaperStrategies: vi.mocked(client.listPaperStrategies),
    listPaperVersions: vi.mocked(client.listPaperVersions),
    createPaperVersion: vi.mocked(client.createPaperVersion),
    submitPaperBacktest: vi.mocked(client.submitPaperBacktest),
    createPaperLive: vi.mocked(client.createPaperLive),
  };
}

const definition: PaperStrategyDefinition = {
  assets: ["BTC", "ETH"],
  interval: "1d",
  indicators: [{ id: "trend", type: "SMA", params: { period: 20 } }],
  entry: {
    op: "and",
    conditions: [
      {
        left: { kind: "price", field: "close" },
        op: "crossAbove",
        right: { kind: "indicator", id: "trend", output: "value" },
      },
    ],
  },
  exit: {
    op: "and",
    conditions: [
      {
        left: { kind: "price", field: "close" },
        op: "crossBelow",
        right: { kind: "indicator", id: "trend", output: "value" },
      },
    ],
  },
};

const version = (versionNo: number): PaperStrategyVersionDto => ({
  id: `v${versionNo}`,
  strategyId: "s1",
  versionNo,
  definition,
  indicatorSetVersion: "indicators-v1",
  createdAt: "2026-01-01T00:00:00.000Z",
});

function Probe({ label }: { label: string }) {
  const { id } = useParams();
  return (
    <div>
      {label} {id}
    </div>
  );
}

function renderBuilder() {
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
      <MemoryRouter initialEntries={["/paper/strategies/s1/builder"]}>
        <Routes>
          <Route
            path="/paper/strategies/:id/builder"
            element={<StrategyBuilder />}
          />
          <Route
            path="/paper/backtests/:id"
            element={<Probe label="backtest" />}
          />
          <Route path="/paper/live/:id" element={<Probe label="live" />} />
        </Routes>
      </MemoryRouter>
    </StoreProvider>,
  );
  return { ...view, store };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("StrategyBuilder", () => {
  it("reloads the latest saved definition unchanged", async () => {
    const mocks = await loadMocks();
    mocks.listPaperStrategies.mockResolvedValue({
      items: [
        {
          id: "s1",
          name: "Trend",
          description: "",
          enabled: true,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    mocks.listPaperVersions.mockResolvedValue({
      items: [version(1)],
      nextCursor: null,
    });
    renderBuilder();

    expect(await screen.findByLabelText("Indicator 1 id")).toHaveValue("trend");
    expect(screen.getByLabelText("Indicator 1 period")).toHaveValue(20);
    expect(screen.getByText("BTC")).toBeInTheDocument();
    expect(screen.getByText("ETH")).toBeInTheDocument();
    expect(screen.getByText(/Saved as version 1/)).toBeInTheDocument();
  });

  it("blocks saving with field errors until the definition is valid", async () => {
    const mocks = await loadMocks();
    mocks.listPaperStrategies.mockResolvedValue({ items: [] });
    mocks.listPaperVersions.mockResolvedValue({
      items: [version(1)],
      nextCursor: null,
    });
    renderBuilder();
    await screen.findByLabelText("Indicator 1 id");

    fireEvent.change(screen.getByLabelText("Indicator 1 period"), {
      target: { value: "0" },
    });
    expect(
      await screen.findByText(/indicators\[0\]\.params\.period/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Save new version" }),
    ).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Indicator 1 period"), {
      target: { value: "20" },
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save new version" }),
      ).toBeEnabled(),
    );
  });

  it("saves a new version and reports its number", async () => {
    const mocks = await loadMocks();
    mocks.listPaperStrategies.mockResolvedValue({ items: [] });
    mocks.listPaperVersions.mockResolvedValue({
      items: [version(1)],
      nextCursor: null,
    });
    mocks.createPaperVersion.mockResolvedValueOnce(version(2));
    renderBuilder();
    await screen.findByLabelText("Indicator 1 id");

    fireEvent.click(screen.getByRole("button", { name: "Save new version" }));

    expect(await screen.findByText(/Saved as version 2/)).toBeInTheDocument();
    expect(mocks.createPaperVersion).toHaveBeenCalledWith(
      "tok",
      "s1",
      { ...definition, kind: "signal" },
      expect.anything(),
    );
  });

  it("runs a backtest from the saved version and navigates to the report", async () => {
    const mocks = await loadMocks();
    mocks.listPaperStrategies.mockResolvedValue({ items: [] });
    mocks.listPaperVersions.mockResolvedValue({
      items: [version(1)],
      nextCursor: null,
    });
    mocks.submitPaperBacktest.mockResolvedValueOnce({
      id: "b42",
      strategyVersionId: "v1",
      kind: "backtest",
      status: "completed",
    } as never);
    renderBuilder();
    await screen.findByLabelText("Indicator 1 id");

    fireEvent.click(screen.getByRole("button", { name: "Run backtest" }));

    expect(await screen.findByText("backtest b42")).toBeInTheDocument();
    expect(mocks.submitPaperBacktest).toHaveBeenCalledWith(
      "tok",
      expect.objectContaining({
        strategyVersionId: "v1",
        startingBalance: 10000,
        feeBps: 40,
        slippageBps: 10,
      }),
      expect.anything(),
    );
  });

  it("starts a live simulation from the saved version", async () => {
    const mocks = await loadMocks();
    mocks.listPaperStrategies.mockResolvedValue({ items: [] });
    mocks.listPaperVersions.mockResolvedValue({
      items: [version(1)],
      nextCursor: null,
    });
    mocks.createPaperLive.mockResolvedValueOnce({
      id: "l7",
      kind: "live",
      status: "running",
    } as never);
    renderBuilder();
    await screen.findByLabelText("Indicator 1 id");

    fireEvent.click(
      screen.getByRole("button", { name: "Start live simulation" }),
    );

    expect(await screen.findByText("live l7")).toBeInTheDocument();
  });

  it("shows the load error and recovers through Try again", async () => {
    const mocks = await loadMocks();
    mocks.listPaperStrategies.mockResolvedValue({ items: [] });
    mocks.listPaperVersions
      .mockRejectedValueOnce(new HttpApiError(503, "down"))
      .mockResolvedValueOnce({ items: [version(1)], nextCursor: null });
    renderBuilder();

    expect(await screen.findByText("Strategy unavailable")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByLabelText("Indicator 1 id")).toBeInTheDocument();
  });
});

describe("StrategyBuilder submission guards", () => {
  it("ignores a second Save activation while the first is pending", async () => {
    const mocks = await loadMocks();
    mocks.listPaperStrategies.mockResolvedValue({ items: [] });
    mocks.listPaperVersions.mockResolvedValue({
      items: [version(1)],
      nextCursor: null,
    });
    let resolveSave!: (v: PaperStrategyVersionDto) => void;
    mocks.createPaperVersion.mockReturnValueOnce(
      new Promise<PaperStrategyVersionDto>((resolve) => {
        resolveSave = resolve;
      }),
    );
    renderBuilder();
    await screen.findByLabelText("Indicator 1 id");

    const save = screen.getByRole("button", { name: "Save new version" });
    fireEvent.click(save);
    fireEvent.click(save);
    resolveSave(version(2));

    expect(await screen.findByText(/Saved as version 2/)).toBeInTheDocument();
    expect(mocks.createPaperVersion).toHaveBeenCalledOnce();
  });
});
