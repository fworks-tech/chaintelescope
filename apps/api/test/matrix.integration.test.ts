/**
 * @fileoverview Matriz de contrato: para cada rota, os status esperados em
 * anônimo/user/admin/payload inválido/recurso ausente/conflito. A cobertura é
 * verificada contra `server.table()`, não a olho.
 */

import { randomUUID } from "node:crypto";
import type { Server } from "@hapi/hapi";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { signAccessToken } from "../src/auth/tokens.js";
import { AuthRepo } from "../src/db/repos/auth.js";
import { migrate } from "../src/db/migrate.js";
import { ScansRepo } from "../src/db/repos/scans.js";
import { MockMarketProvider } from "../src/market/index.js";
import { fakePaperMarketData } from "./helpers/paper-market.js";
import { makeDb } from "./helpers/db.js";

const DATABASE_URL = process.env.DATABASE_URL;
process.env["DATABASE_URL"] ??= DATABASE_URL;
process.env["ARGON2_PEPPER"] ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const JWT_SECRET =
  process.env["JWT_ACCESS_SECRET"] ??
  "test-only-access-secret-0123456789abcdef";
process.env["JWT_ACCESS_SECRET"] = JWT_SECRET;

const { buildServer } = await import("../src/server.js");

type Scenario =
  | "anonymous"
  | "user"
  | "admin"
  | "invalidPayload"
  | "missingResource"
  | "conflict";

interface RequestSpec {
  readonly method: string;
  readonly url: string;
  readonly payload?: unknown;
  readonly headers?: Record<string, string>;
}

interface MatrixRow {
  readonly method: string;
  readonly route: string;
  readonly expected: Partial<Record<Scenario, number>>;
  readonly request: Partial<Record<Scenario, () => RequestSpec>>;
}

interface Context {
  readonly server: Server;
  readonly userToken: string;
  readonly adminToken: string;
  readonly missingId: string;
  readonly cancelId: string;
  readonly deleteId: string;
  readonly refreshCookie: string;
  readonly logoutCookie: string;
  readonly paperStrategyId: string;
  readonly paperVersionId: string;
  readonly paperBacktestId: string;
  readonly paperLiveId: string;
  readonly paperDeleteStrategyId: string;
}

const userAuth = (ctx: Context): Record<string, string> => ({
  authorization: `Bearer ${ctx.userToken}`,
});
const adminAuth = (ctx: Context): Record<string, string> => ({
  authorization: `Bearer ${ctx.adminToken}`,
});
const uuid = (): string => randomUUID();
const MATRIX_PASSWORD = "matrix password 123";

function cookieToken(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers["set-cookie"];
  const header = Array.isArray(raw) ? String(raw[0]) : String(raw);
  return header.split(";")[0]!.replace("refresh_token=", "");
}

describe.skipIf(!DATABASE_URL)("route status matrix", () => {
  const handle = makeDb(DATABASE_URL ?? "");
  const scans = new ScansRepo(handle.db);
  const users = new AuthRepo(handle.db);
  const ctx = { missingId: uuid() } as Context;
  let matrix: MatrixRow[];

  beforeAll(async () => {
    await migrate(handle.pool, "up");
    await handle.pool.query(
      "TRUNCATE users, refresh_tokens, scans, scan_artifacts, scan_matches, newsletter_subscriptions, news_items RESTART IDENTITY CASCADE",
    );

    ctx.server = await buildServer(undefined, {
      rateLimit: { enabled: false },
      // Sem poller do live: a matrix é contrato de status e as linhas
      // pause/resume/stop não podem depender de tick assíncrono removendo o
      // run de `running` entre elas. O runner tem suíte dedicada.
      paper: { marketData: fakePaperMarketData(), live: { enabled: false } },
      market: {
        providers: [
          new MockMarketProvider({
            now: () => new Date("2026-01-30T00:00:00.000Z"),
          }),
        ],
      },
    });
    await ctx.server.initialize();

    const register = (email: string) =>
      ctx.server.inject({
        method: "POST",
        url: "/auth/register",
        payload: { email, password: MATRIX_PASSWORD },
      });

    await register("matrix-user@example.com");
    await register("matrix-admin@example.com");
    await handle.pool.query(
      "UPDATE users SET role = 'admin' WHERE email = $1",
      ["matrix-admin@example.com"],
    );

    const user = await users.userByEmail("matrix-user@example.com");
    const admin = await users.userByEmail("matrix-admin@example.com");
    (ctx as { userToken: string }).userToken = signAccessToken(
      user!.id,
      ["user"],
      JWT_SECRET,
      "15m",
    ).token;
    (ctx as { adminToken: string }).adminToken = signAccessToken(
      admin!.id,
      ["user", "admin"],
      JWT_SECRET,
      "15m",
    ).token;

    // Cookie de refresh e de logout vêm de logins reais.
    const login = await ctx.server.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: "matrix-user@example.com",
        password: MATRIX_PASSWORD,
      },
    });
    (ctx as { refreshCookie: string }).refreshCookie = cookieToken(login);

    const logout = await ctx.server.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: "matrix-user@example.com",
        password: MATRIX_PASSWORD,
      },
    });
    (ctx as { logoutCookie: string }).logoutCookie = cookieToken(logout);

    const existing = await scans.create({
      kind: "feed",
      requestor: user!.id,
    });
    const cancellable = await scans.create({ kind: "feed" });
    const deletable = await scans.create({ kind: "feed" });
    const cancelled = await scans.create({ kind: "feed" });
    await scans.transition(cancelled.id, "pending", "cancelled");

    (ctx as { existingScanId?: string }).existingScanId = existing.id;
    (ctx as { cancelId: string }).cancelId = cancellable.id;
    (ctx as { deleteId: string }).deleteId = deletable.id;
    (ctx as { cancelledId?: string }).cancelledId = cancelled.id;

    await ctx.server.inject({
      method: "POST",
      url: "/newsletter/subscribe",
      payload: { email: "matrix-news@example.com" },
    });

    // Paper-trading: estratégia + versão + backtest do usuário da matriz.
    const paperStrategy = await ctx.server.inject({
      method: "POST",
      url: "/paper/strategies",
      payload: { name: "MatrixTrend" },
      headers: userAuth(ctx),
    });
    const paperStrategyId = (
      JSON.parse(paperStrategy.payload) as { id: string }
    ).id;
    (ctx as { paperStrategyId: string }).paperStrategyId = paperStrategyId;
    const paperVersion = await ctx.server.inject({
      method: "POST",
      url: `/paper/strategies/${paperStrategyId}/versions`,
      payload: {
        definition: {
          assets: ["BTC"],
          interval: "1h",
          indicators: [],
          entry: {
            op: "and",
            conditions: [
              {
                left: { kind: "price", field: "close" },
                op: "gt",
                right: { kind: "constant", value: 15 },
              },
            ],
          },
          exit: {
            op: "and",
            conditions: [
              {
                left: { kind: "price", field: "close" },
                op: "lt",
                right: { kind: "constant", value: 15 },
              },
            ],
          },
        },
      },
      headers: userAuth(ctx),
    });
    const paperVersionId = (JSON.parse(paperVersion.payload) as { id: string })
      .id;
    (ctx as { paperVersionId: string }).paperVersionId = paperVersionId;
    const paperBacktest = await ctx.server.inject({
      method: "POST",
      url: "/paper/backtests",
      payload: {
        strategyVersionId: paperVersionId,
        dateFrom: "2026-01-01T00:00:00.000Z",
        dateTo: "2026-01-03T00:00:00.000Z",
      },
      headers: userAuth(ctx),
    });
    (ctx as { paperBacktestId: string }).paperBacktestId = (
      JSON.parse(paperBacktest.payload) as { id: string }
    ).id;
    const paperLive = await ctx.server.inject({
      method: "POST",
      url: "/paper/live-simulations",
      payload: { strategyVersionId: paperVersionId },
      headers: userAuth(ctx),
    });
    (ctx as { paperLiveId: string }).paperLiveId = (
      JSON.parse(paperLive.payload) as { id: string }
    ).id;
    const paperDeletable = await ctx.server.inject({
      method: "POST",
      url: "/paper/strategies",
      payload: { name: "MatrixDeletable" },
      headers: userAuth(ctx),
    });
    (ctx as { paperDeleteStrategyId: string }).paperDeleteStrategyId = (
      JSON.parse(paperDeletable.payload) as { id: string }
    ).id;

    matrix = [
      {
        method: "GET",
        route: "/healthz",
        expected: { anonymous: 200 },
        request: { anonymous: () => ({ method: "GET", url: "/healthz" }) },
      },
      {
        method: "POST",
        route: "/auth/register",
        expected: { anonymous: 201, invalidPayload: 422, conflict: 409 },
        request: {
          anonymous: () => ({
            method: "POST",
            url: "/auth/register",
            payload: {
              email: "matrix-register@example.com",
              password: "matrix password 123",
            },
          }),
          invalidPayload: () => ({
            method: "POST",
            url: "/auth/register",
            payload: { email: "not-an-email" },
          }),
          conflict: () => ({
            method: "POST",
            url: "/auth/register",
            payload: {
              email: "matrix-user@example.com",
              password: "matrix password 123",
            },
          }),
        },
      },
      {
        method: "POST",
        route: "/auth/login",
        expected: { anonymous: 200, invalidPayload: 422, conflict: 401 },
        request: {
          anonymous: () => ({
            method: "POST",
            url: "/auth/login",
            payload: {
              email: "matrix-user@example.com",
              password: MATRIX_PASSWORD,
            },
          }),
          invalidPayload: () => ({
            method: "POST",
            url: "/auth/login",
            payload: {},
          }),
          conflict: () => ({
            method: "POST",
            url: "/auth/login",
            payload: { email: "matrix-user@example.com", password: "wrong" },
          }),
        },
      },
      {
        method: "POST",
        route: "/auth/refresh",
        expected: { anonymous: 401, user: 200, invalidPayload: 401 },
        request: {
          anonymous: () => ({ method: "POST", url: "/auth/refresh" }),
          user: () => ({
            method: "POST",
            url: "/auth/refresh",
            headers: { cookie: `refresh_token=${ctx.refreshCookie}` },
          }),
          invalidPayload: () => ({
            method: "POST",
            url: "/auth/refresh",
            headers: { cookie: "refresh_token=not-a-token" },
          }),
        },
      },
      {
        method: "POST",
        route: "/auth/logout",
        expected: { anonymous: 204, user: 204 },
        request: {
          anonymous: () => ({ method: "POST", url: "/auth/logout" }),
          user: () => ({
            method: "POST",
            url: "/auth/logout",
            headers: { cookie: `refresh_token=${ctx.logoutCookie}` },
          }),
        },
      },
      {
        method: "GET",
        route: "/auth/me",
        expected: { anonymous: 401, user: 200, admin: 200 },
        request: {
          anonymous: () => ({ method: "GET", url: "/auth/me" }),
          user: () => ({
            method: "GET",
            url: "/auth/me",
            headers: userAuth(ctx),
          }),
          admin: () => ({
            method: "GET",
            url: "/auth/me",
            headers: adminAuth(ctx),
          }),
        },
      },
      {
        method: "POST",
        route: "/scans",
        expected: {
          anonymous: 401,
          user: 201,
          admin: 201,
          invalidPayload: 415,
        },
        request: {
          anonymous: () => ({
            method: "POST",
            url: "/scans",
            payload: Buffer.from("matrix"),
            headers: { "content-type": "application/octet-stream" },
          }),
          user: () => ({
            method: "POST",
            url: "/scans",
            payload: Buffer.from("matrix"),
            headers: {
              "content-type": "application/octet-stream",
              ...userAuth(ctx),
            },
          }),
          admin: () => ({
            method: "POST",
            url: "/scans",
            payload: Buffer.from("matrix-admin"),
            headers: {
              "content-type": "application/octet-stream",
              ...adminAuth(ctx),
            },
          }),
          invalidPayload: () => ({
            method: "POST",
            url: "/scans",
            payload: { not: "bytes" },
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "GET",
        route: "/scans",
        expected: { anonymous: 401, user: 200, admin: 200 },
        request: {
          anonymous: () => ({ method: "GET", url: "/scans" }),
          user: () => ({
            method: "GET",
            url: "/scans",
            headers: userAuth(ctx),
          }),
          admin: () => ({
            method: "GET",
            url: "/scans",
            headers: adminAuth(ctx),
          }),
        },
      },
      {
        method: "GET",
        route: "/scans/{id}",
        expected: {
          anonymous: 401,
          user: 200,
          admin: 200,
          missingResource: 404,
        },
        request: {
          anonymous: () => ({
            method: "GET",
            url: `/scans/${(ctx as { existingScanId?: string }).existingScanId}`,
          }),
          user: () => ({
            method: "GET",
            url: `/scans/${(ctx as { existingScanId?: string }).existingScanId}`,
            headers: userAuth(ctx),
          }),
          admin: () => ({
            method: "GET",
            url: `/scans/${(ctx as { existingScanId?: string }).existingScanId}`,
            headers: adminAuth(ctx),
          }),
          missingResource: () => ({
            method: "GET",
            url: `/scans/${ctx.missingId}`,
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "POST",
        route: "/scans/{id}/cancel",
        expected: {
          anonymous: 401,
          user: 202,
          missingResource: 404,
          conflict: 409,
        },
        request: {
          anonymous: () => ({
            method: "POST",
            url: `/scans/${ctx.cancelId}/cancel`,
          }),
          user: () => ({
            method: "POST",
            url: `/scans/${ctx.cancelId}/cancel`,
            headers: userAuth(ctx),
          }),
          missingResource: () => ({
            method: "POST",
            url: `/scans/${ctx.missingId}/cancel`,
            headers: userAuth(ctx),
          }),
          conflict: () => ({
            method: "POST",
            url: `/scans/${(ctx as { cancelledId?: string }).cancelledId}/cancel`,
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "DELETE",
        route: "/scans/{id}",
        expected: {
          anonymous: 401,
          user: 403,
          admin: 204,
          missingResource: 404,
        },
        request: {
          anonymous: () => ({
            method: "DELETE",
            url: `/scans/${ctx.deleteId}`,
          }),
          user: () => ({
            method: "DELETE",
            url: `/scans/${ctx.deleteId}`,
            headers: userAuth(ctx),
          }),
          admin: () => ({
            method: "DELETE",
            url: `/scans/${ctx.deleteId}`,
            headers: adminAuth(ctx),
          }),
          missingResource: () => ({
            method: "DELETE",
            url: `/scans/${ctx.missingId}`,
            headers: adminAuth(ctx),
          }),
        },
      },
      {
        method: "POST",
        route: "/newsletter/subscribe",
        expected: {
          anonymous: 201,
          user: 201,
          invalidPayload: 422,
          conflict: 409,
        },
        request: {
          anonymous: () => ({
            method: "POST",
            url: "/newsletter/subscribe",
            payload: { email: "matrix-subscribe@example.com" },
          }),
          user: () => ({
            method: "POST",
            url: "/newsletter/subscribe",
            payload: { email: "matrix-subscribe-user@example.com" },
            headers: userAuth(ctx),
          }),
          invalidPayload: () => ({
            method: "POST",
            url: "/newsletter/subscribe",
            payload: { email: "nope" },
          }),
          conflict: () => ({
            method: "POST",
            url: "/newsletter/subscribe",
            payload: { email: "matrix-news@example.com" },
          }),
        },
      },
      {
        method: "GET",
        route: "/api/price-trend",
        expected: { anonymous: 200, user: 200, invalidPayload: 422 },
        request: {
          anonymous: () => ({
            method: "GET",
            url: "/api/price-trend?asset=BTC&days=30&window=30D&source=mock",
          }),
          user: () => ({
            method: "GET",
            url: "/api/price-trend?asset=BTC&days=30&window=30D&source=mock",
            headers: userAuth(ctx),
          }),
          invalidPayload: () => ({
            method: "GET",
            url: "/api/price-trend?window=BAD",
          }),
        },
      },
      {
        method: "GET",
        route: "/api/news",
        expected: { anonymous: 200, user: 200, invalidPayload: 422 },
        request: {
          anonymous: () => ({
            method: "GET",
            url: "/api/news?watchlist=BTC&limit=10",
          }),
          user: () => ({
            method: "GET",
            url: "/api/news?watchlist=BTC&limit=10",
            headers: userAuth(ctx),
          }),
          invalidPayload: () => ({
            method: "GET",
            url: "/api/news?watchlist=BTC&limit=0",
          }),
        },
      },
      {
        method: "GET",
        route: "/api/snapshot",
        expected: { anonymous: 503, user: 503 },
        request: {
          anonymous: () => ({ method: "GET", url: "/api/snapshot" }),
          user: () => ({
            method: "GET",
            url: "/api/snapshot",
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "POST",
        route: "/paper/strategies",
        expected: {
          anonymous: 401,
          user: 201,
          invalidPayload: 422,
          conflict: 409,
        },
        request: {
          anonymous: () => ({
            method: "POST",
            url: "/paper/strategies",
            payload: { name: "MatrixAnon" },
          }),
          user: () => ({
            method: "POST",
            url: "/paper/strategies",
            payload: { name: "MatrixCreated" },
            headers: userAuth(ctx),
          }),
          invalidPayload: () => ({
            method: "POST",
            url: "/paper/strategies",
            payload: { name: "" },
            headers: userAuth(ctx),
          }),
          conflict: () => ({
            method: "POST",
            url: "/paper/strategies",
            payload: { name: "MatrixTrend" },
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "GET",
        route: "/paper/strategies",
        expected: { anonymous: 401, user: 200, admin: 200 },
        request: {
          anonymous: () => ({ method: "GET", url: "/paper/strategies" }),
          user: () => ({
            method: "GET",
            url: "/paper/strategies",
            headers: userAuth(ctx),
          }),
          admin: () => ({
            method: "GET",
            url: "/paper/strategies",
            headers: adminAuth(ctx),
          }),
        },
      },
      {
        method: "GET",
        route: "/paper/strategies/{id}",
        expected: {
          anonymous: 401,
          user: 200,
          admin: 404,
          missingResource: 404,
        },
        request: {
          anonymous: () => ({
            method: "GET",
            url: `/paper/strategies/${ctx.paperStrategyId}`,
          }),
          user: () => ({
            method: "GET",
            url: `/paper/strategies/${ctx.paperStrategyId}`,
            headers: userAuth(ctx),
          }),
          admin: () => ({
            method: "GET",
            url: `/paper/strategies/${ctx.paperStrategyId}`,
            headers: adminAuth(ctx),
          }),
          missingResource: () => ({
            method: "GET",
            url: `/paper/strategies/${ctx.missingId}`,
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "PATCH",
        route: "/paper/strategies/{id}",
        expected: {
          anonymous: 401,
          user: 200,
          invalidPayload: 422,
          missingResource: 404,
        },
        request: {
          anonymous: () => ({
            method: "PATCH",
            url: `/paper/strategies/${ctx.paperStrategyId}`,
            payload: { description: "x" },
          }),
          user: () => ({
            method: "PATCH",
            url: `/paper/strategies/${ctx.paperStrategyId}`,
            payload: { description: "matrix" },
            headers: userAuth(ctx),
          }),
          invalidPayload: () => ({
            method: "PATCH",
            url: `/paper/strategies/${ctx.paperStrategyId}`,
            payload: {},
            headers: userAuth(ctx),
          }),
          missingResource: () => ({
            method: "PATCH",
            url: `/paper/strategies/${ctx.missingId}`,
            payload: { description: "x" },
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "POST",
        route: "/paper/strategies/{id}/versions",
        expected: {
          anonymous: 401,
          user: 201,
          invalidPayload: 422,
          missingResource: 404,
        },
        request: {
          anonymous: () => ({
            method: "POST",
            url: `/paper/strategies/${ctx.paperStrategyId}/versions`,
            payload: { definition: {} },
          }),
          user: () => ({
            method: "POST",
            url: `/paper/strategies/${ctx.paperStrategyId}/versions`,
            payload: {
              definition: {
                assets: ["BTC"],
                interval: "1h",
                indicators: [],
                entry: {
                  op: "and",
                  conditions: [
                    {
                      left: { kind: "price", field: "close" },
                      op: "gt",
                      right: { kind: "constant", value: 15 },
                    },
                  ],
                },
                exit: {
                  op: "and",
                  conditions: [
                    {
                      left: { kind: "price", field: "close" },
                      op: "lt",
                      right: { kind: "constant", value: 15 },
                    },
                  ],
                },
              },
            },
            headers: userAuth(ctx),
          }),
          invalidPayload: () => ({
            method: "POST",
            url: `/paper/strategies/${ctx.paperStrategyId}/versions`,
            payload: { definition: {} },
            headers: userAuth(ctx),
          }),
          missingResource: () => ({
            method: "POST",
            url: `/paper/strategies/${ctx.missingId}/versions`,
            payload: { definition: {} },
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "GET",
        route: "/paper/strategies/{id}/versions",
        expected: { anonymous: 401, user: 200, missingResource: 404 },
        request: {
          anonymous: () => ({
            method: "GET",
            url: `/paper/strategies/${ctx.paperStrategyId}/versions`,
          }),
          user: () => ({
            method: "GET",
            url: `/paper/strategies/${ctx.paperStrategyId}/versions`,
            headers: userAuth(ctx),
          }),
          missingResource: () => ({
            method: "GET",
            url: `/paper/strategies/${ctx.missingId}/versions`,
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "POST",
        route: "/paper/backtests",
        expected: {
          anonymous: 401,
          user: 201,
          invalidPayload: 422,
          missingResource: 404,
        },
        request: {
          anonymous: () => ({
            method: "POST",
            url: "/paper/backtests",
            payload: {
              strategyVersionId: ctx.paperVersionId,
              dateFrom: "2026-01-01T00:00:00.000Z",
              dateTo: "2026-01-02T00:00:00.000Z",
            },
          }),
          user: () => ({
            method: "POST",
            url: "/paper/backtests",
            payload: {
              strategyVersionId: ctx.paperVersionId,
              dateFrom: "2026-01-01T00:00:00.000Z",
              dateTo: "2026-01-02T00:00:00.000Z",
            },
            headers: userAuth(ctx),
          }),
          invalidPayload: () => ({
            method: "POST",
            url: "/paper/backtests",
            payload: { strategyVersionId: "nope" },
            headers: userAuth(ctx),
          }),
          missingResource: () => ({
            method: "POST",
            url: "/paper/backtests",
            payload: {
              strategyVersionId: ctx.missingId,
              dateFrom: "2026-01-01T00:00:00.000Z",
              dateTo: "2026-01-02T00:00:00.000Z",
            },
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "GET",
        route: "/paper/backtests",
        expected: { anonymous: 401, user: 200, admin: 200 },
        request: {
          anonymous: () => ({ method: "GET", url: "/paper/backtests" }),
          user: () => ({
            method: "GET",
            url: "/paper/backtests",
            headers: userAuth(ctx),
          }),
          admin: () => ({
            method: "GET",
            url: "/paper/backtests",
            headers: adminAuth(ctx),
          }),
        },
      },
      {
        method: "GET",
        route: "/paper/backtests/{id}",
        expected: { anonymous: 401, user: 200, missingResource: 404 },
        request: {
          anonymous: () => ({
            method: "GET",
            url: `/paper/backtests/${ctx.paperBacktestId}`,
          }),
          user: () => ({
            method: "GET",
            url: `/paper/backtests/${ctx.paperBacktestId}`,
            headers: userAuth(ctx),
          }),
          missingResource: () => ({
            method: "GET",
            url: `/paper/backtests/${ctx.missingId}`,
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "GET",
        route: "/paper/backtests/{id}/orders",
        expected: {
          anonymous: 401,
          user: 200,
          invalidPayload: 400,
          missingResource: 404,
        },
        request: {
          anonymous: () => ({
            method: "GET",
            url: `/paper/backtests/${ctx.paperBacktestId}/orders`,
          }),
          user: () => ({
            method: "GET",
            url: `/paper/backtests/${ctx.paperBacktestId}/orders`,
            headers: userAuth(ctx),
          }),
          invalidPayload: () => ({
            method: "GET",
            url: `/paper/backtests/${ctx.paperBacktestId}/orders?cursor=garbage`,
            headers: userAuth(ctx),
          }),
          missingResource: () => ({
            method: "GET",
            url: `/paper/backtests/${ctx.missingId}/orders`,
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "GET",
        route: "/paper/backtests/{id}/fills",
        expected: {
          anonymous: 401,
          user: 200,
          invalidPayload: 400,
          missingResource: 404,
        },
        request: {
          anonymous: () => ({
            method: "GET",
            url: `/paper/backtests/${ctx.paperBacktestId}/fills`,
          }),
          user: () => ({
            method: "GET",
            url: `/paper/backtests/${ctx.paperBacktestId}/fills`,
            headers: userAuth(ctx),
          }),
          invalidPayload: () => ({
            method: "GET",
            url: `/paper/backtests/${ctx.paperBacktestId}/fills?cursor=garbage`,
            headers: userAuth(ctx),
          }),
          missingResource: () => ({
            method: "GET",
            url: `/paper/backtests/${ctx.missingId}/fills`,
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "POST",
        route: "/paper/live-simulations",
        expected: {
          anonymous: 401,
          user: 201,
          invalidPayload: 422,
          missingResource: 404,
        },
        request: {
          anonymous: () => ({
            method: "POST",
            url: "/paper/live-simulations",
            payload: { strategyVersionId: ctx.paperVersionId },
          }),
          user: () => ({
            method: "POST",
            url: "/paper/live-simulations",
            payload: { strategyVersionId: ctx.paperVersionId },
            headers: userAuth(ctx),
          }),
          invalidPayload: () => ({
            method: "POST",
            url: "/paper/live-simulations",
            payload: { strategyVersionId: "nope" },
            headers: userAuth(ctx),
          }),
          missingResource: () => ({
            method: "POST",
            url: "/paper/live-simulations",
            payload: { strategyVersionId: ctx.missingId },
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "GET",
        route: "/paper/live-simulations",
        expected: { anonymous: 401, user: 200, admin: 200 },
        request: {
          anonymous: () => ({ method: "GET", url: "/paper/live-simulations" }),
          user: () => ({
            method: "GET",
            url: "/paper/live-simulations",
            headers: userAuth(ctx),
          }),
          admin: () => ({
            method: "GET",
            url: "/paper/live-simulations",
            headers: adminAuth(ctx),
          }),
        },
      },
      {
        method: "GET",
        route: "/paper/live-simulations/{id}",
        expected: {
          anonymous: 401,
          user: 200,
          admin: 404,
          missingResource: 404,
        },
        request: {
          anonymous: () => ({
            method: "GET",
            url: `/paper/live-simulations/${ctx.paperLiveId}`,
          }),
          user: () => ({
            method: "GET",
            url: `/paper/live-simulations/${ctx.paperLiveId}`,
            headers: userAuth(ctx),
          }),
          admin: () => ({
            method: "GET",
            url: `/paper/live-simulations/${ctx.paperLiveId}`,
            headers: adminAuth(ctx),
          }),
          missingResource: () => ({
            method: "GET",
            url: `/paper/live-simulations/${ctx.missingId}`,
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "POST",
        route: "/paper/live-simulations/{id}/pause",
        expected: { anonymous: 401, user: 200, missingResource: 404 },
        request: {
          anonymous: () => ({
            method: "POST",
            url: `/paper/live-simulations/${ctx.paperLiveId}/pause`,
          }),
          user: () => ({
            method: "POST",
            url: `/paper/live-simulations/${ctx.paperLiveId}/pause`,
            headers: userAuth(ctx),
          }),
          missingResource: () => ({
            method: "POST",
            url: `/paper/live-simulations/${ctx.missingId}/pause`,
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "POST",
        route: "/paper/live-simulations/{id}/resume",
        expected: { anonymous: 401, user: 200, missingResource: 404 },
        request: {
          anonymous: () => ({
            method: "POST",
            url: `/paper/live-simulations/${ctx.paperLiveId}/resume`,
          }),
          user: () => ({
            method: "POST",
            url: `/paper/live-simulations/${ctx.paperLiveId}/resume`,
            headers: userAuth(ctx),
          }),
          missingResource: () => ({
            method: "POST",
            url: `/paper/live-simulations/${ctx.missingId}/resume`,
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "POST",
        route: "/paper/live-simulations/{id}/stop",
        expected: { anonymous: 401, user: 200, missingResource: 404 },
        request: {
          anonymous: () => ({
            method: "POST",
            url: `/paper/live-simulations/${ctx.paperLiveId}/stop`,
          }),
          user: () => ({
            method: "POST",
            url: `/paper/live-simulations/${ctx.paperLiveId}/stop`,
            headers: userAuth(ctx),
          }),
          missingResource: () => ({
            method: "POST",
            url: `/paper/live-simulations/${ctx.missingId}/stop`,
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "GET",
        route: "/paper/live-simulations/{id}/orders",
        expected: {
          anonymous: 401,
          user: 200,
          invalidPayload: 400,
          missingResource: 404,
        },
        request: {
          anonymous: () => ({
            method: "GET",
            url: `/paper/live-simulations/${ctx.paperLiveId}/orders`,
          }),
          user: () => ({
            method: "GET",
            url: `/paper/live-simulations/${ctx.paperLiveId}/orders`,
            headers: userAuth(ctx),
          }),
          invalidPayload: () => ({
            method: "GET",
            url: `/paper/live-simulations/${ctx.paperLiveId}/orders?cursor=garbage`,
            headers: userAuth(ctx),
          }),
          missingResource: () => ({
            method: "GET",
            url: `/paper/live-simulations/${ctx.missingId}/orders`,
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "GET",
        route: "/paper/live-simulations/{id}/fills",
        expected: {
          anonymous: 401,
          user: 200,
          invalidPayload: 400,
          missingResource: 404,
        },
        request: {
          anonymous: () => ({
            method: "GET",
            url: `/paper/live-simulations/${ctx.paperLiveId}/fills`,
          }),
          user: () => ({
            method: "GET",
            url: `/paper/live-simulations/${ctx.paperLiveId}/fills`,
            headers: userAuth(ctx),
          }),
          invalidPayload: () => ({
            method: "GET",
            url: `/paper/live-simulations/${ctx.paperLiveId}/fills?cursor=garbage`,
            headers: userAuth(ctx),
          }),
          missingResource: () => ({
            method: "GET",
            url: `/paper/live-simulations/${ctx.missingId}/fills`,
            headers: userAuth(ctx),
          }),
        },
      },
      {
        method: "DELETE",
        route: "/paper/strategies/{id}",
        expected: { anonymous: 401, user: 204, missingResource: 404 },
        request: {
          anonymous: () => ({
            method: "DELETE",
            url: `/paper/strategies/${ctx.paperDeleteStrategyId}`,
          }),
          user: () => ({
            method: "DELETE",
            url: `/paper/strategies/${ctx.paperDeleteStrategyId}`,
            headers: userAuth(ctx),
          }),
          missingResource: () => ({
            method: "DELETE",
            url: `/paper/strategies/${ctx.missingId}`,
            headers: userAuth(ctx),
          }),
        },
      },
    ];

    // O status é a fonte de verdade; aqui só garantimos que a matriz cobre
    // exatamente as rotas registradas.
    const declared = new Set(matrix.map((row) => `${row.method} ${row.route}`));
    const registered = new Set(
      ctx.server
        .table()
        .map((route) => `${route.method.toUpperCase()} ${route.path}`),
    );
    expect([...registered].sort()).toEqual([...declared].sort());
  });

  afterAll(async () => {
    await ctx.server.stop({ timeout: 1_000 });
    await handle.destroy();
  });

  test("every scenario in the matrix matches its status", async () => {
    for (const row of matrix) {
      for (const [scenario, expectedStatus] of Object.entries(row.expected)) {
        const build = row.request[scenario as Scenario];
        expect(build, `${row.method} ${row.route} ${scenario}`).toBeDefined();

        const response = await ctx.server.inject(build!());
        expect(
          response.statusCode,
          `${row.method} ${row.route} [${scenario}]`,
        ).toBe(expectedStatus);
      }
    }
  });

  test("201 creates expose Location and 204 deletes have an empty body", async () => {
    const upload = matrix.find(
      (row) => row.method === "POST" && row.route === "/scans",
    );
    const created = await ctx.server.inject(upload!.request.user!());
    expect(created.statusCode).toBe(201);
    expect(created.headers["location"]).toMatch(/^\/scans\//);

    const other = await scans.create({ kind: "feed" });
    const deleted = await ctx.server.inject({
      method: "DELETE",
      url: `/scans/${other.id}`,
      headers: adminAuth(ctx),
    });
    expect(deleted.statusCode).toBe(204);
    expect(deleted.payload).toBe("");
  });
});
