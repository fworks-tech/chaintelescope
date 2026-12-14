/**
 * @fileoverview Indicadores do paper-trading: funções puras e causais sobre
 * candles fechados. Warm-up vira `null` até a janela existir; nenhuma leitura
 * usa candle futuro (ADR-0012).
 * @module api/paper-trading/indicators
 */

import type {
  PaperCandle,
  PaperIndicatorRef,
  PaperStrategyDefinition,
} from "@chaintelescope/shared";

export type IndicatorValue = number | null;

/** id do indicador -> saída -> série alinhada por índice de candle. */
export type IndicatorOutputs = ReadonlyMap<
  string,
  Readonly<Record<string, readonly IndicatorValue[]>>
>;

function empty(length: number): IndicatorValue[] {
  return Array<IndicatorValue>(length).fill(null);
}

function sma(values: readonly number[], period: number): IndicatorValue[] {
  const out = empty(values.length);
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    // Remove o expirado antes de somar o atual: SMA(1) fica idêntico ao preço,
    // sem resíduo de ponto flutuante.
    if (i >= period) sum -= values[i - period]!;
    sum += values[i]!;
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function ema(values: readonly number[], period: number): IndicatorValue[] {
  const out = empty(values.length);
  const alpha = 2 / (period + 1);
  let previous: number | null = null;
  for (let i = 0; i < values.length; i += 1) {
    if (i < period - 1) continue;
    if (previous === null) {
      let seed = 0;
      for (let j = i - period + 1; j <= i; j += 1) seed += values[j]!;
      previous = seed / period;
    } else {
      previous = values[i]! * alpha + previous * (1 - alpha);
    }
    out[i] = previous;
  }
  return out;
}

/** EMA sobre a parte definida da série, preservando as posições. */
function emaDefined(
  values: readonly IndicatorValue[],
  period: number,
): IndicatorValue[] {
  const out = empty(values.length);
  const defined: number[] = [];
  const positions: number[] = [];
  values.forEach((value, i) => {
    if (value !== null) {
      defined.push(value);
      positions.push(i);
    }
  });
  ema(defined, period).forEach((value, k) => {
    if (value !== null) out[positions[k]!] = value;
  });
  return out;
}

function rsi(values: readonly number[], period: number): IndicatorValue[] {
  const out = empty(values.length);
  if (values.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const diff = values[i]! - values[i - 1]!;
    if (diff >= 0) gain += diff;
    else loss -= diff;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  const current = (): number =>
    avgLoss === 0
      ? avgGain === 0
        ? 50
        : 100
      : 100 - 100 / (1 + avgGain / avgLoss);
  out[period] = current();
  for (let i = period + 1; i < values.length; i += 1) {
    const diff = values[i]! - values[i - 1]!;
    avgGain = (avgGain * (period - 1) + Math.max(diff, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-diff, 0)) / period;
    out[i] = current();
  }
  return out;
}

type MacdSeries = {
  readonly macd: readonly IndicatorValue[];
  readonly signal: readonly IndicatorValue[];
  readonly histogram: readonly IndicatorValue[];
};

function macd(
  values: readonly number[],
  fast: number,
  slow: number,
  signalPeriod: number,
): MacdSeries {
  const fastEma = ema(values, fast);
  const slowEma = ema(values, slow);
  const line = values.map((_, i) =>
    fastEma[i] !== null && slowEma[i] !== null
      ? fastEma[i]! - slowEma[i]!
      : null,
  );
  const signal = emaDefined(line, signalPeriod);
  const histogram = line.map((value, i) =>
    value !== null && signal[i] !== null ? value - signal[i]! : null,
  );
  return { macd: line, signal, histogram };
}

function bollinger(
  values: readonly number[],
  period: number,
  stdDev: number,
): {
  upper: IndicatorValue[];
  middle: IndicatorValue[];
  lower: IndicatorValue[];
} {
  const middle = sma(values, period);
  const upper = empty(values.length);
  const lower = empty(values.length);
  for (let i = 0; i < values.length; i += 1) {
    const mean = middle[i];
    if (mean === null || mean === undefined) continue;
    let variance = 0;
    for (let j = i - period + 1; j <= i; j += 1) {
      variance += (values[j]! - mean) ** 2;
    }
    const deviation = Math.sqrt(variance / period);
    upper[i] = mean + stdDev * deviation;
    lower[i] = mean - stdDev * deviation;
  }
  return { upper, middle, lower };
}

function param(ref: PaperIndicatorRef, name: string): number {
  const value = ref.params[name];
  if (value === undefined) throw new Error(`missing ${name} for ${ref.type}`);
  return value;
}

function computeOne(
  ref: PaperIndicatorRef,
  candles: readonly PaperCandle[],
): Record<string, readonly IndicatorValue[]> {
  const close = candles.map((candle) => candle.close);
  switch (ref.type) {
    case "SMA":
      return { value: sma(close, param(ref, "period")) };
    case "EMA":
      return { value: ema(close, param(ref, "period")) };
    case "RSI":
      return { value: rsi(close, param(ref, "period")) };
    case "MACD":
      return macd(
        close,
        param(ref, "fast"),
        param(ref, "slow"),
        param(ref, "signal"),
      );
    case "BB":
      return bollinger(close, param(ref, "period"), param(ref, "stdDev"));
    case "VOLUME":
      return { value: candles.map((candle) => candle.volume) };
  }
}

/**
 * @param {PaperStrategyDefinition} definition - Indicadores declarados.
 * @param {readonly PaperCandle[]} candles - Candles fechados em ordem.
 * @returns {IndicatorOutputs} Séries alinhadas ao índice do candle.
 */
export function computeIndicators(
  definition: PaperStrategyDefinition,
  candles: readonly PaperCandle[],
): IndicatorOutputs {
  const outputs = new Map<string, Record<string, readonly IndicatorValue[]>>();
  for (const ref of definition.indicators ?? []) {
    outputs.set(ref.id, computeOne(ref, candles));
  }
  return outputs;
}
