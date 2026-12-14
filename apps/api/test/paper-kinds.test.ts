import { describe, expect, it } from "vitest";
import type {
  PaperCandle,
  PaperStrategyDefinition,
} from "@chaintelescope/shared";
import { validatePaperStrategyDefinition } from "@chaintelescope/shared";
import {
  calcGridLines,
  quantizeDown,
  runPaperBacktest,
} from "../src/paper-trading/backtest.js";

const HOUR = 3_600_000;
const START = Date.UTC(2026, 0, 1);
const ts = (i: number): string => new Date(START + i * HOUR).toISOString();
const c = (
  i: number,
  open: number,
  high: number,
  low: number,
  close: number,
): PaperCandle => ({ timestamp: ts(i), open, high, low, close, volume: 1 });

const entryAlways = {
  op: "and",
  conditions: [
    {
      left: { kind: "price", field: "close" },
      op: "gt",
      right: { kind: "constant", value: 0 },
    },
  ],
} as const;
const exitNever = {
  op: "and",
  conditions: [
    {
      left: { kind: "price", field: "close" },
      op: "lt",
      right: { kind: "constant", value: 0 },
    },
  ],
} as const;

function run(
  definition: PaperStrategyDefinition,
  candles: readonly PaperCandle[],
) {
  return runPaperBacktest({
    definition,
    series: [{ asset: "BTC", interval: "1h", candles, gaps: [], stale: false }],
    config: { startingBalance: 1000, feeBps: 0, slippageBps: 0 },
  });
}

const signal: PaperStrategyDefinition = {
  assets: ["BTC"],
  interval: "1h",
  indicators: [],
  entry: entryAlways,
  exit: exitNever,
  kind: "signal",
  takeProfitPct: 10,
  stopLossPct: 10,
};

const signalWith100k: PaperStrategyDefinition = { ...signal };

describe("TP/SL no signal", () => {
  it("take-profit toca no candle e executa no próximo open", () => {
    const r = run(signal, [
      c(0, 100, 100, 100, 100),
      c(1, 100, 100, 100, 100),
      c(2, 100, 111, 100, 110),
      c(3, 130, 130, 130, 130),
    ]);
    const sell = r.fills.find((f) => f.side === "sell")!;
    expect(sell.price).toBe(130);
    expect(sell.quantity).toBe(10);
    expect(r.orders.find((o) => o.side === "sell")?.level).toBe("tp");
    expect(r.metrics.tradeCount).toBe(1);
    expect(r.metrics.winRate).toBe(1);
  });

  it("stop-loss vence o take-profit no mesmo candle", () => {
    const r = run(signal, [
      c(0, 100, 100, 100, 100),
      c(1, 100, 100, 100, 100),
      c(2, 100, 115, 85, 100),
      c(3, 90, 90, 90, 90),
    ]);
    expect(r.orders.find((o) => o.side === "sell")?.level).toBe("sl");
  });
});

describe("DCA", () => {
  const dca: PaperStrategyDefinition = {
    assets: ["BTC"],
    interval: "1h",
    indicators: [],
    entry: entryAlways,
    exit: exitNever,
    kind: "dca",
    baseOrderUsdt: 100,
    takeProfitPct: 10,
    stopLossPct: 20,
    safetyOrders: [{ priceDeviationPct: 10, sizeMultiplier: 2 }],
  };

  it("safety order limita, TP agregado no VWAP fecha tudo", () => {
    const r = run(dca, [
      c(0, 100, 100, 100, 100),
      c(1, 100, 100, 100, 100),
      c(2, 100, 100, 89, 89),
      c(3, 95, 103, 95, 103),
      c(4, 103, 103, 103, 103),
    ]);
    const safety = r.orders.find((o) => o.level === "so:0")!;
    expect(safety.type).toBe("limit");
    expect(safety.limitPrice).toBe(90);
    const sell = r.fills.filter((f) => f.side === "sell");
    expect(sell).toHaveLength(1);
    // VWAP = (1*100 + (200/90)*90) / (1 + 200/90) = 300/3.2222 = 93.10; TP=102.41 <= 103
    expect(sell[0]!.quantity).toBeCloseTo(1 + 200 / 90, 8);
    expect(r.orders.find((o) => o.side === "sell")?.level).toBe("tp");
    expect(r.holdings.BTC).toBeUndefined();
  });
});

describe("GRID", () => {
  it("calcGridLines aritmético e geométrico", () => {
    expect(calcGridLines(90, 110, 3)).toEqual([90, 100, 110]);
    const g = calcGridLines(100, 121, 3, "geometric");
    expect(g[0]).toBe(100);
    expect(g[1]).toBeCloseTo(110, 6);
    expect(g[2]).toBe(121);
  });

  const grid: PaperStrategyDefinition = {
    assets: ["BTC"],
    interval: "1h",
    indicators: [],
    entry: entryAlways,
    exit: exitNever,
    kind: "grid",
    lowerPrice: 90,
    upperPrice: 110,
    gridLevels: 3,
    spacingType: "arithmetic",
    orderSizeUsdt: 90,
    initialPosition: "flat",
  };

  it("compra no toque do rung, vende TP na linha seguinte e rearma", () => {
    const r = run(grid, [
      c(0, 115, 115, 115, 115),
      c(1, 99, 100, 99, 99),
      c(2, 105, 110, 105, 108),
      c(3, 95, 96, 94, 95),
    ]);
    expect(r.orders.map((o) => `${o.side}:${o.level}:${o.type}`)).toEqual([
      "buy:grid:1:limit",
      "sell:grid:1:limit",
      "buy:grid:1:limit",
    ]);
    expect(r.orders[1]?.limitPrice).toBe(110);
  });
});

describe("validação dos kinds", () => {
  it("DCA rejeita SL menor ou igual à maior safety deviation", () => {
    const errors = validatePaperStrategyDefinition({
      ...signal,
      kind: "dca",
      baseOrderUsdt: 100,
      takeProfitPct: 10,
      stopLossPct: 5,
      safetyOrders: [{ priceDeviationPct: 10, sizeMultiplier: 1 }],
    });
    expect(errors.some((e) => e.path === "stopLossPct")).toBe(true);
  });

  it("GRID rejeita upperPrice <= lowerPrice", () => {
    const errors = validatePaperStrategyDefinition({
      ...signal,
      kind: "grid",
      lowerPrice: 110,
      upperPrice: 90,
      gridLevels: 3,
      spacingType: "arithmetic",
      orderSizeUsdt: 10,
    });
    expect(errors.some((e) => e.path === "upperPrice")).toBe(true);
  });

  it("legado sem kind: TP/SL ignorados na validação", () => {
    const errors = validatePaperStrategyDefinition({
      ...signal,
      kind: undefined,
      stopLossPct: 0,
      takeProfitPct: "unused",
    });
    expect(errors).toEqual([]);
    const explicit = validatePaperStrategyDefinition({
      ...signal,
      stopLossPct: 0,
    });
    expect(explicit.some((e) => e.path === "stopLossPct")).toBe(true);
  });

  it("GRID ignora takeProfitPct na validação", () => {
    const errors = validatePaperStrategyDefinition({
      ...signal,
      kind: "grid",
      lowerPrice: 90,
      upperPrice: 110,
      gridLevels: 3,
      spacingType: "arithmetic",
      orderSizeUsdt: 10,
      takeProfitPct: "unused",
    });
    expect(errors.some((e) => e.path === "takeProfitPct")).toBe(false);
  });

  it("GRID rejeita linhas que colapsam após quantização", () => {
    for (const [lowerPrice, upperPrice] of [
      [1e-9, 2e-8],
      [1.000000001, 1.000000002],
    ]) {
      const errors = validatePaperStrategyDefinition({
        ...signal,
        kind: "grid",
        lowerPrice,
        upperPrice,
        gridLevels: 2,
        spacingType: "arithmetic",
        orderSizeUsdt: 10,
      });
      expect(errors.some((e) => e.path === "gridLevels")).toBe(true);
    }
  });

  it("DCA: entry não-grupo rejeitado; {} e exit lixo aceitos", () => {
    const base = {
      ...signal,
      kind: "dca",
      baseOrderUsdt: 100,
      takeProfitPct: 10,
      stopLossPct: 20,
      safetyOrders: [{ priceDeviationPct: 10, sizeMultiplier: 1 }],
    };
    expect(
      validatePaperStrategyDefinition({ ...base, entry: "unused" }).some(
        (e) => e.path === "entry",
      ),
    ).toBe(true);
    expect(
      validatePaperStrategyDefinition({ ...base, entry: {}, exit: "unused" }),
    ).toEqual([]);
  });
});

describe("fases por timestamp", () => {
  it("ordem de abertura de B executa antes da safety intrabar de A", () => {
    const def: PaperStrategyDefinition = {
      assets: ["BTC", "ETH"],
      interval: "1h",
      indicators: [],
      entry: entryAlways,
      exit: exitNever,
      kind: "dca",
      baseOrderUsdt: 100,
      takeProfitPct: 50,
      stopLossPct: 50,
      safetyOrders: [{ priceDeviationPct: 10, sizeMultiplier: 1 }],
    };
    const flat = (i: number) => c(i, 100, 100, 100, 100);
    const r = runPaperBacktest({
      definition: def,
      series: [
        {
          asset: "BTC",
          interval: "1h",
          candles: [...Array(4).keys()].map((i) =>
            i === 2 ? c(2, 100, 100, 89, 89) : flat(i),
          ),
          gaps: [],
          stale: false,
        },
        {
          asset: "ETH",
          interval: "1h",
          candles: [flat(1), flat(2), flat(3)],
          gaps: [],
          stale: false,
        },
      ],
      config: { startingBalance: 250, feeBps: 0, slippageBps: 0 },
    });
    const ethBase = r.fills.find((f) => f.asset === "ETH" && f.side === "buy")!;
    expect(ethBase.price).toBe(100);
    expect(ethBase.quantity).toBe(1);
    expect(r.orders.some((o) => o.level === "so:0")).toBe(true);
  });

  it("seed market_buy não é suprimido por toque de rung no 1º candle", () => {
    const def: PaperStrategyDefinition = {
      assets: ["BTC"],
      interval: "1h",
      indicators: [],
      entry: entryAlways,
      exit: exitNever,
      kind: "grid",
      lowerPrice: 90,
      upperPrice: 110,
      gridLevels: 3,
      spacingType: "arithmetic",
      orderSizeUsdt: 90,
      initialPosition: "market_buy",
    };
    const r = run(def, [c(0, 95, 95, 89, 95), c(1, 95, 95, 95, 95)]);
    const seed = r.orders.find((o) => o.level === "grid-seed")!;
    expect(seed.type).toBe("market");
    expect(r.fills.find((f) => f.orderId === seed.id)?.price).toBe(95);
  });

  it("fill limit usa exatamente o preço tocado (sem requantizar)", () => {
    const def: PaperStrategyDefinition = {
      assets: ["BTC"],
      interval: "1h",
      indicators: [],
      entry: entryAlways,
      exit: exitNever,
      kind: "grid",
      lowerPrice: 0.290000001,
      upperPrice: 0.31,
      gridLevels: 2,
      spacingType: "arithmetic",
      orderSizeUsdt: 29,
      initialPosition: "flat",
    };
    const r = run(def, [c(0, 0.3, 0.3, 0.29, 0.3)]);
    const buy = r.orders.find((o) => o.level === "grid:0")!;
    expect(buy.limitPrice).toBe(0.29);
    expect(r.fills.find((f) => f.orderId === buy.id)?.price).toBe(0.29);
  });
});

describe("quantização decimal", () => {
  it("preserva 8 casas e endpoints configurados", () => {
    expect(quantizeDown(0.29)).toBe(0.29);
    expect(quantizeDown(0.290000001)).toBe(0.29);
    expect(quantizeDown(1e-9)).toBe(0);
    const lines = calcGridLines(10, 30, 78);
    expect(lines[0]).toBe(10);
    expect(lines.at(-1)).toBe(30);
  });

  it("GRID com lowerPrice 0.29 toca candle com low 0.29", () => {
    const def: PaperStrategyDefinition = {
      assets: ["BTC"],
      interval: "1h",
      indicators: [],
      entry: entryAlways,
      exit: exitNever,
      kind: "grid",
      lowerPrice: 0.29,
      upperPrice: 0.31,
      gridLevels: 2,
      spacingType: "arithmetic",
      orderSizeUsdt: 29,
      initialPosition: "flat",
    };
    const r = run(def, [c(0, 0.3, 0.3, 0.29, 0.3)]);
    expect(r.orders.map((o) => o.level)).toContain("grid:0");
  });

  it("seed e rung do mesmo índice vendem com rótulos distintos", () => {
    const def: PaperStrategyDefinition = {
      assets: ["BTC"],
      interval: "1h",
      indicators: [],
      entry: entryAlways,
      exit: exitNever,
      kind: "grid",
      lowerPrice: 90,
      upperPrice: 100,
      gridLevels: 2,
      spacingType: "arithmetic",
      orderSizeUsdt: 90,
      initialPosition: "market_buy",
    };
    const r = run(def, [c(0, 95, 95, 89, 90), c(1, 100, 100, 100, 100)]);
    const sellLevels = r.orders
      .filter((o) => o.side === "sell")
      .map((o) => o.level)
      .sort();
    expect(sellLevels).toEqual(["grid-seed:0", "grid:0"]);
  });
});

describe("fronteiras exatas (float)", () => {
  it("TP exato tocado dispara; um tick abaixo não", () => {
    const exact = run(signal, [
      c(0, 100, 100, 100, 100),
      c(1, 100, 100, 100, 100),
      c(2, 100, 110, 100, 110),
      c(3, 110, 110, 110, 110),
    ]);
    expect(exact.orders.some((o) => o.level === "tp")).toBe(true);
    const short = run(signal, [
      c(0, 100, 100, 100, 100),
      c(1, 100, 100, 100, 100),
      c(2, 100, 109.99, 100, 109.99),
      c(3, 110, 110, 110, 110),
    ]);
    expect(short.orders.some((o) => o.level === "tp")).toBe(false);
    const oneTickShort = run(signal, [
      c(0, 100, 100, 100, 100),
      c(1, 100, 100, 100, 100),
      c(2, 100, 109.99999999, 100, 109.99999999),
      c(3, 110, 110, 110, 110),
    ]);
    expect(oneTickShort.orders.some((o) => o.level === "tp")).toBe(false);
    expect(quantizeDown(0.2899999999999)).toBe(0.28999999);
  });

  it("safety DCA em tick exato (VWAP 100, -34% = 66) toca com low 66", () => {
    const def: PaperStrategyDefinition = {
      assets: ["BTC"],
      interval: "1h",
      indicators: [],
      entry: entryAlways,
      exit: exitNever,
      kind: "dca",
      baseOrderUsdt: 100,
      takeProfitPct: 50,
      safetyOrders: [{ priceDeviationPct: 34, sizeMultiplier: 1 }],
    };
    const r = run(def, [
      c(0, 100, 100, 100, 100),
      c(1, 100, 100, 100, 100),
      c(2, 100, 100, 66, 66),
    ]);
    expect(r.orders.some((o) => o.level === "so:0")).toBe(true);
    expect(quantizeDown(100 * (1 - 34 / 100) * (1 + 1e-12))).toBe(66);
    expect(quantizeDown(100 * (1 - 34 / 100))).toBe(65.99999999);
  });

  it("TP/SL em escala 100000: toque exato dispara, um tick curto não", () => {
    const big = (high: number, low: number) =>
      run(signalWith100k, [
        c(0, 100000, 100000, 100000, 100000),
        c(1, 100000, 100000, 100000, 100000),
        c(2, 100000, high, low, 100000),
        c(3, 100000, 100000, 100000, 100000),
      ]);
    expect(big(110000, 100000).orders.some((o) => o.level === "tp")).toBe(true);
    expect(
      big(109999.99999999, 100000).orders.some((o) => o.level === "tp"),
    ).toBe(false);
    expect(big(100000, 90000).orders.some((o) => o.level === "sl")).toBe(true);
    expect(
      big(100000, 90000.00000001).orders.some((o) => o.level === "sl"),
    ).toBe(false);
    expect(quantizeDown(912363636.3636364)).toBe(912363636.36363636);
  });

  it("GRID com SL não avalia takeProfitPct lixo", () => {
    const def = {
      assets: ["BTC"],
      interval: "1h",
      indicators: [],
      entry: entryAlways,
      exit: exitNever,
      kind: "grid",
      lowerPrice: 90,
      upperPrice: 100,
      gridLevels: 2,
      spacingType: "arithmetic",
      orderSizeUsdt: 90,
      initialPosition: "flat",
      stopLossPct: 10,
      takeProfitPct: { toString: null },
    } as unknown as PaperStrategyDefinition;
    const r = run(def, [c(0, 90, 90, 90, 90), c(1, 90, 90, 95, 95)]);
    expect(r.fills.some((f) => f.side === "buy")).toBe(true);
  });

  it("saída limit do seed vende quantidade quantizada em 8 casas", () => {
    const def: PaperStrategyDefinition = {
      assets: ["BTC"],
      interval: "1h",
      indicators: [],
      entry: entryAlways,
      exit: exitNever,
      kind: "grid",
      lowerPrice: 3,
      upperPrice: 4,
      gridLevels: 2,
      spacingType: "arithmetic",
      orderSizeUsdt: 100,
      initialPosition: "market_buy",
    };
    // 1º candle acima da linha 3: nenhum rung compra; o seedexecuta no
    // open 3 do 2º candle e vende na linha 4 tocada no mesmo candle.
    const r = run(def, [c(0, 3.5, 3.5, 3.5, 3.5), c(1, 3, 4, 3, 4)]);
    const seedSell = r.orders.find((o) => o.level === "grid-seed:0")!;
    const sell = r.fills.find((f) => f.orderId === seedSell.id)!;
    expect(sell.quantity).toBe(33.33333333);
  });
});

describe("rungs GRID em bordas", () => {
  it("seed poeira invendável não bloqueia o rung no candle seguinte", () => {
    const def: PaperStrategyDefinition = {
      assets: ["BTC"],
      interval: "1h",
      indicators: [],
      entry: entryAlways,
      exit: exitNever,
      kind: "grid",
      lowerPrice: 90,
      upperPrice: 110,
      gridLevels: 2,
      spacingType: "arithmetic",
      orderSizeUsdt: 0.000001,
      initialPosition: "market_buy",
    };
    const r = run(def, [
      c(0, 95, 95, 95, 95),
      c(1, 200, 200, 200, 110),
      c(2, 89, 89, 89, 89),
    ]);
    expect(r.orders.some((o) => o.level === "grid:0")).toBe(true);
  });

  it("rung vendido por SL no open não recompra no mesmo candle", () => {
    const def: PaperStrategyDefinition = {
      assets: ["BTC"],
      interval: "1h",
      indicators: [],
      entry: entryAlways,
      exit: exitNever,
      kind: "grid",
      lowerPrice: 90,
      upperPrice: 100,
      gridLevels: 2,
      spacingType: "arithmetic",
      orderSizeUsdt: 90,
      initialPosition: "flat",
      stopLossPct: 10,
    };
    const r = run(def, [
      c(0, 90, 90, 90, 90),
      c(1, 90, 90, 80, 80),
      c(2, 80, 80, 80, 80),
      c(3, 80, 80, 80, 80),
    ]);
    const buysAt2 = r.fills.filter(
      (f) => f.side === "buy" && f.candleTs === ts(2),
    );
    expect(buysAt2).toHaveLength(0);
    // O teste só vale se o SL vendeu de fato no open do candle 2...
    const slSell = r.orders.find((o) => o.level === "sl")!;
    expect(r.fills.find((f) => f.orderId === slSell.id)?.candleTs).toBe(ts(2));
    // ...e o rung reabre no candle seguinte (não fica fechado para sempre).
    expect(r.fills.some((f) => f.side === "buy" && f.candleTs === ts(3))).toBe(
      true,
    );
  });
});

describe("compatibilidade de replay", () => {
  it("signal legado sem kind não aplica TP mesmo com campo presente", () => {
    const { kind: _k, stopLossPct: _s, ...legacyRest } = signal;
    const legacy: PaperStrategyDefinition = legacyRest;
    const r = run(legacy, [
      c(0, 100, 100, 100, 100),
      c(1, 100, 100, 100, 100),
      c(2, 100, 111, 100, 110),
      c(3, 130, 130, 130, 130),
    ]);
    expect(r.fills.filter((f) => f.side === "sell")).toHaveLength(0);
    expect(r.holdings.BTC).toBe(10);
  });

  it("GRID com grupos lixo e TP lixo roda sem lançar", () => {
    const junk = {
      ...signal,
      kind: "grid",
      lowerPrice: 90,
      upperPrice: 110,
      gridLevels: 3,
      spacingType: "arithmetic",
      orderSizeUsdt: 90,
      initialPosition: "flat",
      entry: "unused",
      exit: "unused",
      takeProfitPct: "unused",
    } as unknown as PaperStrategyDefinition;
    const r = run(junk, [c(0, 115, 115, 115, 115), c(1, 99, 100, 99, 99)]);
    expect(r.fills).toHaveLength(1);
  });
});
