import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { PaperRuleGroup } from "@chaintelescope/shared";
import RuleGroupEditor from "./RuleGroupEditor.tsx";

const initial: PaperRuleGroup = {
  op: "and",
  conditions: [
    {
      left: { kind: "price", field: "close" },
      op: "gt",
      right: { kind: "constant", value: 15 },
    },
  ],
};

function Harness() {
  const [group, setGroup] = useState<PaperRuleGroup>(initial);
  return (
    <RuleGroupEditor
      title="Entry rules"
      group={group}
      indicators={[]}
      onChange={setGroup}
    />
  );
}

describe("RuleGroupEditor", () => {
  it("adds and removes conditions", () => {
    render(<Harness />);
    fireEvent.click(
      screen.getByRole("button", { name: "Add condition to Entry rules" }),
    );
    expect(screen.getAllByLabelText(/condition 2 operator/i)).toHaveLength(1);

    fireEvent.click(
      screen.getByRole("button", { name: "Remove Entry rules condition 2" }),
    );
    expect(
      screen.queryByLabelText(/condition 2 operator/i),
    ).not.toBeInTheDocument();
  });

  it("changes the group operator and condition operator", async () => {
    render(<Harness />);
    fireEvent.mouseDown(screen.getByLabelText("Entry rules group operator"));
    fireEvent.click(
      await screen.findByRole("option", { name: "Any may match (OR)" }),
    );
    fireEvent.mouseDown(
      screen.getByLabelText("Entry rules condition 1 operator"),
    );
    fireEvent.click(
      await screen.findByRole("option", { name: "crosses above" }),
    );
    expect(
      screen.getByRole("combobox", { name: "Entry rules group operator" }),
    ).toHaveTextContent("Any may match (OR)");
    expect(
      screen.getByRole("combobox", { name: "Entry rules condition 1 operator" }),
    ).toHaveTextContent("crosses above");
  });

  it("adds and removes a nested group, hides add-group at max depth", () => {
    render(<Harness />);
    fireEvent.click(
      screen.getByRole("button", { name: "Add group to Entry rules" }),
    );
    expect(
      screen.getByLabelText("Entry rules group 1 group operator"),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Remove Entry rules group 1" }),
    );
    expect(
      screen.queryByLabelText("Entry rules group 1 group operator"),
    ).not.toBeInTheDocument();

    render(
      <RuleGroupEditor
        title="Deep"
        group={initial}
        indicators={[]}
        onChange={() => undefined}
        depth={4}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Add group to Deep" }),
    ).not.toBeInTheDocument();
  });
});
