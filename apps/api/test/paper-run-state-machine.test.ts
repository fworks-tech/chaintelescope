import { describe, expect, it } from "vitest";
import {
  assertPaperRunTransition,
  InvalidPaperRunTransitionError,
  PAPER_RUN_TRANSITIONS,
} from "../src/paper-trading/state-machine.js";

describe("paper run state machine", () => {
  it("allows the live pause/resume/stop loop", () => {
    expect(() => assertPaperRunTransition("pending", "running")).not.toThrow();
    expect(() => assertPaperRunTransition("running", "paused")).not.toThrow();
    expect(() => assertPaperRunTransition("paused", "running")).not.toThrow();
    expect(() => assertPaperRunTransition("paused", "stopped")).not.toThrow();
    expect(() =>
      assertPaperRunTransition("running", "completed"),
    ).not.toThrow();
  });

  it("rejects leaving terminal states", () => {
    for (const from of ["completed", "stopped", "cancelled"] as const) {
      expect(PAPER_RUN_TRANSITIONS[from]).toEqual([]);
      expect(() => assertPaperRunTransition(from, "pending")).toThrow(
        InvalidPaperRunTransitionError,
      );
    }
  });

  it("rejects skipping pending", () => {
    expect(() => assertPaperRunTransition("pending", "completed")).toThrow(
      InvalidPaperRunTransitionError,
    );
  });
});
