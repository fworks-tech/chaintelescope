/**
 * @fileoverview Market-data falso e determinístico para as rotas de
 * paper-trading: universo com BTC e candles horários sintéticos no range.
 */

import type {
  PaperCandle,
  PaperCandleSeries,
  PaperUniverseSnapshot,
} from "@chaintelescope/shared";

export const FAKE_UNIVERSE: PaperUniverseSnapshot = {
  capturedAt: "2026-01-01T00:00:00.000Z",
  rankingSource: "coingecko",
  ranking: [
    {
      rank: 1,
      symbol: "BTC",
      coinGeckoId: "bitcoin",
      marketCapUsd: 1_000_000,
    },
  ],
  assets: [
    {
      rank: 1,
      symbol: "BTC",
      coinGeckoId: "bitcoin",
      krakenPair: "XXBTZUSDT",
    },
  ],
  excluded: [],
};

/** Oscila em volta de 100: acima de 15 compra, abaixo vende (ver rota). */
function priceAt(hour: number): number {
  return hour % 4 === 0 ? 20 : hour % 4 === 2 ? 10 : 15;
}

export function fakePaperMarketData(options: { failCandles?: boolean } = {}) {
  return {
    captureUniverse: async (): Promise<PaperUniverseSnapshot> => FAKE_UNIVERSE,
    fetchCandles: async (
      _universe: PaperUniverseSnapshot,
      symbol: string,
      interval: "1h" | "1d",
      since: Date,
      until: Date,
    ): Promise<PaperCandleSeries> => {
      if (options.failCandles) {
        throw new Error("kraken unavailable (fake)");
      }
      const step = interval === "1h" ? 3_600_000 : 86_400_000;
      const candles: PaperCandle[] = [];
      let hour = 0;
      for (
        let at = since.getTime();
        at + step <= until.getTime() && candles.length < 720;
        at += step, hour += 1
      ) {
        const open = priceAt(hour);
        candles.push({
          timestamp: new Date(at).toISOString(),
          open,
          high: open + 1,
          low: Math.max(0.5, open - 1),
          close: open,
          volume: 1,
        });
      }
      return {
        asset: symbol.toUpperCase(),
        interval,
        candles,
        gaps: [],
        stale: false,
      };
    },
  };
}
