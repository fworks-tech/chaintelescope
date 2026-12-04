import {
  COINGECKO_IDS,
  PAPER_CANDLE_INTERVALS,
  type PaperAsset,
  type PaperCandle,
  type PaperCandleInterval,
  type PaperCandleSeries,
  type PaperUniverseSnapshot,
} from "@chaintelescope/shared";

type FetchLike = typeof fetch;
type RankedCoin = {
  id?: unknown;
  symbol?: unknown;
  market_cap_rank?: unknown;
  market_cap?: unknown;
};
type KrakenPair = { wsname?: unknown; status?: unknown };
type CoinGeckoResponse = readonly RankedCoin[];

const KRAKEN_API = "https://api.kraken.com/0/public";
const CANDLE_LIMIT = 720;
const INTERVAL_SECONDS: Record<PaperCandleInterval, number> = {
  "1h": 3600,
  "1d": 86400,
};
const KRAKEN_SYMBOLS: Record<string, string> = { XBT: "BTC", XDG: "DOGE" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRankedCoins(value: unknown): CoinGeckoResponse {
  if (!Array.isArray(value)) throw new Error("coingecko invalid ranking");
  return value as CoinGeckoResponse;
}

function parseKrakenPairs(value: unknown): Record<string, KrakenPair> {
  if (!isRecord(value) || !isRecord(value.result))
    throw new Error("kraken invalid pairs");
  return value.result as Record<string, KrakenPair>;
}

function canonicalKrakenSymbol(value: string): string {
  const symbol = value.toUpperCase();
  return KRAKEN_SYMBOLS[symbol] ?? symbol;
}

function onlineUsdtPairs(
  pairs: Record<string, KrakenPair>,
): Map<string, string> {
  const result = new Map<string, string>();
  for (const [key, pair] of Object.entries(pairs)) {
    if (pair.status !== "online" || typeof pair.wsname !== "string") continue;
    const [base, quote, extra] = pair.wsname.split("/");
    if (!base || quote !== "USDT" || extra) continue;
    result.set(canonicalKrakenSymbol(base), key);
  }
  return result;
}

function rankedSymbol(coin: RankedCoin): string | undefined {
  if (
    typeof coin.id !== "string" ||
    typeof coin.symbol !== "string" ||
    typeof coin.market_cap_rank !== "number" ||
    !Number.isInteger(coin.market_cap_rank) ||
    coin.market_cap_rank < 1
  )
    return undefined;
  const symbol = coin.symbol.toUpperCase();
  const knownId = COINGECKO_IDS[symbol];
  return knownId !== undefined && knownId === coin.id ? symbol : undefined;
}

function intervalFor(value: string): PaperCandleInterval {
  if (PAPER_CANDLE_INTERVALS.includes(value as PaperCandleInterval))
    return value as PaperCandleInterval;
  throw new Error("unsupported candle interval");
}

function toStrictNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  throw new Error("kraken invalid ohlc row");
}

function parseCandleRow(row: unknown): PaperCandle {
  if (!Array.isArray(row) || row.length < 7)
    throw new Error("kraken invalid ohlc row");
  const timestampMs = toStrictNumber(row[0]) * 1000;
  if (!Number.isFinite(timestampMs) || Math.abs(timestampMs) > 8.64e15)
    throw new Error("kraken invalid ohlc row");
  const candle: PaperCandle = {
    timestamp: new Date(timestampMs).toISOString(),
    open: toStrictNumber(row[1]),
    high: toStrictNumber(row[2]),
    low: toStrictNumber(row[3]),
    close: toStrictNumber(row[4]),
    volume: toStrictNumber(row[6]),
  };
  if (
    ![candle.open, candle.high, candle.low, candle.close, candle.volume].every(
      Number.isFinite,
    )
  )
    throw new Error("kraken invalid ohlc row");
  return candle;
}

function assertValidCandle(
  candle: PaperCandle,
  step: number,
  previous: number | undefined,
): void {
  const values = [
    candle.open,
    candle.high,
    candle.low,
    candle.close,
    candle.volume,
  ];
  if (!values.every(Number.isFinite))
    throw new Error("candle values must be finite");
  if (
    candle.open <= 0 ||
    candle.high <= 0 ||
    candle.low <= 0 ||
    candle.close <= 0 ||
    candle.volume < 0 ||
    candle.low > Math.min(candle.open, candle.close) ||
    candle.high < Math.max(candle.open, candle.close) ||
    candle.low > candle.high
  )
    throw new Error("invalid OHLC values");
  const timestamp = Date.parse(candle.timestamp);
  if (
    !Number.isFinite(timestamp) ||
    new Date(timestamp).toISOString() !== candle.timestamp
  )
    throw new Error("invalid candle timestamp");
  if (timestamp % step !== 0)
    throw new Error("candle timestamp is not interval aligned");
  if (previous !== undefined && timestamp <= previous)
    throw new Error("candles must be ordered");
}

export function validatePaperCandles(
  input: readonly PaperCandle[],
  intervalInput: PaperCandleInterval,
  now = new Date(),
): Pick<PaperCandleSeries, "candles" | "gaps" | "stale"> {
  const interval = intervalFor(intervalInput);
  const step = INTERVAL_SECONDS[interval] * 1000;
  const candles = [...input];
  for (let i = 0; i < candles.length; i++) {
    const previous = i > 0 ? Date.parse(candles[i - 1]!.timestamp) : undefined;
    assertValidCandle(candles[i]!, step, previous);
  }
  const gaps: string[] = [];
  for (let i = 1; i < candles.length; i++) {
    const previous = Date.parse(candles[i - 1]!.timestamp);
    const current = Date.parse(candles[i]!.timestamp);
    for (let missing = previous + step; missing < current; missing += step) {
      gaps.push(new Date(missing).toISOString());
      if (gaps.length > CANDLE_LIMIT)
        throw new Error("candle gap count exceeds provider limit");
    }
  }
  const latest = candles.at(-1);
  return {
    candles,
    gaps,
    stale:
      latest === undefined ||
      now.getTime() - (Date.parse(latest.timestamp) + step) > step,
  };
}

export class KrakenPaperMarketData {
  constructor(
    private readonly fetchImpl: FetchLike = fetch,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async captureUniverse(signal: AbortSignal): Promise<PaperUniverseSnapshot> {
    const rankingUrl = new URL(
      "https://api.coingecko.com/api/v3/coins/markets",
    );
    rankingUrl.searchParams.set("vs_currency", "usd");
    rankingUrl.searchParams.set("order", "market_cap_desc");
    rankingUrl.searchParams.set("per_page", "10");
    rankingUrl.searchParams.set("page", "1");
    rankingUrl.searchParams.set("sparkline", "false");
    const pairsUrl = new URL(`${KRAKEN_API}/AssetPairs`);
    const [rankingResponse, pairsResponse] = await Promise.all([
      this.fetchImpl(rankingUrl, { signal }),
      this.fetchImpl(pairsUrl, { signal }),
    ]);
    if (!rankingResponse.ok)
      throw new Error(`coingecko ranking ${rankingResponse.status}`);
    if (!pairsResponse.ok)
      throw new Error(`kraken asset pairs ${pairsResponse.status}`);
    const [coins, rawPairs] = await Promise.all([
      rankingResponse.json().then(parseRankedCoins),
      pairsResponse.json().then(parseKrakenPairs),
    ]);
    const pairs = onlineUsdtPairs(rawPairs);
    const assets: PaperAsset[] = [];
    const excluded: PaperUniverseSnapshot["excluded"][number][] = [];
    const ranking: PaperUniverseSnapshot["ranking"][number][] = [];
    for (const coin of coins) {
      const rank = coin.market_cap_rank;
      if (
        typeof rank !== "number" ||
        !Number.isInteger(rank) ||
        rank < 1 ||
        rank > 10
      )
        continue;
      const symbol = rankedSymbol(coin);
      if (typeof coin.symbol === "string" && typeof coin.id === "string") {
        ranking.push({
          rank,
          symbol: coin.symbol.toUpperCase(),
          coinGeckoId: coin.id,
          marketCapUsd:
            typeof coin.market_cap === "number" &&
            Number.isFinite(coin.market_cap)
              ? coin.market_cap
              : null,
        });
      }
      if (!symbol) {
        if (typeof coin.symbol === "string")
          excluded.push({
            rank,
            symbol: coin.symbol.toUpperCase(),
            reason: "unmapped_asset",
          });
        continue;
      }
      if (symbol === "USDT") {
        excluded.push({ rank, symbol, reason: "quote_asset" });
        continue;
      }
      const krakenPair = pairs.get(symbol);
      if (!krakenPair) {
        excluded.push({ rank, symbol, reason: "no_usdt_pair" });
        continue;
      }
      assets.push({ rank, symbol, coinGeckoId: coin.id as string, krakenPair });
    }
    return {
      capturedAt: this.now().toISOString(),
      rankingSource: "coingecko",
      ranking,
      assets,
      excluded,
    };
  }

  async fetchCandles(
    universe: PaperUniverseSnapshot,
    symbolInput: string,
    intervalInput: PaperCandleInterval,
    since: Date,
    until: Date,
    signal: AbortSignal,
  ): Promise<PaperCandleSeries> {
    const symbol = symbolInput.toUpperCase();
    const asset = universe.assets.find((entry) => entry.symbol === symbol);
    if (!asset) throw new Error("asset is not in the captured universe");
    const interval = intervalFor(intervalInput);
    if (
      !Number.isFinite(since.getTime()) ||
      !Number.isFinite(until.getTime()) ||
      since >= until ||
      until.getTime() - since.getTime() >
        CANDLE_LIMIT * INTERVAL_SECONDS[interval] * 1000
    )
      throw new Error("invalid candle range");
    if (signal.aborted) throw signal.reason ?? new Error("aborted");
    const url = new URL(`${KRAKEN_API}/OHLC`);
    url.searchParams.set("pair", asset.krakenPair);
    url.searchParams.set("interval", String(INTERVAL_SECONDS[interval] / 60));
    url.searchParams.set("since", String(Math.floor(since.getTime() / 1000)));
    const response = await this.fetchImpl(url, { signal });
    if (!response.ok) throw new Error(`kraken ohlc ${response.status}`);
    const body: unknown = await response.json();
    if (!isRecord(body) || !isRecord(body.result))
      throw new Error("kraken invalid ohlc");
    const result = body.result as Record<string, unknown>;
    const exactRows = result[asset.krakenPair];
    let rows: unknown = exactRows;
    if (rows === undefined) {
      const arrays = Object.values(result).filter(Array.isArray);
      if (arrays.length !== 1) throw new Error("kraken ambiguous ohlc rows");
      rows = arrays[0];
    }
    if (!Array.isArray(rows)) throw new Error("kraken missing ohlc rows");
    if (rows.length === 0) throw new Error("kraken missing ohlc rows");
    const step = INTERVAL_SECONDS[interval] * 1000;
    const nowMs = this.now().getTime();
    // Kraken's `last` is the poll cursor for new committed data: rows at or
    // past it were still forming when sampled, even if the local clock has
    // since crossed the interval boundary.
    const lastUpdate = result.last;
    const formingSince =
      typeof lastUpdate === "number" && Number.isFinite(lastUpdate)
        ? lastUpdate * 1000
        : undefined;
    const cutoff =
      formingSince === undefined ? nowMs : Math.min(nowMs, formingSince);
    const candles = rows
      .map(parseCandleRow)
      .filter((candle) => {
        const time = Date.parse(candle.timestamp);
        return (
          time >= since.getTime() &&
          time + step <= until.getTime() &&
          time + step <= cutoff &&
          (formingSince === undefined || time < formingSince)
        );
      })
      .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    if (candles.length === 0)
      throw new Error("kraken no closed candles in range");
    const validated = validatePaperCandles(candles, interval, this.now());
    // Expected coverage follows the wall clock: a slot Kraken sampled while
    // still forming is excluded above but still reported as a gap here.
    const horizon = Math.min(until.getTime(), Math.floor(nowMs / step) * step);
    const firstExpected = Math.ceil(since.getTime() / step) * step;
    const have = new Set(candles.map((candle) => Date.parse(candle.timestamp)));
    const boundaryGaps: string[] = [];
    for (
      let missing = firstExpected;
      missing < Date.parse(candles[0]!.timestamp);
      missing += step
    )
      if (!have.has(missing))
        boundaryGaps.push(new Date(missing).toISOString());
    for (
      let missing = Date.parse(candles[candles.length - 1]!.timestamp) + step;
      missing + step <= horizon;
      missing += step
    )
      if (!have.has(missing))
        boundaryGaps.push(new Date(missing).toISOString());
    const gaps = [...boundaryGaps, ...validated.gaps].sort();
    // Any missing closed slot in the requested range means the series does
    // not cover the request: report it as stale alongside the explicit gaps.
    const stale = validated.stale || gaps.length > 0;
    return { asset: symbol, interval, candles: validated.candles, gaps, stale };
  }
}
