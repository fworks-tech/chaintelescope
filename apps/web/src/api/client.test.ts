import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cancelScan,
  createPaperLive,
  createPaperStrategy,
  createPaperVersion,
  deletePaperStrategy,
  getPaperFills,
  getPaperOrders,
  getMe,
  getNews,
  getPaperBacktest,
  getPaperLive,
  getScan,
  getSnapshot,
  HttpApiError,
  listPaperBacktests,
  listPaperLive,
  listPaperStrategies,
  listPaperVersions,
  listScans,
  login,
  logout,
  pausePaperLive,
  refreshSession,
  register,
  resolveNodeBaseUrl,
  resumePaperLive,
  stopPaperLive,
  submitPaperBacktest,
  subscribeNewsletter,
  toApiError,
  updatePaperStrategy,
  uploadScan,
} from "./client.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("API error normalization", () => {
  it("reads the Boom error envelope without losing the HTTP status", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: "service_unavailable",
            message: "News is temporarily unavailable",
            requestId: "req-123",
          },
        }),
        {
          status: 503,
          statusText: "Service Unavailable",
          headers: { "Content-Type": "application/json" },
        },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(getNews()).rejects.toMatchObject({
      status: 503,
      code: "service_unavailable",
      message: "News is temporarily unavailable",
      requestId: "req-123",
    });
  });

  it("falls back to statusText when the error body is not JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("<html>upstream failure</html>", {
          status: 502,
          statusText: "Bad Gateway",
        }),
      ),
    );

    await expect(getNews()).rejects.toMatchObject({
      status: 502,
      code: "http_error",
      message: "Bad Gateway",
    });
  });

  it("preserves a timeout while reading an HTTP error body", async () => {
    const timeout = new DOMException("The operation timed out", "TimeoutError");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        statusText: "Service Unavailable",
        json: vi.fn().mockRejectedValue(timeout),
      }),
    );

    await expect(getNews()).rejects.toBe(timeout);
  });

  it("forwards an external abort without AbortSignal.any", async () => {
    let fetchSignal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, options: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            fetchSignal = options.signal;
            options.signal.addEventListener(
              "abort",
              () => reject(options.signal.reason),
              { once: true },
            );
          }),
      ),
    );
    const controller = new AbortController();

    const request = getNews("BTC", 10, controller.signal);
    controller.abort();

    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchSignal?.aborted).toBe(true);
  });

  it("returns plain serializable values for network and timeout failures", () => {
    const network = toApiError(new TypeError("fetch failed"));
    const timeout = toApiError(
      new DOMException("The operation timed out", "TimeoutError"),
    );

    expect(network).toEqual({ code: "network", message: "API unreachable" });
    expect(timeout).toEqual({ code: "timeout", message: "Request timed out" });
    expect(network).not.toBeInstanceOf(Error);
  });

  it("copies HTTP errors into plain state values", () => {
    const error = new HttpApiError(503, "Unavailable", "service_unavailable");

    expect(toApiError(error)).toEqual({
      code: "service_unavailable",
      message: "Unavailable",
      status: 503,
    });
  });
});

describe("snapshot contract", () => {
  it("requests the camelCase snapshot through the public base", async () => {
    const snapshot = {
      timeWindow: "30D",
      watchlist: ["BTC"],
      trendFilter: "all",
      primaryAsset: "BTC",
      priceDates: ["2026-01-01T00:00:00.000Z"],
      priceValues: [1],
      priceSource: "mock",
      kpis: [],
      riskScores: [62],
      riskLabels: ["Market"],
      riskColors: ["#f79009"],
      alerts: ["BTC below 63,500"],
      news: ["SEC proposal"],
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(snapshot), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      getSnapshot({ window: "30D", assets: "BTC" }),
    ).resolves.toEqual(snapshot);
    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain("/api/snapshot?");
    expect(url).toContain("window=30D");
  });
});

describe("resolveNodeBaseUrl", () => {
  it("falls back to the page origin in prod builds", () => {
    expect(
      resolveNodeBaseUrl(undefined, true, "https://chaintelescope.flabs.tech"),
    ).toBe("https://chaintelescope.flabs.tech");
  });

  it("prefers the configured base over the prod fallback", () => {
    expect(
      resolveNodeBaseUrl("https://node.test", true, "https://app.test"),
    ).toBe("https://node.test");
  });

  it("throws in dev builds and on an explicit empty value", () => {
    expect(() => resolveNodeBaseUrl(undefined, false, "http://localhost:5173")).toThrow(
      expect.objectContaining({ code: "node_api_not_configured" }),
    );
    expect(() => resolveNodeBaseUrl("", true, "https://app.test")).toThrow(
      expect.objectContaining({ code: "node_api_not_configured" }),
    );
  });
});

describe("node-backed client", () => {
  it("fails clearly when the node base is missing", async () => {
    vi.stubEnv("VITE_NODE_API_BASE_URL", "");

    await expect(listScans({}, "token")).rejects.toMatchObject({
      code: "node_api_not_configured",
    });
  });

  it("lists scans with a bearer token", async () => {
    vi.stubEnv("VITE_NODE_API_BASE_URL", "https://node.test");
    const body = { items: [], nextCursor: null };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(listScans({}, "bearer-123")).resolves.toEqual(body);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://node.test/scans?limit=50");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe(
      "Bearer bearer-123",
    );
  });

  it("fetches one scan", async () => {
    vi.stubEnv("VITE_NODE_API_BASE_URL", "https://node.test");
    const scan = {
      id: "scan-1",
      kind: "upload",
      status: "completed",
      assetSymbol: null,
      contentHash: "abc",
      failureReason: null,
      durationMs: 3,
      createdAt: "2026-01-01T00:00:00.000Z",
      startedAt: null,
      finishedAt: null,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(scan), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    await expect(getScan("scan-1", "bearer-123")).resolves.toEqual(scan);
  });

  it("treats 202 cancel as void", async () => {
    vi.stubEnv("VITE_NODE_API_BASE_URL", "https://node.test");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 202 })),
    );

    await expect(cancelScan("scan-1", "bearer-123")).resolves.toBeUndefined();
  });

  it("logs in with credentials included", async () => {
    vi.stubEnv("VITE_NODE_API_BASE_URL", "https://node.test");
    const session = {
      accessToken: "access",
      expiresIn: 900,
      user: { id: "u1", email: "a@b.co", role: "user" },
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(session), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      login({ email: "a@b.co", password: "long-enough-password" }),
    ).resolves.toEqual(session);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.credentials).toBe("include");
  });

  it("registers, refreshes, fetches me and logs out", async () => {
    vi.stubEnv("VITE_NODE_API_BASE_URL", "https://node.test");
    const session = {
      accessToken: "access",
      expiresIn: 900,
      user: { id: "u1", email: "a@b.co", role: "user" },
    };
    const json = new Response(JSON.stringify(session), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
    const me = new Response(JSON.stringify(session.user), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
    const empty = new Response(null, { status: 204 });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json.clone())
      .mockResolvedValueOnce(json.clone())
      .mockResolvedValueOnce(me)
      .mockResolvedValueOnce(empty);
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      register({ email: "a@b.co", password: "long-enough-password" }),
    ).resolves.toEqual(session);
    await expect(refreshSession()).resolves.toEqual(session);
    await expect(getMe("bearer-123")).resolves.toEqual(session.user);
    await expect(logout()).resolves.toBeUndefined();
  });

  it("subscribes through the canonical 201 contract", async () => {
    vi.stubEnv("VITE_NODE_API_BASE_URL", "https://node.test");
    const subscription = {
      id: "sub-1",
      email: "a@b.co",
      frequency: "Weekly",
      format: "Summary",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(subscription), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    await expect(
      subscribeNewsletter({
        email: "a@b.co",
        frequency: "Weekly",
        format: "Summary",
      }),
    ).resolves.toEqual(subscription);
  });
});

describe("scan upload", () => {
  function mockXhr(
    behavior: (xhr: {
      succeed(status: number, body: unknown): void;
      failNetwork(): void;
      upload: { onprogress: ((e: ProgressEvent) => void) | null };
    }) => void,
  ) {
    class MockXhr {
      static last: MockXhr | undefined;
      upload: { onprogress: ((e: ProgressEvent) => void) | null } = {
        onprogress: null,
      };
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      ontimeout: (() => void) | null = null;
      status = 0;
      statusText = "";
      responseText = "";
      timeout = 0;
      withCredentials = false;
      aborted = false;
      headers: Record<string, string> = {};
      signalHandler: (() => void) | null = null;
      open(_method: string, _url: string, _async: boolean) {}
      setRequestHeader(name: string, value: string) {
        this.headers[name] = value;
      }
      send() {
        MockXhr.last = this;
        behavior(this);
      }
      abort() {
        this.aborted = true;
        this.onabort?.();
      }
      succeed(status: number, body: unknown) {
        this.status = status;
        this.responseText = JSON.stringify(body);
        this.onload?.();
      }
      failNetwork() {
        this.onerror?.();
      }
    }
    vi.stubGlobal("XMLHttpRequest", MockXhr);
    return MockXhr;
  }

  it("posts bytes and resolves the created scan", async () => {
    vi.stubEnv("VITE_NODE_API_BASE_URL", "https://node.test");
    const scan = {
      id: "scan-1",
      kind: "upload",
      status: "completed",
      assetSymbol: null,
      contentHash: "abc",
      failureReason: null,
      durationMs: 3,
      createdAt: "2026-01-01T00:00:00.000Z",
      startedAt: null,
      finishedAt: null,
    };
    const MockXhr = mockXhr((xhr) => xhr.succeed(201, scan));

    await expect(
      uploadScan(new Blob(["bytes"]), "bearer-123"),
    ).resolves.toEqual(scan);
    expect(MockXhr.last?.headers["Authorization"]).toBe("Bearer bearer-123");
  });

  it("reports upload progress and aborts on signal", async () => {
    vi.stubEnv("VITE_NODE_API_BASE_URL", "https://node.test");
    const MockXhr = mockXhr((xhr) => {
      xhr.upload.onprogress?.({
        lengthComputable: true,
        loaded: 50,
        total: 100,
      } as ProgressEvent);
    });
    const controller = new AbortController();
    const seen: number[] = [];

    const request = uploadScan(
      new Blob(["bytes"]),
      "bearer-123",
      (fraction) => seen.push(fraction),
      controller.signal,
    );
    controller.abort();

    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect(seen).toEqual([0.5]);
    expect(MockXhr.last?.aborted).toBe(true);
  });
});

describe("paper client", () => {
  const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  it("parses 422 field details into the error and api-error value", async () => {
    vi.stubEnv("VITE_NODE_API_BASE_URL", "https://node.test");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(
          {
            error: {
              code: "semantic_validation",
              message: "Strategy definition validation failed",
              requestId: "req-9",
            },
            details: [
              { path: "assets", type: "unsupported_asset" },
              { path: 3, type: "ignored" },
              "garbage",
            ],
          },
          422,
        ),
      ),
    );

    const err = await createPaperVersion("tok", "s1", {} as never).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({
      status: 422,
      code: "semantic_validation",
      details: [{ path: "assets", type: "unsupported_asset" }],
    });
    expect(toApiError(err)).toMatchObject({
      code: "semantic_validation",
      details: [{ path: "assets", type: "unsupported_asset" }],
    });
  });

  it("creates and lists strategies with the bearer token", async () => {
    vi.stubEnv("VITE_NODE_API_BASE_URL", "https://node.test");
    const created = { id: "s1", name: "Trend" };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(created, 201))
      .mockResolvedValueOnce(jsonResponse({ items: [created] }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createPaperStrategy("tok", { name: "Trend", description: "d" }),
    ).resolves.toEqual(created);
    await expect(listPaperStrategies("tok")).resolves.toEqual({
      items: [created],
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://node.test/paper/strategies");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe(
      "Bearer tok",
    );
    expect(JSON.parse(String(init.body))).toEqual({
      name: "Trend",
      description: "d",
    });
  });

  it("updates, deletes and pages versions", async () => {
    vi.stubEnv("VITE_NODE_API_BASE_URL", "https://node.test");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ id: "s1", enabled: false }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse({ items: [], nextCursor: null }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      updatePaperStrategy("tok", "s1", { enabled: false }),
    ).resolves.toEqual({ id: "s1", enabled: false });
    await expect(deletePaperStrategy("tok", "s1")).resolves.toBeUndefined();
    await expect(
      listPaperVersions("tok", "s1", { limit: 100 }),
    ).resolves.toEqual({ items: [], nextCursor: null });
    const calls = fetchMock.mock.calls as [string, RequestInit][];
    expect(calls[0]?.[1].method).toBe("PATCH");
    expect(calls[1]?.[0]).toBe("https://node.test/paper/strategies/s1");
    expect(calls[2]?.[0]).toBe(
      "https://node.test/paper/strategies/s1/versions?limit=100",
    );
  });

  it("submits and reads backtests with ledger pages", async () => {
    vi.stubEnv("VITE_NODE_API_BASE_URL", "https://node.test");
    const bt = { id: "b1", kind: "backtest" };
    const page = { items: [], nextCursor: null };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(bt, 201))
      .mockResolvedValueOnce(jsonResponse({ items: [bt] }))
      .mockResolvedValueOnce(jsonResponse(bt))
      .mockResolvedValueOnce(jsonResponse(page))
      .mockResolvedValueOnce(jsonResponse(page));
    vi.stubGlobal("fetch", fetchMock);
    const payload = {
      strategyVersionId: "v1",
      dateFrom: "2026-01-01T00:00:00.000Z",
      dateTo: "2026-01-02T00:00:00.000Z",
      startingBalance: 1000,
      feeBps: 40,
      slippageBps: 10,
    };

    await expect(submitPaperBacktest("tok", payload)).resolves.toEqual(bt);
    await expect(listPaperBacktests("tok", { limit: 5 })).resolves.toEqual({
      items: [bt],
    });
    await expect(getPaperBacktest("tok", "b1")).resolves.toEqual(bt);
    await expect(
      getPaperOrders("tok", "backtests", "b1", { cursor: "c1" }),
    ).resolves.toEqual(page);
    await expect(
      getPaperFills("tok", "live-simulations", "l1"),
    ).resolves.toEqual(page);
    const calls = fetchMock.mock.calls as [string, RequestInit][];
    expect(calls[1]?.[0]).toBe("https://node.test/paper/backtests?limit=5");
    expect(calls[3]?.[0]).toBe(
      "https://node.test/paper/backtests/b1/orders?limit=50&cursor=c1",
    );
    expect(calls[4]?.[0]).toBe(
      "https://node.test/paper/live-simulations/l1/fills?limit=50",
    );
  });

  it("creates live simulations and drives the lifecycle", async () => {
    vi.stubEnv("VITE_NODE_API_BASE_URL", "https://node.test");
    const live = { id: "l1", kind: "live", status: "running" };
    const fetchMock = vi.fn().mockImplementation(() => jsonResponse(live));
    vi.stubGlobal("fetch", fetchMock);
    const payload = {
      strategyVersionId: "v1",
      startingBalance: 1000,
      feeBps: 40,
      slippageBps: 10,
    };

    await expect(createPaperLive("tok", payload)).resolves.toEqual(live);
    await expect(getPaperLive("tok", "l1")).resolves.toEqual(live);
    await expect(listPaperLive("tok", { status: "running" })).resolves.toEqual(
      live,
    );
    await expect(pausePaperLive("tok", "l1")).resolves.toEqual(live);
    await expect(resumePaperLive("tok", "l1")).resolves.toEqual(live);
    await expect(stopPaperLive("tok", "l1")).resolves.toEqual(live);
    const calls = fetchMock.mock.calls as [string, RequestInit][];
    expect(calls[0]?.[0]).toBe("https://node.test/paper/live-simulations");
    expect(calls[2]?.[0]).toBe(
      "https://node.test/paper/live-simulations?limit=50&status=running",
    );
    expect(calls[3]?.[0]).toBe(
      "https://node.test/paper/live-simulations/l1/pause",
    );
    expect(calls[5]?.[0]).toBe(
      "https://node.test/paper/live-simulations/l1/stop",
    );
  });
});
