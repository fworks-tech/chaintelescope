/**
 * @fileoverview Guard do live (#219): nenhuma fonte do paper-trading chama
 * endpoint privado/de trading nem carrega credencial de exchange. O único
 * HTTP permitido é o market-data público read-only (Kraken OHLC/AssetPairs
 * e ranking CoinGecko), sempre via GET sem chave.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (relative: string): string =>
  readFileSync(new URL(relative, import.meta.url), "utf8");

const SOURCES = [
  "../src/paper-trading/live.ts",
  "../src/paper-trading/backtest.ts",
  "../src/paper-trading/market-data.ts",
  "../src/routes/paper.ts",
];

describe("paper-trading safety guard", () => {
  it("contains no private or trading endpoint", () => {
    for (const source of SOURCES) {
      const text = read(source);
      expect(text, source).not.toMatch(/\/0\/private/i);
      expect(text, source).not.toMatch(
        /api\.kraken\.com[^"'\s]*\/(?:AddOrder|CancelOrder)/i,
      );
      expect(text, source).not.toMatch(
        /(?:x-api-key|api-secret|apisign|private[_-]?key|seed[_-]?phrase)/i,
      );
    }
  });

  it("only fetches public read-only market data without credentials or methods", () => {
    const marketData = read("../src/paper-trading/market-data.ts");
    const urls = [...marketData.matchAll(/https:\/\/[^"'`\s]+/g)].map(
      (match) => match[0],
    );
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(
        url.startsWith("https://api.kraken.com/0/public") ||
          url.startsWith("https://api.coingecko.com/api/v3/coins/markets"),
        url,
      ).toBe(true);
    }
    expect(marketData).not.toMatch(/method\s*:/);
    expect(marketData).not.toMatch(/headers\s*:/);

    const runner = read("../src/paper-trading/live.ts");
    expect(runner).not.toMatch(/https?:\/\//);
    expect(runner).toMatch(/marketData\.fetchCandles\(/);
  });
});
