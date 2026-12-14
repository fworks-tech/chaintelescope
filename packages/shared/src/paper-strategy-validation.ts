/**
 * @fileoverview Validação semântica de `PaperStrategyDefinition` vinda de
 * JSON (HTTP ou banco): forma, parâmetros dos indicadores, referências das
 * regras e limites de tamanho/profundidade. Erros por campo, sem lançar.
 * @module shared/paper-strategy-validation
 */

import { PAPER_CANDLE_INTERVALS } from "./market.js";
import { calcGridLines } from "./paper-grid.js";
import {
  PAPER_GROUP_OPERATORS,
  PAPER_INDICATOR_SPECS,
  PAPER_INDICATOR_TYPES,
  PAPER_PRICE_FIELDS,
  PAPER_RULE_OPERATORS,
  PAPER_STRATEGY_KINDS,
  PAPER_STRATEGY_LIMITS,
  type PaperIndicatorType,
  type PaperStrategyKind,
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

function positivePct(
  value: unknown,
  path: string,
  errors: Errors,
  max = Number.POSITIVE_INFINITY,
): value is number {
  if (!isFiniteNumber(value) || value <= 0 || value > max) {
    error(errors, path, "invalid_param", `must be a number in (0, ${max}]`);
    return false;
  }
  return true;
}

/**
 * Campos por kind (TP/SL, DCA, GRID); regras de entrada/saída só no signal.
 * Sem `kind` explícito a definição é legada: TP/SL são ignorados (o engine
 * antigo os ignorava) — novas versões saem do save sempre com `kind`.
 */
function validateKindExtras(
  input: Record<string, unknown>,
  kind: PaperStrategyKind,
  errors: Errors,
  legacy: boolean,
): void {
  if (!legacy && input.stopLossPct !== undefined) {
    positivePct(input.stopLossPct, "stopLossPct", errors, 100);
  }
  if (kind === "signal") {
    if (!legacy && input.takeProfitPct !== undefined) {
      positivePct(input.takeProfitPct, "takeProfitPct", errors);
    }
    return;
  }
  if (kind === "dca") {
    if (!isFiniteNumber(input.baseOrderUsdt) || input.baseOrderUsdt <= 0) {
      error(errors, "baseOrderUsdt", "invalid_param", "must be > 0");
    }
    positivePct(input.takeProfitPct, "takeProfitPct", errors);
    const orders = input.safetyOrders;
    if (!Array.isArray(orders)) {
      error(errors, "safetyOrders", "invalid_param", "must be an array");
      return;
    }
    if (orders.length > PAPER_STRATEGY_LIMITS.maxSafetyOrders) {
      error(
        errors,
        "safetyOrders",
        "invalid_param",
        `at most ${PAPER_STRATEGY_LIMITS.maxSafetyOrders} safety orders`,
      );
    }
    let prevDeviation = 0;
    orders
      .slice(0, PAPER_STRATEGY_LIMITS.maxSafetyOrders + 1)
      .forEach((raw, i) => {
        const path = `safetyOrders[${i}]`;
        if (!isRecord(raw)) {
          error(
            errors,
            path,
            "invalid_param",
            "safety order must be an object",
          );
          return;
        }
        const dev = raw.priceDeviationPct;
        if (!isFiniteNumber(dev) || dev <= prevDeviation || dev >= 100) {
          error(
            errors,
            `${path}.priceDeviationPct`,
            "invalid_param",
            "must be strictly increasing and in (0, 100)",
          );
        } else {
          prevDeviation = dev;
        }
        const mult = raw.sizeMultiplier;
        if (!isFiniteNumber(mult) || mult < 1 || mult > 10) {
          error(
            errors,
            `${path}.sizeMultiplier`,
            "invalid_param",
            "must be between 1 and 10",
          );
        }
      });
    // Invariante (OpenTrader `ZDcaBotSettingsRefine`): o SL fica abaixo da
    // safety order mais distante, senão fecha a posição antes dela existir.
    if (
      isFiniteNumber(input.stopLossPct) &&
      prevDeviation > 0 &&
      input.stopLossPct <= prevDeviation
    ) {
      error(
        errors,
        "stopLossPct",
        "invalid_param",
        "stopLossPct must exceed the largest safety deviation",
      );
    }
    return;
  }
  // grid
  const lowerOk = isFiniteNumber(input.lowerPrice) && input.lowerPrice > 0;
  if (!lowerOk) error(errors, "lowerPrice", "invalid_param", "must be > 0");
  if (!isFiniteNumber(input.upperPrice) || input.upperPrice <= 0) {
    error(errors, "upperPrice", "invalid_param", "must be > 0");
  } else if (lowerOk && input.upperPrice <= (input.lowerPrice as number)) {
    error(errors, "upperPrice", "invalid_param", "must exceed lowerPrice");
  }
  const levels = input.gridLevels;
  if (
    !isFiniteNumber(levels) ||
    !Number.isInteger(levels) ||
    levels < 2 ||
    levels > PAPER_STRATEGY_LIMITS.maxGridLevels
  ) {
    error(
      errors,
      "gridLevels",
      "invalid_param",
      `must be an integer in [2, ${PAPER_STRATEGY_LIMITS.maxGridLevels}]`,
    );
  }
  if (input.spacingType !== "arithmetic" && input.spacingType !== "geometric") {
    error(
      errors,
      "spacingType",
      "invalid_param",
      "must be arithmetic or geometric",
    );
  }
  if (!isFiniteNumber(input.orderSizeUsdt) || input.orderSizeUsdt <= 0) {
    error(errors, "orderSizeUsdt", "invalid_param", "must be > 0");
  }
  if (
    input.initialPosition !== undefined &&
    input.initialPosition !== "flat" &&
    input.initialPosition !== "market_buy"
  ) {
    error(
      errors,
      "initialPosition",
      "invalid_param",
      "must be flat or market_buy",
    );
  }
  // Linhas quantizadas são as que executam: faixa que colapsa no arredondamento
  // de 8 casas (zero ou duplicada) é inválida já no save, não só no replay.
  const levelsOk =
    isFiniteNumber(levels) &&
    Number.isInteger(levels) &&
    levels >= 2 &&
    levels <= PAPER_STRATEGY_LIMITS.maxGridLevels;
  const upperOk =
    isFiniteNumber(input.upperPrice) &&
    lowerOk &&
    input.upperPrice > (input.lowerPrice as number);
  const spacingOk =
    input.spacingType === "arithmetic" || input.spacingType === "geometric";
  if (lowerOk && upperOk && levelsOk && spacingOk) {
    const lines = calcGridLines(
      input.lowerPrice as number,
      input.upperPrice as number,
      levels as number,
      input.spacingType as "arithmetic" | "geometric",
    );
    const bad = lines.some(
      (line, i) =>
        !Number.isFinite(line) || line <= 0 || (i > 0 && line <= lines[i - 1]!),
    );
    if (bad) {
      error(
        errors,
        "gridLevels",
        "invalid_param",
        "quantized grid lines must be positive and strictly increasing",
      );
    }
  }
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
  // Ausente = signal (definições antigas sem `kind` continuam válidas).
  let kind: PaperStrategyKind = "signal";
  if (input.kind !== undefined) {
    if (
      typeof input.kind === "string" &&
      (PAPER_STRATEGY_KINDS as readonly string[]).includes(input.kind)
    ) {
      kind = input.kind as PaperStrategyKind;
    } else {
      error(errors, "kind", "invalid_definition", "unknown strategy kind");
    }
  }
  validateKindExtras(input, kind, errors, input.kind === undefined);
  // DCA/GRID podem omitir indicadores; no signal continuam obrigatórios.
  const types =
    input.indicators === undefined && kind !== "signal"
      ? new Map<string, PaperIndicatorType>()
      : validateIndicators(input.indicators, errors);
  const state: GroupState = { count: 0, limitReported: false, visited: 0 };
  if (kind === "signal") {
    validateGroup(input.entry, "entry", 1, types, state, errors);
    validateGroup(input.exit, "exit", 1, types, state, errors);
  } else if (kind === "dca") {
    // DCA: exit não é usado pelo planner e é ignorado. Entry omitido ou com
    // conditions vazio = entrada incondicional; fornecido e malformado =
    // erro no save (não no replay). GRID ignora entry/exit por completo.
    if (input.entry !== undefined) {
      if (!isRecord(input.entry)) {
        error(
          errors,
          "entry",
          "invalid_rule_group",
          "entry must be a rule group when supplied",
        );
      } else if (input.entry.conditions !== undefined) {
        if (!Array.isArray(input.entry.conditions)) {
          error(
            errors,
            "entry.conditions",
            "invalid_rule_group",
            "conditions must be an array when supplied",
          );
        } else if (input.entry.conditions.length > 0) {
          validateGroup(input.entry, "entry", 1, types, state, errors);
        }
      }
      // Record sem `conditions` (ex.: {}) = entrada incondicional, como o
      // planner já tratava antes desta validação existir.
    }
  }
  return errors;
}
