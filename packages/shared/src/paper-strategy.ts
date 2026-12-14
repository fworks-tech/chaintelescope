/**
 * @fileoverview Contratos da estratégia de paper-trading: indicadores
 * suportados, operandos das regras, limites e versão do conjunto. Fórmulas e
 * warm-up vivem em `apps/api/src/paper-trading/indicators.ts` (ADR-0012).
 * @module shared/paper-strategy
 */

import type { PaperCandleInterval } from "./market.js";

/** Bump quando qualquer fórmula ou warm-up mudar; vai para a versão salva. */
export const INDICATOR_SET_VERSION = "indicators-v1";

export const PAPER_INDICATOR_TYPES = [
  "SMA",
  "EMA",
  "RSI",
  "MACD",
  "BB",
  "VOLUME",
] as const;
export type PaperIndicatorType = (typeof PAPER_INDICATOR_TYPES)[number];

export interface PaperIndicatorParamSpec {
  readonly name: string;
  readonly min: number;
  readonly max: number;
  readonly integer: boolean;
}

export interface PaperIndicatorSpec {
  readonly params: readonly PaperIndicatorParamSpec[];
  readonly outputs: readonly string[];
}

/**
 * Parâmetros e saídas por indicador. `MACD` expõe linha, sinal e histograma;
 * `BB` expõe as três bandas; os demais têm uma saída `value`.
 */
export const PAPER_INDICATOR_SPECS = {
  SMA: {
    params: [{ name: "period", min: 1, max: 500, integer: true }],
    outputs: ["value"],
  },
  EMA: {
    params: [{ name: "period", min: 1, max: 500, integer: true }],
    outputs: ["value"],
  },
  RSI: {
    params: [{ name: "period", min: 2, max: 500, integer: true }],
    outputs: ["value"],
  },
  MACD: {
    params: [
      { name: "fast", min: 1, max: 500, integer: true },
      { name: "slow", min: 1, max: 500, integer: true },
      { name: "signal", min: 1, max: 500, integer: true },
    ],
    outputs: ["macd", "signal", "histogram"],
  },
  BB: {
    params: [
      { name: "period", min: 2, max: 500, integer: true },
      { name: "stdDev", min: 0.1, max: 10, integer: false },
    ],
    outputs: ["upper", "middle", "lower"],
  },
  VOLUME: { params: [], outputs: ["value"] },
} as const satisfies Record<PaperIndicatorType, PaperIndicatorSpec>;

export const PAPER_PRICE_FIELDS = ["open", "high", "low", "close"] as const;
export type PaperPriceField = (typeof PAPER_PRICE_FIELDS)[number];

/** Referência dentro de uma condição: indicador, preço do candle ou constante. */
export type PaperOperand =
  | { readonly kind: "indicator"; readonly id: string; readonly output: string }
  | { readonly kind: "price"; readonly field: PaperPriceField }
  | { readonly kind: "constant"; readonly value: number };

export const PAPER_RULE_OPERATORS = [
  "gt",
  "lt",
  "crossAbove",
  "crossBelow",
] as const;
export type PaperRuleOperator = (typeof PAPER_RULE_OPERATORS)[number];

/** Comparação única; grupos AND/OR aninham condições e outros grupos. */
export interface PaperRuleCondition {
  readonly left: PaperOperand;
  readonly op: PaperRuleOperator;
  readonly right: PaperOperand;
}

export const PAPER_GROUP_OPERATORS = ["and", "or"] as const;
export type PaperGroupOperator = (typeof PAPER_GROUP_OPERATORS)[number];

export interface PaperRuleGroup {
  readonly op: PaperGroupOperator;
  readonly conditions: readonly (PaperRuleCondition | PaperRuleGroup)[];
}

/** Teto de tamanho/profundidade: entrada hostil não pode virar custo ilimitado. */
export const PAPER_STRATEGY_LIMITS = {
  maxAssets: 10,
  maxIndicators: 16,
  maxConditions: 32,
  maxDepth: 4,
  maxGridLevels: 100,
  maxSafetyOrders: 10,
} as const;

/**
 * Forma da estratégia. Ausente = "signal" (definições salvas antes desta
 * versão não têm `kind` e continuam válidas — o live revalida a cada tick).
 */
export const PAPER_STRATEGY_KINDS = ["signal", "dca", "grid"] as const;
export type PaperStrategyKind = (typeof PAPER_STRATEGY_KINDS)[number];

/** Ordem de segurança do DCA: compra limitada a `-priceDeviationPct` do VWAP. */
export interface PaperDcaSafetyOrder {
  readonly priceDeviationPct: number;
  readonly sizeMultiplier: number;
}

/** Definição validada, serializada em `paper_strategy_versions.definition`. */
export interface PaperStrategyDefinition {
  readonly assets: readonly string[];
  readonly interval: PaperCandleInterval;
  readonly indicators: readonly PaperIndicatorRef[];
  readonly entry: PaperRuleGroup;
  readonly exit: PaperRuleGroup;
  readonly kind?: PaperStrategyKind;
  /** TP/SL em % sobre o custo/VWAP; decisão no close, execução no próximo open. */
  readonly takeProfitPct?: number;
  readonly stopLossPct?: number;
  /** DCA: ordem base em USDT e escada de safety orders. */
  readonly baseOrderUsdt?: number;
  readonly safetyOrders?: readonly PaperDcaSafetyOrder[];
  /** GRID: faixa, nº de linhas (rungs = linhas - 1) e tamanho por nível. */
  readonly lowerPrice?: number;
  readonly upperPrice?: number;
  readonly gridLevels?: number;
  readonly spacingType?: "arithmetic" | "geometric";
  readonly orderSizeUsdt?: number;
  /** GRID: "flat" começa sem posição; "market_buy" compra no 1º close avaliado. */
  readonly initialPosition?: "flat" | "market_buy";
}

export interface PaperIndicatorRef {
  readonly id: string;
  readonly type: PaperIndicatorType;
  readonly params: Readonly<Record<string, number>>;
}
