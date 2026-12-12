/**
 * @fileoverview Avaliação das regras AND/OR sobre séries de indicadores:
 * comparações e crosses no índice do candle, sem ler candle futuro. A
 * definição chega já validada (`validatePaperStrategyDefinition`).
 * @module api/paper-trading/rules
 */

import type {
  PaperCandle,
  PaperOperand,
  PaperRuleCondition,
  PaperRuleGroup,
  PaperRuleOperator,
  PaperStrategyDefinition,
} from "@chaintelescope/shared";
import {
  computeIndicators,
  type IndicatorOutputs,
  type IndicatorValue,
} from "./indicators.js";

export interface PaperEvaluationContext {
  readonly candles: readonly PaperCandle[];
  readonly indicators: IndicatorOutputs;
}

/** Sinais por candle, alinhados ao índice da série. */
export interface PaperSignals {
  readonly entry: readonly boolean[];
  readonly exit: readonly boolean[];
}

/**
 * @param {PaperOperand} operand - Referência da condição.
 * @param {PaperEvaluationContext} context - Candles e séries.
 * @param {number} index - Candle avaliado.
 * @returns {IndicatorValue} Valor no candle, ou `null` no warm-up.
 */
export function resolveOperand(
  operand: PaperOperand,
  context: PaperEvaluationContext,
  index: number,
): IndicatorValue {
  switch (operand.kind) {
    case "constant":
      return operand.value;
    case "price":
      return context.candles[index]?.[operand.field] ?? null;
    case "indicator":
      return (
        context.indicators.get(operand.id)?.[operand.output]?.[index] ?? null
      );
  }
}

function compare(
  left: IndicatorValue,
  op: PaperRuleOperator,
  right: IndicatorValue,
  previousLeft: IndicatorValue,
  previousRight: IndicatorValue,
): boolean {
  if (left === null || right === null) return false;
  switch (op) {
    case "gt":
      return left > right;
    case "lt":
      return left < right;
    case "crossAbove":
      return (
        previousLeft !== null &&
        previousRight !== null &&
        left > right &&
        previousLeft <= previousRight
      );
    case "crossBelow":
      return (
        previousLeft !== null &&
        previousRight !== null &&
        left < right &&
        previousLeft >= previousRight
      );
  }
}

function evaluateCondition(
  condition: PaperRuleCondition,
  context: PaperEvaluationContext,
  index: number,
): boolean {
  return compare(
    resolveOperand(condition.left, context, index),
    condition.op,
    resolveOperand(condition.right, context, index),
    resolveOperand(condition.left, context, index - 1),
    resolveOperand(condition.right, context, index - 1),
  );
}

/**
 * @param {PaperRuleGroup} group - Grupo validado.
 * @param {PaperEvaluationContext} context - Candles e séries.
 * @param {number} index - Candle avaliado.
 * @returns {boolean} Resultado; grupo vazio é `false` (o validador rejeita).
 */
export function evaluateRuleGroup(
  group: PaperRuleGroup,
  context: PaperEvaluationContext,
  index: number,
): boolean {
  if (group.conditions.length === 0) return false;
  const results = group.conditions.map((node) =>
    "op" in node && (node.op === "and" || node.op === "or")
      ? evaluateRuleGroup(node, context, index)
      : evaluateCondition(node as PaperRuleCondition, context, index),
  );
  return group.op === "and" ? results.every(Boolean) : results.some(Boolean);
}

/**
 * @param {PaperStrategyDefinition} definition - Estratégia validada.
 * @param {readonly PaperCandle[]} candles - Candles fechados em ordem.
 * @returns {PaperSignals} Entrada e saída por candle.
 */
function isRuleGroup(value: unknown): value is PaperRuleGroup {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as PaperRuleGroup).conditions)
  );
}

export function evaluateSignals(
  definition: PaperStrategyDefinition,
  candles: readonly PaperCandle[],
): PaperSignals {
  const kind = definition.kind ?? "signal";
  // GRID não usa grupos; DCA só usa entry (e só se for um grupo válido).
  // Grupos ignorados ou malformados nunca são avaliados: replay não quebra
  // por campo que o planner do kind não lê.
  const entryGroup =
    kind !== "grid" && isRuleGroup(definition.entry)
      ? definition.entry
      : undefined;
  const exitGroup =
    kind === "signal" && isRuleGroup(definition.exit)
      ? definition.exit
      : undefined;
  if (entryGroup === undefined && exitGroup === undefined) {
    return {
      entry: candles.map(() => false),
      exit: candles.map(() => false),
    };
  }
  const context: PaperEvaluationContext = {
    candles,
    indicators: computeIndicators(definition, candles),
  };
  const entry: boolean[] = [];
  const exit: boolean[] = [];
  candles.forEach((_, index) => {
    entry.push(
      entryGroup !== undefined
        ? evaluateRuleGroup(entryGroup, context, index)
        : false,
    );
    exit.push(
      exitGroup !== undefined
        ? evaluateRuleGroup(exitGroup, context, index)
        : false,
    );
  });
  return { entry, exit };
}
