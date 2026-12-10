/**
 * @fileoverview Rotas de paper-trading sem banco: 401 anônimo e 422 de forma
 * acontecem antes do handler (auth/Joi), então não tocam o pool.
 */

import type { Server } from "@hapi/hapi";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { signAccessToken } from "../src/auth/tokens.js";
import { fakePaperMarketData } from "./helpers/paper-market.js";

process.env["DATABASE_URL"] ??=
  "postgresql://postgres:postgres@localhost:5432/chaintelescope_test";
process.env["ARGON2_PEPPER"] ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const JWT_SECRET =
  process.env["JWT_ACCESS_SECRET"] ??
  "test-only-access-secret-0123456789abcdef";
process.env["JWT_ACCESS_SECRET"] = JWT_SECRET;

const { buildServer } = await import("../src/server.js");

const ROUTES = [
  ["POST", "/paper/strategies"],
  ["GET", "/paper/strategies"],
  ["GET", "/paper/strategies/00000000-0000-4000-8000-000000000001"],
  ["DELETE", "/paper/strategies/00000000-0000-4000-8000-000000000001"],
  ["POST", "/paper/strategies/00000000-0000-4000-8000-000000000001/versions"],
  ["GET", "/paper/strategies/00000000-0000-4000-8000-000000000001/versions"],
  ["POST", "/paper/backtests"],
  ["GET", "/paper/backtests"],
  ["GET", "/paper/backtests/00000000-0000-4000-8000-000000000001"],
  ["GET", "/paper/backtests/00000000-0000-4000-8000-000000000001/orders"],
  ["GET", "/paper/backtests/00000000-0000-4000-8000-000000000001/fills"],
] as const;

describe("paper routes auth/shape (no db)", () => {
  let server: Server;
  let token: string;

  beforeAll(async () => {
    token = signAccessToken(
      "00000000-0000-4000-8000-000000000001",
      ["user"],
      JWT_SECRET,
      "15m",
    ).token;
    server = await buildServer(undefined, {
      rateLimit: { enabled: false },
      paper: { marketData: fakePaperMarketData() },
    });
    await server.initialize();
  });

  afterAll(async () => {
    await server.stop({ timeout: 1_000 });
  });

  test("anonymous is 401 on every paper route", async () => {
    for (const [method, url] of ROUTES) {
      const response = await server.inject({ method, url, payload: {} });
      expect(response.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  test("malformed payloads are 422 before touching the db", async () => {
    const headers = { authorization: `Bearer ${token}` };
    const cases = [
      {
        method: "POST",
        url: "/paper/strategies",
        payload: { name: "" },
      },
      {
        method: "PATCH",
        url: "/paper/strategies/00000000-0000-4000-8000-000000000001",
        payload: {},
      },
      {
        method: "POST",
        url: "/paper/strategies/00000000-0000-4000-8000-000000000001/versions",
        payload: { definition: "nope" },
      },
      {
        method: "POST",
        url: "/paper/backtests",
        payload: { strategyVersionId: "not-a-uuid" },
      },
      {
        method: "POST",
        url: "/paper/backtests",
        payload: {
          strategyVersionId: "00000000-0000-4000-8000-000000000001",
          dateFrom: "2026-13-40",
          dateTo: "banana",
        },
      },
    ];
    for (const spec of cases) {
      const response = await server.inject({ ...spec, headers });
      expect(response.statusCode, `${spec.method} ${spec.url}`).toBe(422);
      const body = JSON.parse(response.payload) as {
        error: { code: string };
      };
      expect(body.error.code).toBe("semantic_validation");
    }
  });
});
