/**
 * @fileoverview Camada de consulta tipada contra PostgreSQL real.
 * Sem `DATABASE_URL` a suíte é pulada — nunca falha silenciosamente.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { migrate } from "../src/db/migrate.js";
import { AssetsRepo } from "../src/db/repos/assets.js";
import { NewsRepo, type NewsFilter } from "../src/db/repos/news.js";
import { ScansRepo } from "../src/db/repos/scans.js";
import { SnapshotsRepo } from "../src/db/repos/snapshots.js";
import { withTx } from "../src/db/tx.js";
import { ingestNewsItem } from "../src/ingest/news.js";
import { ingestSnapshot } from "../src/ingest/snapshot.js";
import { makeDb } from "./helpers/db.js";

const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("typed query layer", () => {
  const handle = makeDb(DATABASE_URL ?? "");
  const scans = new ScansRepo(handle.db);
  const news = new NewsRepo(handle.db);
  const listNews = (filter: NewsFilter) =>
    news.list(filter, new Date("2026-11-24T12:00:00.000Z"));
  const assets = new AssetsRepo(handle.db);

  beforeAll(async () => {
    await migrate(handle.pool, "up");
  });

  beforeEach(async () => {
    await handle.pool.query(
      `TRUNCATE users, refresh_tokens, scans, scan_artifacts, scan_matches,
       blocklist_hashes, news_items, snapshots RESTART IDENTITY CASCADE`,
    );
    handle.resetStatementCount();
  });

  afterAll(async () => {
    await handle.destroy();
  });

  test("withTx commits on success and rolls back on throw", async () => {
    await withTx(handle.db, async (tx) => {
      await new ScansRepo(tx).create({ kind: "feed" });
    });
    expect(await scans.list()).toHaveLength(1);

    await expect(
      withTx(handle.db, async (tx) => {
        await new ScansRepo(tx).create({ kind: "upload" });
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    // A linha da transação abortada não existe, e a conexão voltou ao pool.
    expect(await scans.list()).toHaveLength(1);
    expect(handle.pool.idleCount).toBe(handle.pool.totalCount);
  });

  test("byIds batches 300 ids into 3 statements", async () => {
    const ids = Array.from({ length: 300 }, () => randomUUID());
    handle.resetStatementCount();

    const rows = await scans.byIds(ids);

    expect(rows).toHaveLength(0);
    expect(handle.statements()).toBe(3);
  });

  test("ingestNewsItem persists once and dedupes the second call", async () => {
    const item = {
      title: "Hash identity is the point",
      url: "https://example.com/repos-dedupe",
      publishedAt: "2026-11-05T00:00:00.000Z",
    };

    const first = await ingestNewsItem(item, news);
    const second = await ingestNewsItem(item, news);

    expect(first).toHaveProperty("created");
    expect(second).toEqual({ deduped: true });
  });

  test("news list filters by watchlist, orders by recency, honors limit", async () => {
    await ingestNewsItem(
      {
        title: "ETF flows rebound",
        url: "https://example.com/etf",
        source: "https://www.sec.gov/news/pressreleases.rss",
        tags: ["BTC"],
        publishedAt: "2026-10-26T12:00:00.000Z",
      },
      news,
    );
    await ingestNewsItem(
      {
        title: "Layer-1 activity rotates",
        url: "https://example.com/l1",
        source: "https://www.sec.gov/news/pressreleases.rss",
        tags: ["SOL"],
        publishedAt: "2026-10-27T12:00:00.000Z",
      },
      news,
    );
    await ingestNewsItem(
      {
        title: "Local weather",
        url: "https://example.com/weather",
        source: "https://www.sec.gov/news/pressreleases.rss",
        tags: [],
        publishedAt: "2026-10-28T12:00:00.000Z",
      },
      news,
    );

    const all = await listNews({ assets: [], limit: 10 });
    expect(all.map((row) => row.title)).toEqual([
      "Local weather",
      "Layer-1 activity rotates",
      "ETF flows rebound",
    ]);

    expect(
      await listNews({ assets: ["BTC"], limit: 10 }),
    ).toHaveLength(1);
    expect(
      (await listNews({ assets: ["sol"], limit: 10 }))[0]?.title,
    ).toBe("Layer-1 activity rotates");
    // Sem match, espelha o fallback Python (`filtered or items`): últimas de tudo.
    expect(
      (await listNews({ assets: ["MISSING"], limit: 10 })).map(
        (row) => row.title,
      ),
    ).toEqual(["Local weather", "Layer-1 activity rotates", "ETF flows rebound"]);
    expect(
      await listNews({ assets: [], limit: 2 }),
    ).toHaveLength(2);
  });

  test("news list hides sources without approved rights", async () => {
    await ingestNewsItem(
      {
        title: "Unapproved source",
        url: "https://example.com/unapproved",
        source: "https://cointelegraph.com/rss",
        tags: ["BTC"],
        publishedAt: "2026-10-30T12:00:00.000Z",
      },
      news,
    );

    expect(await listNews({ assets: [], limit: 10 })).toEqual([]);
  });

  test("news list matches title substrings and escapes LIKE wildcards", async () => {
    await ingestNewsItem(
      {
        title: "100% rally on ETF flows",
        url: "https://example.com/rally",
        source: "https://www.sec.gov/news/pressreleases.rss",
        tags: [],
        publishedAt: "2026-10-29T12:00:00.000Z",
      },
      news,
    );

    // Substring in the title matches even with no tag hit.
    expect(
      await listNews({ assets: ["rally"], limit: 10 }),
    ).toHaveLength(1);
    // A literal % never acts as a wildcard.
    expect(
      await listNews({ assets: ["100%"], limit: 10 }),
    ).toHaveLength(1);
    expect(
      await listNews({ assets: ["100"], limit: 10 }),
    ).toHaveLength(1);
  });

  test("news list on an empty table returns no rows", async () => {
    expect(await listNews({ assets: [], limit: 10 })).toEqual([]);
    expect(await listNews({ assets: ["BTC"], limit: 10 })).toEqual([]);
  });

  test("claimBatch hands each pending scan to exactly one caller", async () => {
    await scans.create({ kind: "feed" });
    await scans.create({ kind: "upload" });
    await scans.create({ kind: "snapshot" });

    const first = await scans.claimBatch(2);
    expect(first).toHaveLength(2);
    expect(first.every((scan) => scan.status === "running")).toBe(true);
    expect(first.every((scan) => scan.started_at !== null)).toBe(true);

    expect(await scans.list({ status: "pending" })).toHaveLength(1);
    expect(await scans.claimBatch(2)).toHaveLength(1);
    expect(await scans.claimBatch(2)).toHaveLength(0);
  });

  test("transition only applies from the expected state", async () => {
    const scan = await scans.create({ kind: "upload" });
    const hash = "a".repeat(64);
    await scans.claimBatch(1);

    const completed = await scans.transition(scan.id, "running", "completed", {
      contentHash: hash,
    });
    expect(completed).toMatchObject({
      id: scan.id,
      status: "completed",
      content_hash: hash,
    });
    expect(completed?.finished_at).toBeInstanceOf(Date);

    expect(
      await scans.transition(scan.id, "running", "failed", {
        failureReason: "late",
      }),
    ).toBeUndefined();
  });

  test("requeueing a failed scan clears its terminal fields", async () => {
    const scan = await scans.create({ kind: "upload" });

    await scans.claimBatch(1);
    const failed = await scans.transition(scan.id, "running", "failed", {
      failureReason: "collector timed out",
    });
    expect(failed).toMatchObject({
      status: "failed",
      failure_reason: "collector timed out",
    });

    const requeued = await scans.transition(scan.id, "failed", "pending");
    expect(requeued).toMatchObject({
      status: "pending",
      finished_at: null,
      started_at: null,
      content_hash: null,
      failure_reason: null,
    });

    // E o banco aceita o próximo claim normalmente.
    expect(await scans.claimBatch(1)).toHaveLength(1);
  });

  test("list paginates past rows that share a created_at", async () => {
    const at = "2026-01-01T00:00:00.000Z";
    await handle.pool.query(
      `INSERT INTO scans (kind, created_at) VALUES ('feed', $1), ('upload', $1)`,
      [at],
    );

    const first = await scans.list({ limit: 1 });
    expect(first).toHaveLength(1);
    const head = first[0]!;

    const second = await scans.list({
      limit: 1,
      cursor: { createdAt: at, id: head.id },
    });
    expect(second).toHaveLength(1);
    const tail = second[0]!;

    expect(new Set([head.id, tail.id]).size).toBe(2);
    expect(
      await scans.list({ limit: 1, cursor: { createdAt: at, id: tail.id } }),
    ).toHaveLength(0);
  });

  test("list rejects a cursor that is not a valid instant", async () => {
    await expect(
      scans.list({ cursor: { createdAt: "not-a-date", id: randomUUID() } }),
    ).rejects.toThrow(RangeError);
  });

  test("ingestSnapshot dedupes and reads payload back as parsed JSONB", async () => {
    const snapshots = new SnapshotsRepo(handle.db);
    const candidate = {
      watchlist: ["ETH/USD", "BTC/USD"],
      window: "1h",
      timestamp: 1_760_000_000_000,
      metrics: { volume: 12.5, vwap: 101.25 },
    };

    expect(await ingestSnapshot(candidate, snapshots)).toHaveProperty("created");
    expect(await ingestSnapshot(candidate, snapshots)).toEqual({ deduped: true });

    const row = await handle.db
      .selectFrom("snapshots")
      .select("payload")
      .executeTakeFirstOrThrow();

    // `snapshots.payload` é JSONB: o pg devolve objeto, nunca string.
    expect(row.payload).toBeTypeOf("object");
    expect(row.payload).toMatchObject({ window: "1h" });
  });

  test("assets are queryable straight from the seed", async () => {
    expect(await assets.list()).toHaveLength(100);
    expect((await assets.bySymbol("BTC"))?.coingecko_id).toBe("bitcoin");
    expect(await assets.bySymbol("NOPE")).toBeUndefined();
  });
});
