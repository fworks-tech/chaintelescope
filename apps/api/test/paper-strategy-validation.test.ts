import { describe, expect, it } from "vitest";
import {
  validatePaperStrategyDefinition,
  type PaperStrategyErrorCode,
} from "@chaintelescope/shared";

const VALID = {
  assets: ["BTC", "ETH"],
  interval: "1h",
  indicators: [
    { id: "sma20", type: "SMA", params: { period: 20 } },
    { id: "macd", type: "MACD", params: { fast: 12, slow: 26, signal: 9 } },
    { id: "bb", type: "BB", params: { period: 20, stdDev: 2 } },
  ],
  entry: {
    op: "and",
    conditions: [
      {
        left: { kind: "price", field: "close" },
        op: "crossAbove",
        right: { kind: "indicator", id: "sma20", output: "value" },
      },
      {
        op: "or",
        conditions: [
          {
            left: { kind: "indicator", id: "macd", output: "histogram" },
            op: "gt",
            right: { kind: "constant", value: 0 },
          },
        ],
      },
    ],
  },
  exit: {
    op: "or",
    conditions: [
      {
        left: { kind: "price", field: "close" },
        op: "lt",
        right: { kind: "indicator", id: "bb", output: "lower" },
      },
    ],
  },
} as const;

function broken(mutate: (draft: any) => void): unknown {
  const draft = structuredClone(VALID) as any;
  mutate(draft);
  return draft;
}

function codes(input: unknown): PaperStrategyErrorCode[] {
  return validatePaperStrategyDefinition(input).map((e) => e.code);
}

describe("validatePaperStrategyDefinition", () => {
  it("accepts a fully referenced definition", () => {
    expect(validatePaperStrategyDefinition(VALID)).toEqual([]);
  });

  it("rejects non-objects", () => {
    expect(codes(null)).toEqual(["invalid_definition"]);
    expect(codes([])).toEqual(["invalid_definition"]);
  });

  it("validates assets", () => {
    expect(
      codes(
        broken((d) => {
          d.assets = [];
        }),
      ),
    ).toContain("invalid_assets");
    expect(
      codes(
        broken((d) => {
          d.assets = ["BTC", "BTC"];
        }),
      ),
    ).toContain("duplicate_asset");
    // Mesma forma canônica do produtor: caixa/espaços não distinguem ativo.
    expect(
      codes(
        broken((d) => {
          d.assets = ["BTC", " btc "];
        }),
      ),
    ).toContain("duplicate_asset");
    expect(
      codes(
        broken((d) => {
          d.assets = Array.from({ length: 11 }, (_, i) => `A${i}`);
        }),
      ),
    ).toContain("too_many_assets");
  });

  it("bounds validation work for hostile rule groups", () => {
    const errors = validatePaperStrategyDefinition(
      broken((d) => {
        d.entry = {
          op: "and",
          conditions: Array.from({ length: 100_000 }, () => "junk"),
        };
      }),
    );
    expect(errors.length).toBeLessThan(256);
    expect(errors.map((e) => e.code)).toContain("too_many_conditions");
  });

  it("rejects an unsupported interval", () => {
    expect(
      codes(
        broken((d) => {
          d.interval = "5m";
        }),
      ),
    ).toContain("invalid_interval");
  });

  it("validates indicator ids and types", () => {
    expect(
      codes(
        broken((d) => {
          d.indicators[1].id = "sma20";
        }),
      ),
    ).toContain("duplicate_indicator_id");
    expect(
      codes(
        broken((d) => {
          d.indicators[0].type = "ICHIMOKU";
        }),
      ),
    ).toContain("unsupported_indicator");
  });

  it("resolves references against the first indicator of a duplicated id", () => {
    const found = codes(
      broken((d) => {
        d.indicators = [
          { id: "x", type: "SMA", params: { period: 5 } },
          { id: "x", type: "MACD", params: { fast: 2, slow: 3, signal: 2 } },
        ];
        d.entry.conditions = [
          {
            left: { kind: "indicator", id: "x", output: "macd" },
            op: "gt",
            right: { kind: "constant", value: 0 },
          },
        ];
      }),
    );
    expect(found).toContain("duplicate_indicator_id");
    expect(found).toContain("unknown_indicator_output");
  });

  it("validates indicator params", () => {
    expect(
      codes(
        broken((d) => {
          d.indicators[0].params.period = 0;
        }),
      ),
    ).toContain("invalid_param");
    expect(
      codes(
        broken((d) => {
          d.indicators[0].params.period = 2.5;
        }),
      ),
    ).toContain("invalid_param");
    expect(
      codes(
        broken((d) => {
          delete d.indicators[0].params.period;
        }),
      ),
    ).toContain("invalid_param");
    expect(
      codes(
        broken((d) => {
          d.indicators[0].params.window = 5;
        }),
      ),
    ).toContain("unknown_param");
    expect(
      codes(
        broken((d) => {
          d.indicators[1].params.fast = 26;
          d.indicators[1].params.slow = 12;
        }),
      ),
    ).toContain("invalid_param");
  });

  it("rejects dangling indicator references and outputs", () => {
    expect(
      codes(
        broken((d) => {
          d.entry.conditions[0].right.id = "ghost";
        }),
      ),
    ).toContain("unknown_indicator_ref");
    expect(
      codes(
        broken((d) => {
          d.entry.conditions[0].right.output = "signal";
        }),
      ),
    ).toContain("unknown_indicator_output");
  });

  it("validates price fields, constants and operators", () => {
    expect(
      codes(
        broken((d) => {
          d.entry.conditions[0].left.field = "vwap";
        }),
      ),
    ).toContain("invalid_operand");
    expect(
      codes(
        broken((d) => {
          d.entry.conditions[0].left = { kind: "constant", value: Infinity };
        }),
      ),
    ).toContain("invalid_constant");
    expect(
      codes(
        broken((d) => {
          d.entry.conditions[0].op = "eq";
        }),
      ),
    ).toContain("invalid_operator");
  });

  it("rejects empty groups", () => {
    expect(
      codes(
        broken((d) => {
          d.exit.conditions = [];
        }),
      ),
    ).toContain("empty_group");
  });

  it("rejects groups deeper than the limit", () => {
    const nested = { op: "and", conditions: [structuredClone(VALID.exit)] };
    let group: any = nested;
    for (let i = 0; i < 4; i += 1) {
      group = { op: "and", conditions: [group] };
    }
    expect(
      codes(
        broken((d) => {
          d.entry = group;
        }),
      ),
    ).toContain("group_too_deep");
  });

  it("caps the total number of conditions across entry and exit", () => {
    const input = broken((d) => {
      d.entry = {
        op: "and",
        conditions: Array.from({ length: 33 }, () => ({
          left: { kind: "constant", value: 1 },
          op: "gt",
          right: { kind: "constant", value: 0 },
        })),
      };
    });
    expect(codes(input)).toContain("too_many_conditions");
  });

  it("reports the field path of the error", () => {
    const [first] = validatePaperStrategyDefinition(
      broken((d) => {
        d.entry.conditions[0].right.output = "nope";
      }),
    );
    expect(first?.path).toBe("entry.conditions[0].right.output");
  });
});
