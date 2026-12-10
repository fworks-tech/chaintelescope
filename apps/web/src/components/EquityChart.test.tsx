import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import EquityChart from "./EquityChart.tsx";

describe("EquityChart", () => {
  it("shows an empty state without points", () => {
    render(<EquityChart points={[]} />);
    expect(screen.getByText("No equity data yet.")).toBeInTheDocument();
  });

  it("renders the equity heading with points", () => {
    render(
      <EquityChart
        points={[
          { timestamp: "2026-01-01T00:00:00.000Z", cash: 1000, equity: 1000 },
          { timestamp: "2026-01-01T01:00:00.000Z", cash: 900, equity: 1010 },
        ]}
      />,
    );
    expect(
      screen.getByRole("heading", { name: "Equity curve" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Equity · Cash/)).toBeInTheDocument();
  });
});
