import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
  PaperFillDto,
  PaperOrderDto,
  PaperUniverseSnapshot,
} from "@chaintelescope/shared";
import {
  FillsTable,
  MetricsTiles,
  OrdersTable,
  PaperBanner,
  RunAssumptions,
  UniverseDisclosure,
} from "./PaperPanels.tsx";

const universe: PaperUniverseSnapshot = {
  capturedAt: "2026-01-01T00:00:00.000Z",
  rankingSource: "coingecko",
  ranking: [
    { rank: 1, symbol: "BTC", coinGeckoId: "bitcoin", marketCapUsd: 1 },
    { rank: 3, symbol: "USDT", coinGeckoId: "tether", marketCapUsd: 1 },
  ],
  assets: [
    { rank: 1, symbol: "BTC", coinGeckoId: "bitcoin", krakenPair: "XXBTZUSDT" },
  ],
  excluded: [{ rank: 3, symbol: "USDT", reason: "quote_asset" }],
};

const order: PaperOrderDto = {
  id: "o1",
  runId: "r1",
  side: "buy",
  type: "market",
  asset: "BTC",
  quantity: 0.5,
  limitPrice: null,
  status: "filled",
  decidedCandle: "2026-01-01T01:00:00.000Z",
  createdAt: "2026-01-01T01:00:00.000Z",
};

const fill: PaperFillDto = {
  id: "f1",
  orderId: "o1",
  side: "buy",
  asset: "BTC",
  quantity: 0.5,
  price: 100,
  fee: 0.4,
  candleTs: "2026-01-01T02:00:00.000Z",
  filledAt: "2026-01-01T02:00:00.000Z",
};

describe("PaperPanels", () => {
  it("labels every surface as simulated paper trading", () => {
    render(<PaperBanner />);
    expect(
      screen.getByText(/Simulated \(paper\) trading/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/No real orders/i)).toBeInTheDocument();
  });

  it("discloses the captured universe, exclusions and survivorship bias", () => {
    render(<UniverseDisclosure universe={universe} dataSource="kraken" />);
    expect(screen.getByText("XXBTZUSDT")).toBeInTheDocument();
    expect(screen.getByText(/Quote asset/)).toBeInTheDocument();
    expect(screen.getByText("Survivorship limitation")).toBeInTheDocument();
    expect(screen.getByText(/kraken/i)).toBeInTheDocument();
  });

  it("shows run assumptions with bps converted to percent", () => {
    render(
      <RunAssumptions
        startingBalance={1000}
        feeBps={40}
        slippageBps={10}
        interval="1h"
        dataSource="kraken"
      />,
    );
    expect(screen.getByText(/1,000\.00 USDT/)).toBeInTheDocument();
    expect(screen.getByText(/0\.40%/)).toBeInTheDocument();
    expect(screen.getByText(/0\.10%/)).toBeInTheDocument();
  });

  it("shows the failure message instead of empty when the ledger failed", () => {
    render(
      <OrdersTable
        orders={[]}
        nextCursor={null}
        onLoadMore={vi.fn()}
        errorMessage="Could not load orders — retry above."
      />,
    );
    expect(
      screen.getByText("Could not load orders — retry above."),
    ).toBeInTheDocument();
    expect(screen.queryByText("No orders yet.")).not.toBeInTheDocument();
  });

  it("renders orders and loads more through the cursor callback", () => {
    const onLoadMore = vi.fn();
    render(
      <OrdersTable orders={[order]} nextCursor="c2" onLoadMore={onLoadMore} />,
    );
    expect(screen.getByText("BTC")).toBeInTheDocument();
    expect(screen.getByText("filled")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Load more orders" }));
    expect(onLoadMore).toHaveBeenCalledOnce();
  });

  it("renders fills with price and fee, and empty states", () => {
    const { rerender } = render(
      <FillsTable fills={[fill]} nextCursor={null} onLoadMore={vi.fn()} />,
    );
    expect(screen.getByText("100.00")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Load more fills" }),
    ).not.toBeInTheDocument();

    rerender(<FillsTable fills={[]} nextCursor={null} onLoadMore={vi.fn()} />);
    expect(screen.getByText("No fills yet.")).toBeInTheDocument();
  });

  it("renders metric tiles with signed return and drawdown", () => {
    render(
      <MetricsTiles
        metrics={{
          netReturn: 0.1234,
          maxDrawdown: 0.05,
          winRate: 0.5,
          tradeCount: 4,
          feesTotal: 12.3,
        }}
      />,
    );
    expect(screen.getByText("+12.34%")).toBeInTheDocument();
    expect(screen.getByText("5.00%")).toBeInTheDocument();
    expect(screen.getByText("50.00%")).toBeInTheDocument();
  });
});
