import { describe, expect, it, vi } from "vitest";
import {
  KrakenPaperMarketData,
  validatePaperCandles,
} from "../src/paper-trading/market-data.js";

const now = new Date("2026-12-04T12:00:00.000Z");
const signal = new AbortController().signal;

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe("validatePaperCandles", () => {
  it("keeps candles ordered and reports missing intervals without filling them", () => {
    const result = validatePaperCandles(
      [
        {
          timestamp: "2026-12-04T09:00:00.000Z",
          open: 10,
          high: 12,
          low: 9,
          close: 11,
          volume: 5,
        },
        {
          timestamp: "2026-12-04T11:00:00.000Z",
          open: 11,
          high: 13,
          low: 10,
          close: 12,
          volume: 7,
        },
      ],
      "1h",
      now,
    );

    expect(result.candles).toHaveLength(2);
    expect(result.gaps).toEqual(["2026-12-04T10:00:00.000Z"]);
    expect(result.stale).toBe(false);
  });

  it("rejects malformed, unordered, and non-finite candles", () => {
    expect(() =>
      validatePaperCandles(
        [
          {
            timestamp: "2026-12-04T11:00:00.000Z",
            open: 10,
            high: 9,
            low: 8,
            close: 10,
            volume: 1,
          },
        ],
        "1h",
        now,
      ),
    ).toThrow("invalid OHLC");

    expect(() =>
      validatePaperCandles(
        [
          {
            timestamp: "2026-12-04T11:00:00.000Z",
            open: Number.NaN,
            high: 12,
            low: 9,
            close: 11,
            volume: 1,
          },
        ],
        "1h",
        now,
      ),
    ).toThrow("finite");

    expect(() =>
      validatePaperCandles(
        [
          {
            timestamp: "2026-12-04T11:00:00.000Z",
            open: 10,
            high: 12,
            low: 9,
            close: 11,
            volume: 1,
          },
          {
            timestamp: "2026-12-04T10:00:00.000Z",
            open: 11,
            high: 12,
            low: 10,
            close: 11,
            volume: 1,
          },
        ],
        "1h",
        now,
      ),
    ).toThrow("ordered");
  });

  it("marks data stale when the latest closed candle is over one interval old", () => {
    const result = validatePaperCandles(
      [
        {
          timestamp: "2026-12-04T09:00:00.000Z",
          open: 10,
          high: 12,
          low: 9,
          close: 11,
          volume: 5,
        },
      ],
      "1h",
      now,
    );

    expect(result.stale).toBe(true);
  });
});

describe("KrakenPaperMarketData", () => {
  it("snapshots the ranked top ten after USDT and unavailable pairs are excluded", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        response([
          { id: "bitcoin", symbol: "btc", market_cap_rank: 1 },
          { id: "ethereum", symbol: "eth", market_cap_rank: 2 },
          { id: "tether", symbol: "usdt", market_cap_rank: 3 },
          { id: "wrapped-bitcoin", symbol: "wbtc", market_cap_rank: 4 },
          { id: "chainlink", symbol: "link", market_cap_rank: 5 },
          { id: "unknown", symbol: "unknown", market_cap_rank: 6 },
        ]),
      )
      .mockResolvedValueOnce(
        response({
          result: {
            XBTUSDT: { wsname: "XBT/USDT", status: "online" },
            LINKUSDT: { wsname: "LINK/USDT", status: "online" },
          },
        }),
      );
    const market = new KrakenPaperMarketData(fetchImpl, () => now);

    const snapshot = await market.captureUniverse(signal);

    expect(snapshot.assets).toEqual([
      { rank: 1, symbol: "BTC", coinGeckoId: "bitcoin", krakenPair: "XBTUSDT" },
      {
        rank: 5,
        symbol: "LINK",
        coinGeckoId: "chainlink",
        krakenPair: "LINKUSDT",
      },
    ]);
    expect(snapshot.excluded).toEqual([
      { rank: 2, symbol: "ETH", reason: "no_usdt_pair" },
      { rank: 3, symbol: "USDT", reason: "quote_asset" },
      { rank: 4, symbol: "WBTC", reason: "unmapped_asset" },
      { rank: 6, symbol: "UNKNOWN", reason: "unmapped_asset" },
    ]);
    expect(snapshot.capturedAt).toBe(now.toISOString());
    expect(snapshot.ranking).toEqual([
      {
        rank: 1,
        symbol: "BTC",
        coinGeckoId: "bitcoin",
        marketCapUsd: null,
      },
      {
        rank: 2,
        symbol: "ETH",
        coinGeckoId: "ethereum",
        marketCapUsd: null,
      },
      {
        rank: 3,
        symbol: "USDT",
        coinGeckoId: "tether",
        marketCapUsd: null,
      },
      {
        rank: 4,
        symbol: "WBTC",
        coinGeckoId: "wrapped-bitcoin",
        marketCapUsd: null,
      },
      {
        rank: 5,
        symbol: "LINK",
        coinGeckoId: "chainlink",
        marketCapUsd: null,
      },
      {
        rank: 6,
        symbol: "UNKNOWN",
        coinGeckoId: "unknown",
        marketCapUsd: null,
      },
    ]);
  });

  it("parses Kraken OHLC rows, excludes the open candle, and propagates aborts", async () => {
    const fetchImpl = vi.fn(async () =>
      response({
        result: {
          XXBTZUSDT: [
            [1796374800, "10", "12", "9", "11", "10.5", "5", 3],
            [1796378400, "11", "13", "10", "12", "11.5", "7", 4],
          ],
          last: 1796382000,
        },
      }),
    );
    const market = new KrakenPaperMarketData(
      fetchImpl,
      () => new Date("2026-12-04T10:30:00.000Z"),
    );
    const universe = {
      capturedAt: now.toISOString(),
      rankingSource: "coingecko" as const,
      assets: [
        {
          rank: 1,
          symbol: "BTC",
          coinGeckoId: "bitcoin",
          krakenPair: "XBTUSDT",
        },
      ],
      excluded: [],
    };

    const result = await market.fetchCandles(
      universe,
      "BTC",
      "1h",
      new Date("2026-12-04T09:00:00.000Z"),
      now,
      signal,
    );

    expect(result.candles).toHaveLength(1);
    expect(result.candles[0]).toEqual({
      timestamp: "2026-12-04T09:00:00.000Z",
      open: 10,
      high: 12,
      low: 9,
      close: 11,
      volume: 5,
    });

    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    await expect(
      market.fetchCandles(
        universe,
        "BTC",
        "1h",
        new Date("2026-12-04T09:00:00.000Z"),
        now,
        controller.signal,
      ),
    ).rejects.toThrow("cancelled");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("rejects corrupt rows instead of reporting them as gaps", async () => {
    const fetchImpl = vi.fn(async () =>
      response({
        result: {
          XBTUSDT: [
            [1796374800, "10", "12", "9", "11", "10.5", "5", 3],
            ["bad", null],
          ],
          last: 1796382000,
        },
      }),
    );
    const market = new KrakenPaperMarketData(fetchImpl, () => now);
    const universe = {
      capturedAt: now.toISOString(),
      rankingSource: "coingecko" as const,
      assets: [
        {
          rank: 1,
          symbol: "BTC",
          coinGeckoId: "bitcoin",
          krakenPair: "XBTUSDT",
        },
      ],
      excluded: [],
    };

    await expect(
      market.fetchCandles(
        universe,
        "BTC",
        "1h",
        new Date("2026-12-04T09:00:00.000Z"),
        now,
        signal,
      ),
    ).rejects.toThrow("kraken invalid ohlc row");
  });

  it("rejects ambiguous venue responses instead of guessing the pair", async () => {
    const fetchImpl = vi.fn(async () =>
      response({
        result: {
          XBTUSDT: [[1796374800, "10", "12", "9", "11", "10.5", "5", 3]],
          OTHERUSDT: [[1796374800, "1", "2", "0.5", "1.5", "1.2", "9", 1]],
          last: 1796382000,
        },
      }),
    );
    const market = new KrakenPaperMarketData(fetchImpl, () => now);
    const universe = {
      capturedAt: now.toISOString(),
      rankingSource: "coingecko" as const,
      assets: [
        {
          rank: 1,
          symbol: "BTC",
          coinGeckoId: "bitcoin",
          krakenPair: "MISSINGUSDT",
        },
      ],
      excluded: [],
    };

    await expect(
      market.fetchCandles(
        universe,
        "BTC",
        "1h",
        new Date("2026-12-04T09:00:00.000Z"),
        now,
        signal,
      ),
    ).rejects.toThrow("kraken ambiguous ohlc rows");
  });

  it("throws when no closed candles exist in range instead of resolving empty", async () => {
    const fetchImpl = vi.fn(async () =>
      response({
        result: {
          XBTUSDT: [[1796378400, "11", "13", "10", "12", "11.5", "7", 4]],
          last: 1796382000,
        },
      }),
    );
    const market = new KrakenPaperMarketData(
      fetchImpl,
      () => new Date("2026-12-04T09:30:00.000Z"),
    );
    const universe = {
      capturedAt: now.toISOString(),
      rankingSource: "coingecko" as const,
      assets: [
        {
          rank: 1,
          symbol: "BTC",
          coinGeckoId: "bitcoin",
          krakenPair: "XBTUSDT",
        },
      ],
      excluded: [],
    };

    await expect(
      market.fetchCandles(
        universe,
        "BTC",
        "1h",
        new Date("2026-12-04T09:00:00.000Z"),
        new Date("2026-12-04T09:30:00.000Z"),
        signal,
      ),
    ).rejects.toThrow("kraken no closed candles in range");
  });

  it("rejects null volume instead of reading it as zero", async () => {
    const fetchImpl = vi.fn(async () =>
      response({
        result: {
          XBTUSDT: [[1796374800, "10", "12", "9", "11", "10.5", null, 3]],
          last: 1796382000,
        },
      }),
    );
    const market = new KrakenPaperMarketData(fetchImpl, () => now);
    const universe = {
      capturedAt: now.toISOString(),
      rankingSource: "coingecko" as const,
      assets: [
        {
          rank: 1,
          symbol: "BTC",
          coinGeckoId: "bitcoin",
          krakenPair: "XBTUSDT",
        },
      ],
      excluded: [],
    };

    await expect(
      market.fetchCandles(
        universe,
        "BTC",
        "1h",
        new Date("2026-12-04T09:00:00.000Z"),
        now,
        signal,
      ),
    ).rejects.toThrow("kraken invalid ohlc row");
  });

  it("reports requested but missing boundary candles as gaps and stale", async () => {
    const fetchImpl = vi.fn(async () =>
      response({
        result: {
          XBTUSDT: [
            [1796378400, "11", "13", "10", "12", "11.5", "7", 4],
            [1796382000, "12", "14", "11", "13", "12.5", "8", 5],
          ],
          last: 1796389200,
        },
      }),
    );
    const market = new KrakenPaperMarketData(fetchImpl, () => now);
    const universe = {
      capturedAt: now.toISOString(),
      rankingSource: "coingecko" as const,
      assets: [
        {
          rank: 1,
          symbol: "BTC",
          coinGeckoId: "bitcoin",
          krakenPair: "XBTUSDT",
        },
      ],
      excluded: [],
    };

    const result = await market.fetchCandles(
      universe,
      "BTC",
      "1h",
      new Date("2026-12-04T09:00:00.000Z"),
      now,
      signal,
    );

    expect(result.candles).toHaveLength(2);
    expect(result.gaps).toEqual(["2026-12-04T09:00:00.000Z"]);
    expect(result.stale).toBe(true);
  });

  it("does not mark a current feed stale", () => {
    const result = validatePaperCandles(
      [
        {
          timestamp: "2026-12-04T11:00:00.000Z",
          open: 11,
          high: 13,
          low: 10,
          close: 12,
          volume: 7,
        },
      ],
      "1h",
      now,
    );

    expect(result.stale).toBe(false);
  });

  it("marks internal gaps stale even when the latest candle is fresh", async () => {
    const at = (iso: string): number => Date.parse(iso) / 1000;
    const fetchImpl = vi.fn(async () =>
      response({
        result: {
          XBTUSDT: [
            [
              at("2026-12-04T09:00:00.000Z"),
              "10",
              "12",
              "9",
              "11",
              "10.5",
              "5",
              3,
            ],
            [
              at("2026-12-04T11:00:00.000Z"),
              "12",
              "14",
              "11",
              "13",
              "12.5",
              "8",
              5,
            ],
          ],
          last: at("2026-12-04T11:00:00.000Z"),
        },
      }),
    );
    const market = new KrakenPaperMarketData(
      fetchImpl,
      () => new Date("2026-12-04T12:00:30.000Z"),
    );
    const universe = {
      capturedAt: now.toISOString(),
      rankingSource: "coingecko" as const,
      assets: [
        {
          rank: 1,
          symbol: "BTC",
          coinGeckoId: "bitcoin",
          krakenPair: "XBTUSDT",
        },
      ],
      excluded: [],
    };

    const result = await market.fetchCandles(
      universe,
      "BTC",
      "1h",
      new Date("2026-12-04T09:00:00.000Z"),
      new Date("2026-12-04T12:00:00.000Z"),
      signal,
    );

    expect(result.candles).toHaveLength(2);
    expect(result.gaps).toEqual(["2026-12-04T10:00:00.000Z"]);
    expect(result.stale).toBe(true);
  });

  it("excludes the still-forming row using kraken last even after the boundary", async () => {
    const at = (iso: string): number => Date.parse(iso) / 1000;
    const fetchImpl = vi.fn(async () =>
      response({
        result: {
          XBTUSDT: [
            [
              at("2026-12-04T09:00:00.000Z"),
              "10",
              "12",
              "9",
              "11",
              "10.5",
              "5",
              3,
            ],
            [
              at("2026-12-04T10:00:00.000Z"),
              "11",
              "13",
              "10",
              "12",
              "11.5",
              "7",
              4,
            ],
            [
              at("2026-12-04T11:00:00.000Z"),
              "12",
              "14",
              "11",
              "13",
              "12.5",
              "8",
              5,
            ],
          ],
          last: at("2026-12-04T10:00:00.000Z"),
        },
      }),
    );
    // Sampled while 11:00 was still forming, processed after it closed.
    const market = new KrakenPaperMarketData(
      fetchImpl,
      () => new Date("2026-12-04T12:00:01.000Z"),
    );
    const universe = {
      capturedAt: now.toISOString(),
      rankingSource: "coingecko" as const,
      assets: [
        {
          rank: 1,
          symbol: "BTC",
          coinGeckoId: "bitcoin",
          krakenPair: "XBTUSDT",
        },
      ],
      excluded: [],
    };

    const result = await market.fetchCandles(
      universe,
      "BTC",
      "1h",
      new Date("2026-12-04T09:00:00.000Z"),
      new Date("2026-12-04T12:00:01.000Z"),
      signal,
    );

    expect(result.candles.map((candle) => candle.timestamp)).toEqual([
      "2026-12-04T09:00:00.000Z",
      "2026-12-04T10:00:00.000Z",
    ]);
    expect(result.gaps).toEqual(["2026-12-04T11:00:00.000Z"]);
    expect(result.stale).toBe(true);
  });

  it("surfaces provider rate limits instead of fabricating candles", async () => {
    const fetchImpl = vi.fn(async () => response({}, 429));
    const market = new KrakenPaperMarketData(fetchImpl, () => now);
    const universe = {
      capturedAt: now.toISOString(),
      rankingSource: "coingecko" as const,
      assets: [
        {
          rank: 1,
          symbol: "BTC",
          coinGeckoId: "bitcoin",
          krakenPair: "XBTUSDT",
        },
      ],
      excluded: [],
    };

    await expect(
      market.fetchCandles(
        universe,
        "BTC",
        "1h",
        new Date("2026-12-04T09:00:00.000Z"),
        now,
        signal,
      ),
    ).rejects.toThrow("kraken ohlc 429");
  });
});
