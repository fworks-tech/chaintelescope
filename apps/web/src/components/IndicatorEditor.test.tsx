import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { PaperIndicatorRef } from "@chaintelescope/shared";
import IndicatorEditor from "./IndicatorEditor.tsx";

function Harness() {
  const [indicators, setIndicators] = useState<PaperIndicatorRef[]>([
    { id: "sma", type: "SMA", params: { period: 20 } },
  ]);
  return <IndicatorEditor indicators={indicators} onChange={setIndicators} />;
}

describe("IndicatorEditor", () => {
  it("edits id and params", () => {
    render(<Harness />);
    fireEvent.change(screen.getByLabelText("Indicator 1 id"), {
      target: { value: "trend" },
    });
    fireEvent.change(screen.getByLabelText("Indicator 1 period"), {
      target: { value: "50" },
    });
    expect(screen.getByLabelText("Indicator 1 id")).toHaveValue("trend");
    expect(screen.getByLabelText("Indicator 1 period")).toHaveValue(50);
  });

  it("resets params to type defaults when the type changes", async () => {
    render(<Harness />);
    fireEvent.mouseDown(screen.getByLabelText("Indicator 1 type"));
    fireEvent.click(await screen.findByRole("option", { name: "MACD" }));
    expect(screen.getByLabelText("Indicator 1 fast")).toHaveValue(12);
    expect(screen.getByLabelText("Indicator 1 slow")).toHaveValue(26);
    expect(
      screen.queryByLabelText("Indicator 1 period"),
    ).not.toBeInTheDocument();
  });

  it("adds with a unique default id and removes indicators", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Add indicator" }));
    expect(screen.getByLabelText("Indicator 2 id")).toHaveValue("sma2");

    fireEvent.click(screen.getByRole("button", { name: "Remove indicator 2" }));
    expect(screen.queryByLabelText("Indicator 2 id")).not.toBeInTheDocument();
  });
});
