/**
 * @fileoverview Validação semântica de `PaperStrategyDefinition` vinda de
 * JSON (HTTP ou banco): forma, parâmetros dos indicadores, referências das
 * regras e limites de tamanho/profundidade. Erros por campo, sem lançar.
 * @module shared/paper-strategy-validation
 */

import { PAPER_CANDLE_INTERVALS } from "./market.js";
import {
  PAPER_GROUP_OPERATORS,
  PAPER_INDICATOR_SPECS,
  PAPER_INDICATOR_TYPES,
  PAPER_PRICE_FIELDS,
  PAPER_RULE_OPERATORS,
  PAPER_STRATEGY_LIMITS,
  type PaperIndicatorType,
} from "./paper-strategy.js";

export type PaperStrategyErrorCode =
  | "invalid_definition"
  | "invalid_assets"
  | "too_many_assets"
  | "duplicate_asset"
  | "invalid_interval"
  | "invalid_indicators"
  | "too_many_indicators"
  | "duplicate_indicator_id"
  | "unsupported_indicator"
  | "invalid_params"
  | "unknown_param"
  | "invalid_param"
  | "invalid_rule_group"
  | "group_too_deep"
  | "empty_group"
  | "too_many_conditions"
  | "invalid_operator"
  | "invalid_operand"
  | "unknown_indicator_ref"
  | "unknown_indicator_output"
  | "invalid_constant";

export interface PaperStrategyError {
  readonly path: string;
  readonly code: PaperStrategyErrorCode;
  readonly message: string;
}

type Errors = PaperStrategyError[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function error(
  errors: Errors,
  path: string,
  code: PaperStrategyErrorCode,
  message: string,
): void {
  errors.push({ path, code, message });
}

function validateAssets(value: unknown, errors: Errors): void {
  if (!Array.isArray(value) || value.length === 0) {
    error(
      errors,
      "assets",
      "invalid_assets",
      "assets must be a non-empty array",
    );
    return;
  }
  if (value.length > PAPER_STRATEGY_LIMITS.maxAssets) {
    error(
      errors,
      "assets",
      "too_many_assets",
      `at most ${PAPER_STRATEGY_LIMITS.maxAssets} assets`,
    );
  }
  const seen = new Set<string>();
  // Só os primeiros `maxAssets + 1` entram: além do teto a definição já é
  // inválida, e iterar um array gigante só multiplicaria erros (DoS).
  value.slice(0, PAPER_STRATEGY_LIMITS.maxAssets + 1).forEach((asset, i) => {
    if (typeof asset !== "string" || asset.trim() === "") {
      error(errors, `assets[${i}]`, "invalid_assets", "asset must be a string");
    } else {
      // Forma canônica do produtor: "btc", " BTC " e "BTC" são o mesmo ativo.
      const canonical = asset.trim().toUpperCase();
      if (seen.has(canonical)) {
        error(errors, `assets[${i}]`, "duplicate_asset", "duplicate asset");
      } else {
        seen.add(canonical);
      }
    }
  });
}

function validateInterval(value: unknown, errors: Errors): void {
  if (
    typeof value !== "string" ||
    !(PAPER_CANDLE_INTERVALS as readonly string[]).includes(value)
  ) {
    error(
      errors,
      "interval",
      "invalid_interval",
      `interval must be one of ${PAPER_CANDLE_INTERVALS.join(", ")}`,
    );
  }
}

/** Id -> tipo, das referências válidas das regras. */
type IndicatorTypes = ReadonlyMap<string, PaperIndicatorType>;

function validateIndicators(value: unknown, errors: Errors): IndicatorTypes {
  const types = new Map<string, PaperIndicatorType>();
  if (!Array.isArray(value)) {
    error(
      errors,
      "indicators",
      "invalid_indicators",
      "indicators must be an array",
    );
    return types;
  }
  if (value.length > PAPER_STRATEGY_LIMITS.maxIndicators) {
    error(
      errors,
      "indicators",
      "too_many_indicators",
      `at most ${PAPER_STRATEGY_LIMITS.maxIndicators} indicators`,
    );
  }
  // Mesmo teto de iteração dos ativos: acima do limite, inválido e pronto.
  value.slice(0, PAPER_STRATEGY_LIMITS.maxIndicators + 1).forEach((item, i) => {
    const path = `indicators[${i}]`;
    if (!isRecord(item)) {
      error(errors, path, "invalid_indicators", "indicator must be an object");
      return;
    }
    const id = item.id;
    if (typeof id !== "string" || id === "") {
      error(errors, `${path}.id`, "invalid_indicators", "id must be a string");
    } else if (types.has(id)) {
      error(errors, `${path}.id`, "duplicate_indicator_id", "duplicate id");
    }
    const type = item.type;
    if (
      typeof type !== "string" ||
      !(PAPER_INDICATOR_TYPES as readonly string[]).includes(type)
    ) {
      error(
        errors,
        `${path}.type`,
        "unsupported_indicator",
        `type must be one of ${PAPER_INDICATOR_TYPES.join(", ")}`,
      );
      return;
    }
    const indicatorType = type as PaperIndicatorType;
    // Id duplicado mantém o primeiro tipo: a definição já é inválida, mas as
    // referências não devem resolver contra o indicador errado.
    if (typeof id === "string" && id !== "" && !types.has(id)) {
      types.set(id, indicatorType);
    }

    const params = item.params;
    if (!isRecord(params)) {
      error(
        errors,
        `${path}.params`,
        "invalid_params",
        "params must be object",
      );
      return;
    }
    const spec = PAPER_INDICATOR_SPECS[indicatorType];
    const allowed = new Set<string>(spec.params.map((p) => p.name));
    // No máximo um desconhecido por lista: basta `allowed.size + 1` chaves
    // para flagrar o primeiro fora do spec, sem abrir um array gigante.
    for (const key of Object.keys(params).slice(0, allowed.size + 1)) {
      if (!allowed.has(key)) {
        error(
          errors,
          `${path}.params.${key}`,
          "unknown_param",
          `${indicatorType} has no parameter ${key}`,
        );
      }
    }
    for (const param of spec.params) {
      const raw = params[param.name];
      const paramPath = `${path}.params.${param.name}`;
      if (raw === undefined) {
        error(errors, paramPath, "invalid_param", "missing parameter");
        continue;
      }
      if (!isFiniteNumber(raw)) {
        error(errors, paramPath, "invalid_param", "must be a number");
      } else if (param.integer && !Number.isInteger(raw)) {
        error(errors, paramPath, "invalid_param", "must be an integer");
      } else if (raw < param.min || raw > param.max) {
        error(
          errors,
          paramPath,
          "invalid_param",
          `must be between ${param.min} and ${param.max}`,
        );
      }
    }
    if (indicatorType === "MACD") {
      const fast = params.fast;
      const slow = params.slow;
      if (isFiniteNumber(fast) && isFiniteNumber(slow) && fast >= slow) {
        error(
          errors,
          `${path}.params.fast`,
          "invalid_param",
          "fast must be lower than slow",
        );
      }
    }
  });
  return types;
}

function validateConstant(value: unknown, path: string, errors: Errors): void {
  if (!isFiniteNumber(value)) {
    error(errors, path, "invalid_constant", "constant must be a finite number");
  }
}

function validateOperand(
  value: unknown,
  path: string,
  types: IndicatorTypes,
  errors: Errors,
): void {
  if (!isRecord(value)) {
    error(errors, path, "invalid_operand", "operand must be an object");
    return;
  }
  switch (value.kind) {
    case "price": {
      if (
        typeof value.field !== "string" ||
        !(PAPER_PRICE_FIELDS as readonly string[]).includes(value.field)
      ) {
        error(
          errors,
          `${path}.field`,
          "invalid_operand",
          `field must be one of ${PAPER_PRICE_FIELDS.join(", ")}`,
        );
      }
      return;
    }
    case "constant":
      validateConstant(value.value, `${path}.value`, errors);
      return;
    case "indicator": {
      const id = value.id;
      if (typeof id !== "string" || !types.has(id)) {
        error(
          errors,
          `${path}.id`,
          "unknown_indicator_ref",
          "indicator id is not declared",
        );
        return;
      }
      const outputs = PAPER_INDICATOR_SPECS[types.get(id)!].outputs;
      if (
        typeof value.output !== "string" ||
        !(outputs as readonly string[]).includes(value.output)
      ) {
        error(
          errors,
          `${path}.output`,
          "unknown_indicator_output",
          `output must be one of ${outputs.join(", ")}`,
        );
      }
      return;
    }
    default:
      error(
        errors,
        `${path}.kind`,
        "invalid_operand",
        "kind must be indicator, price or constant",
      );
  }
}

interface GroupState {
  /** Condições contadas em entry + exit. */
  count: number;
  limitReported: boolean;
  /** Nós visitados (incl. malformados): teto de trabalho da validação. */
  visited: number;
}

/** Acima disto a validação para: definição válida tem ≤ ~64 nós. */
const MAX_VISITED_NODES = 128;

function validateGroup(
  value: unknown,
  path: string,
  depth: number,
  types: IndicatorTypes,
  state: GroupState,
  errors: Errors,
): void {
  if (!isRecord(value)) {
    error(errors, path, "invalid_rule_group", "group must be an object");
    return;
  }
  if (depth > PAPER_STRATEGY_LIMITS.maxDepth) {
    error(
      errors,
      path,
      "group_too_deep",
      `max depth is ${PAPER_STRATEGY_LIMITS.maxDepth}`,
    );
    return;
  }
  const op = value.op;
  if (
    typeof op !== "string" ||
    !(PAPER_GROUP_OPERATORS as readonly string[]).includes(op)
  ) {
    error(errors, `${path}.op`, "invalid_rule_group", "op must be and or or");
    return;
  }
  const conditions = value.conditions;
  if (!Array.isArray(conditions) || conditions.length === 0) {
    error(errors, `${path}.conditions`, "empty_group", "group needs a rule");
    return;
  }
  conditions.forEach((node, i) => {
    const nodePath = `${path}.conditions[${i}]`;
    // Entrada malformada também consome trabalho: o teto conta todo nó,
    // não só condição bem-formada, e para a travessia ao estourar.
    state.visited += 1;
    if (state.visited > MAX_VISITED_NODES) {
      if (!state.limitReported) {
        state.limitReported = true;
        error(
          errors,
          nodePath,
          "too_many_conditions",
          `at most ${PAPER_STRATEGY_LIMITS.maxConditions} conditions`,
        );
      }
      return;
    }
    if (!isRecord(node)) {
      error(errors, nodePath, "invalid_rule_group", "rule must be an object");
      return;
    }
    if (node.op === "and" || node.op === "or") {
      validateGroup(node, nodePath, depth + 1, types, state, errors);
      return;
    }
    if (
      typeof node.op !== "string" ||
      !(PAPER_RULE_OPERATORS as readonly string[]).includes(node.op)
    ) {
      error(
        errors,
        `${nodePath}.op`,
        "invalid_operator",
        `op must be one of ${PAPER_RULE_OPERATORS.join(", ")}`,
      );
      return;
    }
    state.count += 1;
    if (
      state.count > PAPER_STRATEGY_LIMITS.maxConditions &&
      !state.limitReported
    ) {
      state.limitReported = true;
      error(
        errors,
        nodePath,
        "too_many_conditions",
        `at most ${PAPER_STRATEGY_LIMITS.maxConditions} conditions`,
      );
    }
    validateOperand(node.left, `${nodePath}.left`, types, errors);
    validateOperand(node.right, `${nodePath}.right`, types, errors);
  });
}

/**
 * @param {unknown} input - JSON de estratégia (HTTP ou banco).
 * @returns {PaperStrategyError[]} Erros por campo; vazio quando válida.
 */
export function validatePaperStrategyDefinition(
  input: unknown,
): PaperStrategyError[] {
  const errors: Errors = [];
  if (!isRecord(input)) {
    return [
      {
        path: "",
        code: "invalid_definition",
        message: "definition must be an object",
      },
    ];
  }
  validateAssets(input.assets, errors);
  validateInterval(input.interval, errors);
  const types = validateIndicators(input.indicators, errors);
  const state: GroupState = { count: 0, limitReported: false, visited: 0 };
  validateGroup(input.entry, "entry", 1, types, state, errors);
  validateGroup(input.exit, "exit", 1, types, state, errors);
  return errors;
}
