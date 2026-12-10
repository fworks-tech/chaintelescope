import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PaperIndicatorRef } from "@chaintelescope/shared";
import OperandEditor from "./OperandEditor.tsx";

async function pick(label: string, option: string) {
  fireEvent.mouseDown(screen.getByLabelText(label));
  fireEvent.click(await screen.findByRole("option", { name: option }));
}

const indicators: PaperIndicatorRef[] = [
  { id: "macd", type: "MACD", params: { fast: 12, slow: 26, signal: 9 } },
  { id: "sma", type: "SMA", params: { period: 20 } },
];

describe("OperandEditor", () => {
  it("switches kind to constant with a numeric value", async () => {
    const onChange = vi.fn();
    render(
      <OperandEditor
        label="Left operand"
        operand={{ kind: "price", field: "close" }}
        indicators={indicators}
        onChange={onChange}
      />,
    );
    await pick("Left operand kind", "Constant");
    expect(onChange).toHaveBeenCalledWith({ kind: "constant", value: 0 });
  });

  it("edits the constant value as a number", () => {
    const onChange = vi.fn();
    render(
      <OperandEditor
        label="Right operand"
        operand={{ kind: "constant", value: 15 }}
        indicators={indicators}
        onChange={onChange}
      />,
    );
    fireEvent.change(screen.getByLabelText("Right operand value"), {
      target: { value: "42.5" },
    });
    expect(onChange).toHaveBeenCalledWith({ kind: "constant", value: 42.5 });
  });

  it("offers indicator outputs from the chosen indicator type", async () => {
    render(
      <OperandEditor
        label="Left operand"
        operand={{ kind: "indicator", id: "macd", output: "macd" }}
        indicators={indicators}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Left operand indicator")).toBeInTheDocument();
    expect(screen.getByLabelText("Left operand output")).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByLabelText("Left operand output"));
    expect(
      await screen.findByRole("option", { name: "histogram" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "value" }),
    ).not.toBeInTheDocument();
  });

  it("changes price field", async () => {
    const onChange = vi.fn();
    render(
      <OperandEditor
        label="Left operand"
        operand={{ kind: "price", field: "close" }}
        indicators={indicators}
        onChange={onChange}
      />,
    );
    await pick("Left operand field", "high");
    expect(onChange).toHaveBeenCalledWith({ kind: "price", field: "high" });
  });
});
