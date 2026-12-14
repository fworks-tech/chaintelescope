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
import { calcGridLines, quantizeDown } from "@chaintelescope/shared";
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
  readonly type: "market" | "limit";
  readonly status: "filled";
  /** Candle cujo fechamento disparou o sinal. */
  readonly decidedCandle: string;
  /** Preço do limite (só em ordens limit, ex.: GRID/safety orders). */
  readonly limitPrice?: number;
  /** Rótulo do nível/lote: base, so:<i>, grid:<i>, grid-seed, tp, sl, exit. */
  readonly level?: string;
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

interface Lot {
  quantity: number;
  /** Custo total pago na compra, incluindo a fee. */
  cost: number;
  /** Preço de fill da compra (sem taxa): base do VWAP/TP/SL. */
  entryPrice: number;
  readonly label: string;
  /** Índice do rung no GRID; ausente nos demais kinds. */
  readonly gridIndex?: number | undefined;
}

interface PendingOrder {
  readonly side: PaperFillSide;
  readonly decidedCandle: string;
  /** Gasto nomeado (DCA base / GRID seed); ausente = allocation do signal. */
  readonly spend?: number;
  readonly label?: string;
  /** Lotes a vender ao executar (sell-all quando ausente). */
  readonly lots?: readonly Lot[];
  readonly gridIndex?: number | undefined;
}

export { calcGridLines, quantizeDown } from "@chaintelescope/shared";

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
  const d = input.definition;
  const kind = d.kind ?? "signal";
  const positive = (v: number | undefined): boolean =>
    v !== undefined && Number.isFinite(v) && v > 0;
  // Sem `kind` explícito a definição é legada (salva antes de TP/SL): os
  // campos são ignorados, como o engine antigo fazia. GRID não usa TP.
  const legacy = d.kind === undefined;
  if (
    !legacy &&
    kind !== "grid" &&
    d.takeProfitPct !== undefined &&
    !positive(d.takeProfitPct)
  ) {
    throw new Error("takeProfitPct must be positive");
  }
  if (
    !legacy &&
    d.stopLossPct !== undefined &&
    (!positive(d.stopLossPct) || d.stopLossPct > 100)
  ) {
    throw new Error("stopLossPct must be in (0, 100]");
  }
  if (
    kind === "dca" &&
    (!positive(d.baseOrderUsdt) || !positive(d.takeProfitPct))
  ) {
    throw new Error("dca needs positive baseOrderUsdt and takeProfitPct");
  }
  if (
    kind === "grid" &&
    (!positive(d.lowerPrice) ||
      !positive(d.upperPrice) ||
      d.upperPrice! <= d.lowerPrice! ||
      !positive(d.orderSizeUsdt) ||
      d.gridLevels === undefined ||
      d.gridLevels < 2)
  ) {
    throw new Error("grid needs a valid price range, levels and orderSizeUsdt");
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

  const kind = input.definition.kind ?? "signal";
  const def = input.definition;
  // Legado sem `kind`: TP/SL ignorados (semântica pré-TP/SL preservada).
  // GRID ignora takeProfitPct (ladder é a saída): nem avaliar o valor, que
  // o validator aceita lixo para kinds que o ignoram (ex.: objeto com
  // toString null explodiria na coerção numérica).
  const tpPct =
    def.kind === undefined || kind === "grid" ? undefined : def.takeProfitPct;
  const slPct = def.kind === undefined ? undefined : def.stopLossPct;

  let cash = input.config.startingBalance;
  const positions = new Map<string, Lot[]>();
  const pending = new Map<string, PendingOrder[]>(assets.map((a) => [a, []]));
  const lastClose = new Map<string, number>();
  const orders: PaperBacktestOrder[] = [];
  const fills: PaperBacktestFill[] = [];
  const equityCurve: PaperEquityPoint[] = [];
  let orderSeq = 0;
  let winCount = 0;
  let tradeCount = 0;

  const lotsOf = (asset: string): Lot[] => positions.get(asset) ?? [];
  const aggregate = (
    lots: readonly Lot[],
  ): { quantity: number; cost: number; vwap: number } => {
    const quantity = lots.reduce((s, l) => s + l.quantity, 0);
    const cost = lots.reduce((s, l) => s + l.cost, 0);
    const vwap =
      quantity > 0
        ? lots.reduce((s, l) => s + l.quantity * l.entryPrice, 0) / quantity
        : 0;
    return { quantity, cost, vwap };
  };

  function recordFill(
    asset: string,
    side: PaperFillSide,
    type: "market" | "limit",
    decidedCandle: string,
    candleTs: string,
    price: number,
    quantity: number,
    fee: number,
    label: string | undefined,
    limitPrice?: number,
  ): void {
    orderSeq += 1;
    const id = `order-${orderSeq}`;
    orders.push({
      id,
      asset,
      side,
      type,
      status: "filled",
      decidedCandle,
      ...(type === "limit" ? { limitPrice: limitPrice ?? price } : {}),
      ...(label !== undefined ? { level: label } : {}),
    });
    fills.push({
      orderId: id,
      asset,
      side,
      quantity,
      price,
      fee,
      decidedCandle,
      candleTs,
    });
  }

  function buyMarket(
    asset: string,
    intent: PendingOrder,
    candle: PaperCandle,
    timestamp: string,
  ): void {
    if (kind === "signal" && lotsOf(asset).length > 0) return;
    const spend = Math.min(intent.spend ?? allocation, cash);
    const price = executionPrice(candle.open, slippageRate);
    const quantity = spend > 0 ? spend / (price * (1 + feeRate)) : 0;
    if (quantity <= 0) return;
    const notional = quantity * price;
    const fee = notional * feeRate;
    const total = notional + fee;
    cash = Math.max(0, cash - total);
    const lot: Lot = {
      quantity,
      cost: total,
      entryPrice: price,
      label: intent.label ?? "entry",
      gridIndex: intent.gridIndex,
    };
    positions.set(asset, [...lotsOf(asset), lot]);
    recordFill(
      asset,
      "buy",
      "market",
      intent.decidedCandle,
      timestamp,
      price,
      quantity,
      fee,
      kind === "signal" ? undefined : lot.label,
    );
  }

  function sellMarket(
    asset: string,
    intent: PendingOrder,
    candle: PaperCandle,
    timestamp: string,
  ): void {
    const current = lotsOf(asset);
    const toSell = (intent.lots ?? current).filter((l) => current.includes(l));
    if (toSell.length === 0) return;
    const { quantity, cost } = aggregate(toSell);
    const price = executionPrice(candle.open, -slippageRate);
    const notional = quantity * price;
    const fee = notional * feeRate;
    const proceeds = notional - fee;
    cash += proceeds;
    tradeCount += 1;
    if (proceeds - cost > 0) winCount += 1;
    positions.set(
      asset,
      current.filter((l) => !toSell.includes(l)),
    );
    recordFill(
      asset,
      "sell",
      "market",
      intent.decidedCandle,
      timestamp,
      price,
      quantity,
      fee,
      intent.label === "exit" ? undefined : intent.label,
    );
  }

  function buyLimit(
    asset: string,
    limitPrice: number,
    spendUsdt: number,
    timestamp: string,
    label: string,
    gridIndex?: number,
  ): boolean {
    // Preço já quantizado no call site (linhas/DCA): quantizar de novo não é
    // idempotente em float e gravaria fill abaixo do low testado.
    const price = limitPrice;
    const quantity = quantizeDown(
      Math.min(spendUsdt, cash) / (price * (1 + feeRate)),
    );
    if (quantity <= 0 || price <= 0) return false;
    const notional = quantity * price;
    const fee = notional * feeRate;
    const total = notional + fee;
    cash = Math.max(0, cash - total);
    const lot: Lot = {
      quantity,
      cost: total,
      entryPrice: price,
      label,
      gridIndex,
    };
    positions.set(asset, [...lotsOf(asset), lot]);
    recordFill(
      asset,
      "buy",
      "limit",
      timestamp,
      timestamp,
      price,
      quantity,
      fee,
      label,
      price,
    );
    return true;
  }

  function sellLimitLot(
    asset: string,
    lot: Lot,
    limitPrice: number,
    timestamp: string,
    label: string,
  ): void {
    const price = limitPrice;
    // Quantidade executada quantizada (ADR-0016); o resíduo < 1e-8 é poeira
    // abaixo da precisão do ledger e é descartado (lote sai inteiro).
    const quantity = quantizeDown(lot.quantity);
    if (quantity <= 0) {
      // Poeira invendável (<1e-8): write-off sem fill — libera o rung.
      positions.set(
        asset,
        lotsOf(asset).filter((l) => l !== lot),
      );
      return;
    }
    const notional = quantity * price;
    const fee = notional * feeRate;
    const proceeds = notional - fee;
    cash += proceeds;
    tradeCount += 1;
    if (proceeds - lot.cost > 0) winCount += 1;
    positions.set(
      asset,
      lotsOf(asset).filter((l) => l !== lot),
    );
    recordFill(
      asset,
      "sell",
      "limit",
      timestamp,
      timestamp,
      price,
      quantity,
      fee,
      label,
      price,
    );
  }

  const gridLines =
    kind === "grid"
      ? calcGridLines(
          def.lowerPrice!,
          def.upperPrice!,
          def.gridLevels!,
          def.spacingType ?? "arithmetic",
        )
      : [];
  const seeded = new Set<string>();
  const dcaCycleClosedAt = new Map<string, string>();

  for (const timestamp of timeline) {
    const warmup =
      evaluateFromMs !== undefined && Date.parse(timestamp) < evaluateFromMs;
    const candleAt = (asset: string) => {
      const index = indexAt.get(asset)!.get(timestamp);
      return index === undefined
        ? undefined
        : { index, candle: candles.get(asset)![index]! };
    };
    const scheduledByAsset = new Map<string, readonly PendingOrder[]>();
    const soldAtOpenRungs = new Set<string>();

    // Fase 1 (open): todas as pendings de mercado decididas antes executam
    // no open, em todos os ativos, antes de qualquer fill intrabar.
    for (const asset of assets) {
      const at = candleAt(asset);
      if (at === undefined) continue;
      lastClose.set(asset, at.candle.close);
      if (warmup) continue;
      const scheduled = pending.get(asset)!;
      pending.set(asset, []);
      scheduledByAsset.set(asset, scheduled);
      // Rungs vendidos neste open (SL) ficam fechados neste candle: a fase
      // intrabar não pode recomprar o rung que acabou de sair.
      for (const intent of scheduled) {
        if (intent.side === "sell") {
          for (const lot of intent.lots ?? []) {
            if (lot.gridIndex !== undefined)
              soldAtOpenRungs.add(`${asset}:${lot.gridIndex}`);
          }
        }
      }
      for (const intent of scheduled) {
        if (intent.side === "buy")
          buyMarket(asset, intent, at.candle, timestamp);
        else sellMarket(asset, intent, at.candle, timestamp);
      }
    }

    // Fase 2 (intrabar): limites resting (GRID rungs/TP, safety orders DCA).
    for (const asset of assets) {
      const at = candleAt(asset);
      if (at === undefined || warmup) continue;
      const { candle } = at;

      if (kind === "grid") {
        // Seed-first: `market_buy` é decidido antes dos limites do primeiro
        // candle avaliado. O spend do seed não é reservado — um toque de rung
        // no mesmo candle pode reduzir o caixa do seed no open seguinte
        // (cash-cap em buyMarket); documentado no ADR-0015.
        if (def.initialPosition === "market_buy" && !seeded.has(asset)) {
          seeded.add(asset);
          let rung = 0;
          gridLines.forEach((line, i) => {
            if (line <= candle.close && i < gridLines.length - 1) rung = i;
          });
          pending.get(asset)!.push({
            side: "buy",
            decidedCandle: timestamp,
            spend: def.orderSizeUsdt!,
            label: "grid-seed",
            gridIndex: rung,
          });
        }
        const lotsAtStart = [...lotsOf(asset)];
        const heldRungs = new Set(
          lotsAtStart.flatMap((l) =>
            l.gridIndex !== undefined ? [l.gridIndex] : [],
          ),
        );
        for (const key of soldAtOpenRungs) {
          if (key.startsWith(`${asset}:`))
            heldRungs.add(Number(key.slice(asset.length + 1)));
        }
        for (const lot of lotsAtStart) {
          if (
            lot.gridIndex === undefined ||
            lot.gridIndex >= gridLines.length - 1
          )
            continue;
          const tp = gridLines[lot.gridIndex + 1]!;
          if (limitFillPrice("sell", tp, candle) !== null) {
            // Seed e rung podem coexistir no mesmo índice (seed-first): a
            // saída deriva do lote de origem para a chave de replay não
            // colidir (quantidades diferentes no mesmo candle).
            const label =
              lot.label === "grid-seed"
                ? `grid-seed:${lot.gridIndex}`
                : `grid:${lot.gridIndex}`;
            sellLimitLot(asset, lot, tp, timestamp, label);
          }
        }
        for (let i = 0; i < gridLines.length - 1; i += 1) {
          if (heldRungs.has(i)) continue;
          if (limitFillPrice("buy", gridLines[i]!, candle) !== null) {
            buyLimit(
              asset,
              gridLines[i]!,
              def.orderSizeUsdt!,
              timestamp,
              `grid:${i}`,
              i,
            );
          }
        }
      } else if (kind === "dca") {
        const lotsAtStart = [...lotsOf(asset)];
        if (lotsAtStart.length > 0) {
          const { vwap } = aggregate(lotsAtStart);
          const filled = new Set(lotsAtStart.map((l) => l.label));
          (def.safetyOrders ?? []).forEach((so, i) => {
            if (filled.has(`so:${i}`)) return;
            // Tolerância só deste cálculo: 100*(1-34%) = 65.99999999999999
            // deve quantizar para 66, não para um tick abaixo.
            const limit = quantizeDown(
              vwap * (1 - so.priceDeviationPct / 100) * (1 + 1e-12),
            );
            if (limit > 0 && limitFillPrice("buy", limit, candle) !== null) {
              buyLimit(
                asset,
                limit,
                def.baseOrderUsdt! * so.sizeMultiplier,
                timestamp,
                `so:${i}`,
              );
            }
          });
        }
      }
    }

    // Fase 3 (close): decisões geram market no próximo candle. SL vence TP.
    for (const asset of assets) {
      const at = candleAt(asset);
      if (at === undefined || warmup) continue;
      const { candle, index: candleIndex } = at;
      const signal = signals.get(asset)!;
      const lots = lotsOf(asset);
      const holding = lots.length > 0;
      const queue = pending.get(asset)!;
      const scheduled = scheduledByAsset.get(asset) ?? [];
      const touchExit = (label: "sl" | "tp"): boolean => {
        if (!holding) return false;
        const { vwap } = aggregate(lots);
        // Tolerância relativa: alvo exato tocado não pode perder por erro de
        // float (100 * 1.1 = 110.00000000000001 > high 110).
        // Tolerância: erro de float absorvido, mas sempre abaixo de um tick
        // (1e-8) — em qualquer escala de preço, um tick curto não dispara.
        const within = (target: number) =>
          Math.min(Math.abs(target) * 1e-12, 4e-9);
        const slTarget = slPct === undefined ? null : vwap * (1 - slPct / 100);
        const tpTarget = tpPct === undefined ? null : vwap * (1 + tpPct / 100);
        const sl =
          slTarget !== null && candle.low <= slTarget + within(slTarget);
        const tp =
          tpTarget !== null && candle.high >= tpTarget - within(tpTarget);
        if (label === "sl" ? sl : tp && !sl) {
          queue.push({
            side: "sell",
            decidedCandle: timestamp,
            label,
            lots: [...lots],
          });
          return true;
        }
        return false;
      };

      if (kind === "signal") {
        if (signal.entry[candleIndex] === true && !holding) {
          queue.push({ side: "buy", decidedCandle: timestamp });
        } else if (signal.exit[candleIndex] === true && holding) {
          queue.push({
            side: "sell",
            decidedCandle: timestamp,
            label: "exit",
            lots: [...lots],
          });
        } else if (holding) {
          touchExit("sl") || touchExit("tp");
        }
      } else if (kind === "dca") {
        if (holding) {
          touchExit("sl") || touchExit("tp");
        } else if (!queue.some((p) => p.side === "buy")) {
          const hasEntry = (def.entry?.conditions?.length ?? 0) > 0;
          const entryOk = hasEntry ? signal.entry[candleIndex] === true : true;
          // Ciclo encerrado neste candle (sell executada no open) não reentra já.
          const justClosed =
            dcaCycleClosedAt.get(asset) === timestamp ||
            scheduled.some((p) => p.side === "sell");
          if (entryOk && !justClosed) {
            queue.push({
              side: "buy",
              decidedCandle: timestamp,
              spend: def.baseOrderUsdt!,
              label: "base",
            });
          }
        }
      } else if (kind === "grid") {
        if (holding && slPct !== undefined) {
          touchExit("sl");
        }
      }
      if (kind === "dca" && scheduled.some((p) => p.side === "sell")) {
        dcaCycleClosedAt.set(asset, timestamp);
      }
    }

    let holdingsValue = 0;
    for (const asset of assets) {
      const { quantity } = aggregate(lotsOf(asset));
      if (quantity > 0) holdingsValue += quantity * (lastClose.get(asset) ?? 0);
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
    if (peak > 0)
      maxDrawdown = Math.max(maxDrawdown, (peak - point.equity) / peak);
  }
  const feesTotal = fills.reduce((sum, fill) => sum + fill.fee, 0);

  return {
    orders,
    fills,
    equityCurve,
    holdings: Object.fromEntries(
      assets
        .map((a) => [a, aggregate(lotsOf(a)).quantity] as const)
        .filter((entry): entry is readonly [string, number] => entry[1] > 0),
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
