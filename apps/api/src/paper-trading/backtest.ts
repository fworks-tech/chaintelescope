/**
 * @fileoverview Motor de backtest determinístico do paper-trading: avalia a
 * estratégia candle a candle e executa ordens virtuais spot/long-only. Timing de
 * fill, sizing e fórmulas das métricas estão no ADR-0013.
 * @module api/paper-trading/backtest
 */

import type {
  PaperCandle,
  PaperCandleSeries,
  PaperStrategyDefinition,
} from "@chaintelescope/shared";
import { evaluateSignals, type PaperSignals } from "./rules.js";

/** Premissas de execução pinadas no run. `*Bps` é base 10.000 (40 = 0,40%). */
export interface PaperBacktestConfig {
  readonly startingBalance: number;
  readonly feeBps: number;
  readonly slippageBps: number;
}

export interface PaperBacktestInput {
  readonly definition: PaperStrategyDefinition;
  readonly series: readonly PaperCandleSeries[];
  readonly config: PaperBacktestConfig;
  /**
   * Live (#219): candles anteriores só aquecem indicadores — nenhum sinal,
   * ordem ou ponto de equity antes deste corte (ISO-8601).
   */
  readonly evaluateFrom?: string;
}

export type PaperFillSide = "buy" | "sell";

/** Ordem decidida por um sinal e já executada (o MVP não persiste intenção). */
export interface PaperBacktestOrder {
  readonly id: string;
  readonly asset: string;
  readonly side: PaperFillSide;
  readonly type: "market";
  readonly status: "filled";
  /** Candle cujo fechamento disparou o sinal. */
  readonly decidedCandle: string;
}

export interface PaperBacktestFill {
  readonly orderId: string;
  readonly asset: string;
  readonly side: PaperFillSide;
  readonly quantity: number;
  readonly price: number;
  readonly fee: number;
  readonly decidedCandle: string;
  /** Candle cujo open executou o fill. */
  readonly candleTs: string;
}

export interface PaperEquityPoint {
  readonly timestamp: string;
  readonly cash: number;
  readonly equity: number;
}

export interface PaperBacktestMetrics {
  readonly netReturn: number;
  readonly maxDrawdown: number;
  readonly winRate: number;
  readonly tradeCount: number;
  readonly feesTotal: number;
}

export interface PaperBacktestResult {
  readonly orders: readonly PaperBacktestOrder[];
  readonly fills: readonly PaperBacktestFill[];
  readonly equityCurve: readonly PaperEquityPoint[];
  readonly holdings: Readonly<Record<string, number>>;
  readonly cash: number;
  readonly finalEquity: number;
  readonly gaps: readonly string[];
  /** Ativos cuja série veio marcada como stale (sem ler relógio aqui). */
  readonly staleAssets: readonly string[];
  readonly metrics: PaperBacktestMetrics;
}

interface Position {
  readonly quantity: number;
  /** Custo total pago na compra, incluindo a fee. */
  readonly cost: number;
}

interface PendingOrder {
  readonly side: PaperFillSide;
  readonly decidedCandle: string;
}

/**
 * Preço de fill de uma ordem limitada: compra quando o low toca o limite,
 * venda quando o high toca. Executa no próprio limite, sem slippage e sem
 * parcial; mesmo que o open tenha passado do limite.
 *
 * @param {PaperFillSide} side - Lado da ordem.
 * @param {number} limitPrice - Limite positivo.
 * @param {PaperCandle} candle - Candle candidato.
 * @returns {number | null} Preço do fill, ou `null` se o range não alcançou.
 */
export function limitFillPrice(
  side: PaperFillSide,
  limitPrice: number,
  candle: PaperCandle,
): number | null {
  if (!Number.isFinite(limitPrice) || limitPrice <= 0) {
    throw new Error("limit price must be positive");
  }
  const reached =
    side === "buy" ? candle.low <= limitPrice : candle.high >= limitPrice;
  return reached ? limitPrice : null;
}

function canonicalAsset(symbol: string): string {
  const canonical = symbol.trim().toUpperCase();
  if (canonical === "") throw new Error("strategy has a blank asset");
  return canonical;
}

/** Preço de execução no open, com slippage; open inválido não vira Infinity. */
function executionPrice(open: number, rate: number): number {
  const price = open * (1 + rate);
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error("candle open must be positive");
  }
  return price;
}

function validateInput(input: PaperBacktestInput): {
  assets: string[];
  byAsset: Map<string, PaperCandleSeries>;
} {
  const { startingBalance, feeBps, slippageBps } = input.config;
  if (!Number.isFinite(startingBalance) || startingBalance <= 0) {
    throw new Error("starting balance must be positive");
  }
  if (!Number.isFinite(feeBps) || feeBps < 0 || feeBps >= 10_000) {
    throw new Error("fee bps out of range");
  }
  if (
    !Number.isFinite(slippageBps) ||
    slippageBps < 0 ||
    slippageBps >= 10_000
  ) {
    throw new Error("slippage bps out of range");
  }
  // Uma forma canônica (a mesma do produtor, uppercase) para pin, dedupe,
  // lookup da série e simulação: `btc` e `BTC` são o mesmo ativo.
  const assets = input.definition.assets.map(canonicalAsset);
  if (assets.length === 0) throw new Error("strategy has no assets");
  if (new Set(assets).size !== assets.length) {
    throw new Error("strategy has duplicate assets");
  }
  const byAsset = new Map<string, PaperCandleSeries>();
  for (const series of input.series) {
    const asset = canonicalAsset(series.asset);
    if (byAsset.has(asset)) throw new Error(`duplicate series for ${asset}`);
    if (!assets.includes(asset)) {
      throw new Error(`series for unpinned asset ${asset}`);
    }
    if (series.interval !== input.definition.interval) {
      throw new Error("series interval does not match the strategy");
    }
    byAsset.set(asset, series);
  }
  for (const asset of assets) {
    if (!byAsset.has(asset)) throw new Error(`missing series for ${asset}`);
  }
  return { assets, byAsset };
}

/**
 * @param {PaperBacktestInput} input - Estratégia validada, uma série por ativo
 *   pinnado e as premissas de execução.
 * @returns {PaperBacktestResult} Ordens, fills, curva de equity, posições finais
 *   e métricas. Mesma entrada produz sempre o mesmo resultado.
 */
export function runPaperBacktest(
  input: PaperBacktestInput,
): PaperBacktestResult {
  const { assets, byAsset } = validateInput(input);
  const evaluateFromMs =
    input.evaluateFrom === undefined
      ? undefined
      : Date.parse(input.evaluateFrom);
  if (evaluateFromMs !== undefined && !Number.isFinite(evaluateFromMs)) {
    throw new Error("evaluateFrom must be a valid timestamp");
  }
  const feeRate = input.config.feeBps / 10_000;
  const slippageRate = input.config.slippageBps / 10_000;
  const allocation = input.config.startingBalance / assets.length;

  const signals = new Map<string, PaperSignals>();
  const candles = new Map<string, readonly PaperCandle[]>();
  const indexAt = new Map<string, Map<string, number>>();
  const gaps = new Set<string>();
  for (const asset of assets) {
    const series = byAsset.get(asset)!;
    candles.set(asset, series.candles);
    signals.set(asset, evaluateSignals(input.definition, series.candles));
    const index = new Map<string, number>();
    series.candles.forEach((candle, i) => index.set(candle.timestamp, i));
    indexAt.set(asset, index);
    for (const gap of series.gaps) gaps.add(gap);
  }

  // Linha do tempo única: gaps de um ativo não bloqueiam os demais.
  const timeline = [
    ...new Set(
      assets.flatMap((asset) => candles.get(asset)!.map((c) => c.timestamp)),
    ),
  ].sort();

  let cash = input.config.startingBalance;
  const positions = new Map<string, Position>();
  const pending = new Map<string, PendingOrder>();
  const lastClose = new Map<string, number>();
  const orders: PaperBacktestOrder[] = [];
  const fills: PaperBacktestFill[] = [];
  const equityCurve: PaperEquityPoint[] = [];
  let orderSeq = 0;
  let winCount = 0;
  let tradeCount = 0;

  for (const timestamp of timeline) {
    for (const asset of assets) {
      const candleIndex = indexAt.get(asset)!.get(timestamp);
      if (candleIndex === undefined) continue;
      const candle = candles.get(asset)![candleIndex]!;
      lastClose.set(asset, candle.close);
      // Warmup do live: candle anterior ao corte só alimenta indicador.
      if (
        evaluateFromMs !== undefined &&
        Date.parse(timestamp) < evaluateFromMs
      ) {
        continue;
      }

      const intent = pending.get(asset);
      if (intent !== undefined) {
        pending.delete(asset);
        const position = positions.get(asset);
        if (intent.side === "buy" && position === undefined) {
          const spend = Math.min(allocation, cash);
          const price = executionPrice(candle.open, slippageRate);
          const quantity = spend > 0 ? spend / (price * (1 + feeRate)) : 0;
          if (quantity > 0) {
            const notional = quantity * price;
            const fee = notional * feeRate;
            const total = notional + fee;
            // Resíduo de float: o clamp mantém cash >= 0 (CHECK do banco).
            cash = Math.max(0, cash - total);
            positions.set(asset, { quantity, cost: total });
            orderSeq += 1;
            const id = `order-${orderSeq}`;
            orders.push({
              id,
              asset,
              side: "buy",
              type: "market",
              status: "filled",
              decidedCandle: intent.decidedCandle,
            });
            fills.push({
              orderId: id,
              asset,
              side: "buy",
              quantity,
              price,
              fee,
              decidedCandle: intent.decidedCandle,
              candleTs: timestamp,
            });
          }
        } else if (intent.side === "sell" && position !== undefined) {
          const price = executionPrice(candle.open, -slippageRate);
          const notional = position.quantity * price;
          const fee = notional * feeRate;
          const proceeds = notional - fee;
          cash += proceeds;
          tradeCount += 1;
          if (proceeds - position.cost > 0) winCount += 1;
          positions.delete(asset);
          orderSeq += 1;
          const id = `order-${orderSeq}`;
          orders.push({
            id,
            asset,
            side: "sell",
            type: "market",
            status: "filled",
            decidedCandle: intent.decidedCandle,
          });
          fills.push({
            orderId: id,
            asset,
            side: "sell",
            quantity: position.quantity,
            price,
            fee,
            decidedCandle: intent.decidedCandle,
            candleTs: timestamp,
          });
        }
      }

      const signal = signals.get(asset)!;
      const holding = positions.get(asset) !== undefined;
      if (signal.entry[candleIndex] === true && !holding) {
        pending.set(asset, { side: "buy", decidedCandle: timestamp });
      } else if (signal.exit[candleIndex] === true && holding) {
        pending.set(asset, { side: "sell", decidedCandle: timestamp });
      }
    }

    let holdingsValue = 0;
    for (const asset of assets) {
      const position = positions.get(asset);
      if (position !== undefined) {
        holdingsValue += position.quantity * (lastClose.get(asset) ?? 0);
      }
    }
    if (
      evaluateFromMs === undefined ||
      Date.parse(timestamp) >= evaluateFromMs
    ) {
      equityCurve.push({ timestamp, cash, equity: cash + holdingsValue });
    }
  }

  const finalEquity =
    equityCurve.at(-1)?.equity ?? input.config.startingBalance;
  let peak = 0;
  let maxDrawdown = 0;
  for (const point of equityCurve) {
    peak = Math.max(peak, point.equity);
    if (peak > 0) {
      maxDrawdown = Math.max(maxDrawdown, (peak - point.equity) / peak);
    }
  }
  const feesTotal = fills.reduce((sum, fill) => sum + fill.fee, 0);

  return {
    orders,
    fills,
    equityCurve,
    holdings: Object.fromEntries(
      [...positions].map(([asset, position]) => [asset, position.quantity]),
    ),
    cash,
    finalEquity,
    gaps: [...gaps].sort(),
    staleAssets: assets.filter((asset) => byAsset.get(asset)!.stale),
    metrics: {
      netReturn: finalEquity / input.config.startingBalance - 1,
      maxDrawdown,
      winRate: tradeCount > 0 ? winCount / tradeCount : 0,
      tradeCount,
      feesTotal,
    },
  };
}
