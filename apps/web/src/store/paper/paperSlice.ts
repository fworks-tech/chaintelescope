import {
  createAsyncThunk,
  createEntityAdapter,
  createSlice,
  type Draft,
  type GetThunkAPI,
} from "@reduxjs/toolkit";
import type {
  CreatePaperBacktestPayload,
  CreatePaperLivePayload,
  CreatePaperStrategyPayload,
  PaperBacktestDto,
  PaperFillDto,
  PaperLiveDto,
  PaperOrderDto,
  PaperStrategyDefinition,
  PaperStrategyDto,
  PaperStrategyVersionDto,
  UpdatePaperStrategyPayload,
} from "@chaintelescope/shared";
import {
  createPaperLive as createLiveRequest,
  createPaperStrategy as createStrategyRequest,
  createPaperVersion as createVersionRequest,
  deletePaperStrategy as deleteStrategyRequest,
  getPaperBacktest as getBacktestRequest,
  getPaperFills as getFillsRequest,
  getPaperLive as getLiveRequest,
  getPaperOrders as getOrdersRequest,
  HttpApiError,
  listPaperBacktests as listBacktestsRequest,
  listPaperLive as listLiveRequest,
  listPaperStrategies as listStrategiesRequest,
  listPaperVersions as listVersionsRequest,
  pausePaperLive as pauseLiveRequest,
  resumePaperLive as resumeLiveRequest,
  stopPaperLive as stopLiveRequest,
  submitPaperBacktest as submitBacktestRequest,
  toApiError,
  updatePaperStrategy as updateStrategyRequest,
  type ApiError,
  type PaperLedgerKind,
} from "../../api/client.js";
import {
  loginUser,
  logoutUser,
  refreshSession,
  registerUser,
  type AuthState,
} from "../auth/authSlice.js";

interface PaperRootState {
  readonly auth: AuthState;
}

type PaperThunkConfig = {
  state: PaperRootState;
  rejectValue: ApiError;
};
type PaperThunkApi = GetThunkAPI<PaperThunkConfig>;

/**
 * Runs a paper request with the in-memory access token. A 401 (15-minute
 * TTL) triggers one refresh-cookie rotation and a single retry; if refresh
 * fails, the original error surfaces and the route guard signs the user out.
 */
async function withToken<T>(
  api: PaperThunkApi,
  run: (token: string, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const { token, epoch, user } = api.getState().auth;
  const userId = user?.id ?? null;
  if (token === null) {
    throw new HttpApiError(401, "Missing authentication", "no_token");
  }
  try {
    return await run(token, api.signal);
  } catch (err) {
    if (err instanceof HttpApiError && err.status === 401) {
      const action = await api.dispatch(refreshSession());
      // The auth reducer may ignore a refresh that resolves after logout
      // (epoch changed), but the fulfilled action still carries its bearer;
      // and another tab's sign-in can rotate the shared refresh cookie to a
      // different account mid-retry. Retry only with the token the current
      // session actually accepted, for the account that started the call.
      const current = api.getState().auth;
      if (
        refreshSession.fulfilled.match(action) &&
        !api.signal.aborted &&
        current.epoch === epoch &&
        current.token === action.payload.accessToken &&
        (current.user?.id ?? null) === userId
      ) {
        return await run(action.payload.accessToken, api.signal);
      }
    }
    throw err;
  }
}

function thunk<Return, Arg>(
  type: string,
  run: (api: PaperThunkApi, arg: Arg) => Promise<Return>,
) {
  return createAsyncThunk<Return, Arg, PaperThunkConfig>(
    type,
    async (arg, api) => {
      try {
        return await run(api as PaperThunkApi, arg);
      } catch (err) {
        return api.rejectWithValue(toApiError(err));
      }
    },
  );
}

export const fetchStrategies = thunk<{ items: PaperStrategyDto[] }, void>(
  "paper/fetchStrategies",
  (api) =>
    withToken(api, (token, signal) => listStrategiesRequest(token, signal)),
);

export const createStrategy = thunk(
  "paper/createStrategy",
  (api, payload: CreatePaperStrategyPayload) =>
    withToken(api, (token, signal) =>
      createStrategyRequest(token, payload, signal),
    ),
);

export const updateStrategy = thunk(
  "paper/updateStrategy",
  (api, arg: { id: string; patch: UpdatePaperStrategyPayload }) =>
    withToken(api, (token, signal) =>
      updateStrategyRequest(token, arg.id, arg.patch, signal),
    ),
);

export const deleteStrategy = thunk(
  "paper/deleteStrategy",
  async (api, id: string) => {
    await withToken(api, (token, signal) =>
      deleteStrategyRequest(token, id, signal),
    );
    return id;
  },
);

const MAX_VERSION_PAGES = 200;

export const fetchVersions = thunk(
  "paper/fetchVersions",
  async (api, strategyId: string) => {
    // The endpoint pages ascending from v1; the builder needs the newest
    // version, so follow cursors to the end instead of trusting page one.
    const items: PaperStrategyVersionDto[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_VERSION_PAGES; page += 1) {
      const result = await withToken(api, (token, signal) =>
        listVersionsRequest(token, strategyId, { limit: 100, cursor }, signal),
      );
      items.push(...result.items);
      if (result.nextCursor === null) return { strategyId, items };
      cursor = result.nextCursor;
    }
    throw new HttpApiError(
      500,
      "Version history is too large to load completely.",
      "version_history_too_large",
    );
  },
);

export const createVersion = thunk(
  "paper/createVersion",
  (api, arg: { strategyId: string; definition: PaperStrategyDefinition }) =>
    withToken(api, (token, signal) =>
      createVersionRequest(token, arg.strategyId, arg.definition, signal),
    ),
);

export const submitBacktest = thunk(
  "paper/submitBacktest",
  (api, payload: CreatePaperBacktestPayload) =>
    withToken(api, (token, signal) =>
      submitBacktestRequest(token, payload, signal),
    ),
);

export const fetchBacktest = thunk("paper/fetchBacktest", (api, id: string) =>
  withToken(api, (token, signal) => getBacktestRequest(token, id, signal)),
);

export const fetchBacktests = thunk<{ items: PaperBacktestDto[] }, void>(
  "paper/fetchBacktests",
  (api) =>
    withToken(api, (token, signal) => listBacktestsRequest(token, {}, signal)),
);

export const createLive = thunk(
  "paper/createLive",
  (api, payload: CreatePaperLivePayload) =>
    withToken(api, (token, signal) =>
      createLiveRequest(token, payload, signal),
    ),
);

export const fetchLiveList = thunk<{ items: PaperLiveDto[] }, void>(
  "paper/fetchLiveList",
  (api) =>
    withToken(api, (token, signal) => listLiveRequest(token, {}, signal)),
);

export const fetchLive = thunk("paper/fetchLive", (api, id: string) =>
  withToken(api, (token, signal) => getLiveRequest(token, id, signal)),
);

export const pauseLive = thunk("paper/pauseLive", (api, id: string) =>
  withToken(api, (token, signal) => pauseLiveRequest(token, id, signal)),
);

export const resumeLive = thunk("paper/resumeLive", (api, id: string) =>
  withToken(api, (token, signal) => resumeLiveRequest(token, id, signal)),
);

export const stopLive = thunk("paper/stopLive", (api, id: string) =>
  withToken(api, (token, signal) => stopLiveRequest(token, id, signal)),
);

export interface FetchLedgerArgs {
  readonly kind: PaperLedgerKind;
  readonly runId: string;
  readonly cursor?: string;
}

export const fetchOrders = thunk(
  "paper/fetchOrders",
  (api, arg: FetchLedgerArgs) =>
    withToken(api, (token, signal) =>
      getOrdersRequest(
        token,
        arg.kind,
        arg.runId,
        { cursor: arg.cursor, limit: 50 },
        signal,
      ),
    ),
);

export const fetchFills = thunk(
  "paper/fetchFills",
  (api, arg: FetchLedgerArgs) =>
    withToken(api, (token, signal) =>
      getFillsRequest(
        token,
        arg.kind,
        arg.runId,
        { cursor: arg.cursor, limit: 50 },
        signal,
      ),
    ),
);

const strategiesAdapter = createEntityAdapter<PaperStrategyDto>();
const backtestsAdapter = createEntityAdapter<PaperBacktestDto>();
const liveAdapter = createEntityAdapter<PaperLiveDto>();

type PaperOp =
  "strategies" | "versions" | "backtest" | "live" | "orders" | "fills";

interface LedgerBucket<T> {
  items: T[];
  nextCursor: string | null;
}

// Three adapters in separate fields: entity ids only need be unique per kind.
interface PaperFullState {
  strategies: ReturnType<typeof strategiesAdapter.getInitialState>;
  backtests: ReturnType<typeof backtestsAdapter.getInitialState>;
  live: ReturnType<typeof liveAdapter.getInitialState>;
  status: "idle" | "loading" | "error";
  error: ApiError | null;
  activeOps: Record<PaperOp, string | null>;
  /** In-flight mutation requestIds: independent mutations never cancel each other. */
  activeMutations: string[];
  /** Latest fetchLive requestId per run; lifecycle writes invalidate older reads. */
  liveReads: Record<string, string>;
  /** Run whose read currently owns the shared "live" op slot (or "__list__"). */
  liveOpRunId: string | null;
  /**
   * In-flight mutation requestIds per entity (`strategy:<id>` / `live:<id>`),
   * oldest first. Only the top applies its result; a success seals the
   * stack (older responses stay ignored), while a failure pops just itself
   * so an earlier still-pending mutation can still land.
   */
  mutationStackByEntity: Record<string, string[]>;
  /** Owner the cache was built for; a different sign-in resets it. */
  sessionUserId: string | null;
  versionsByStrategy: Record<string, PaperStrategyVersionDto[]>;
  ordersByRun: Record<string, LedgerBucket<PaperOrderDto>>;
  fillsByRun: Record<string, LedgerBucket<PaperFillDto>>;
}

function freshState(sessionUserId: string | null = null): PaperFullState {
  return {
    strategies: strategiesAdapter.getInitialState(),
    backtests: backtestsAdapter.getInitialState(),
    live: liveAdapter.getInitialState(),
    status: "idle",
    error: null,
    activeOps: {
      strategies: null,
      versions: null,
      backtest: null,
      live: null,
      orders: null,
      fills: null,
    },
    activeMutations: [],
    liveReads: {},
    liveOpRunId: null,
    mutationStackByEntity: {},
    sessionUserId,
    versionsByStrategy: {},
    ordersByRun: {},
    fillsByRun: {},
  };
}

const initialState: PaperFullState = freshState();

function resetPaperState(
  state: Draft<PaperFullState>,
  sessionUserId: string | null,
): void {
  const fresh = freshState(sessionUserId);
  state.strategies = fresh.strategies as unknown as typeof state.strategies;
  state.backtests = fresh.backtests as unknown as typeof state.backtests;
  state.live = fresh.live as unknown as typeof state.live;
  state.status = fresh.status;
  state.error = fresh.error;
  state.activeOps = fresh.activeOps;
  state.activeMutations = fresh.activeMutations;
  state.liveReads = fresh.liveReads;
  state.liveOpRunId = fresh.liveOpRunId;
  state.mutationStackByEntity = fresh.mutationStackByEntity;
  state.sessionUserId = fresh.sessionUserId;
  state.versionsByStrategy =
    fresh.versionsByStrategy as unknown as typeof state.versionsByStrategy;
  state.ordersByRun = fresh.ordersByRun;
  state.fillsByRun = fresh.fillsByRun;
}

function isAnyActive(state: Draft<PaperFullState>): boolean {
  return (
    Object.values(state.activeOps).some((id) => id !== null) ||
    state.activeMutations.length > 0
  );
}
function isOpActive(state: Draft<PaperFullState>): boolean {
  return isAnyActive(state);
}

function startMutation(state: Draft<PaperFullState>, requestId: string): void {
  state.status = "loading";
  state.error = null;
  state.activeMutations.push(requestId);
}
function settleMutation(state: Draft<PaperFullState>, requestId: string): void {
  state.activeMutations = state.activeMutations.filter(
    (id) => id !== requestId,
  );
  if (!isAnyActive(state)) state.status = "idle";
}
function failMutation(
  state: Draft<PaperFullState>,
  requestId: string,
  aborted: boolean,
  error: ApiError | undefined,
): void {
  if (!state.activeMutations.includes(requestId)) return;
  state.activeMutations = state.activeMutations.filter(
    (id) => id !== requestId,
  );
  if (aborted) {
    if (!isAnyActive(state)) state.status = "idle";
    return;
  }
  state.status = "error";
  state.error = error ?? { code: "network", message: "API unreachable" };
}
function startOp(
  state: Draft<PaperFullState>,
  op: PaperOp,
  requestId: string,
): void {
  state.status = "loading";
  state.error = null;
  state.activeOps[op] = requestId;
}
function settleOp(state: Draft<PaperFullState>, op: PaperOp): void {
  state.activeOps[op] = null;
  if (!isOpActive(state)) state.status = "idle";
}
function failOp(
  state: Draft<PaperFullState>,
  op: PaperOp,
  requestId: string,
  aborted: boolean,
  error: ApiError | undefined,
): void {
  if (state.activeOps[op] !== requestId) return;
  state.activeOps[op] = null;
  if (aborted) {
    if (!isOpActive(state)) state.status = "idle";
    return;
  }
  state.status = "error";
  state.error = error ?? { code: "network", message: "API unreachable" };
}

function pushMutationKey(
  state: Draft<PaperFullState>,
  key: string,
  requestId: string,
): void {
  const stack = state.mutationStackByEntity[key] ?? [];
  stack.push(requestId);
  state.mutationStackByEntity[key] = stack;
}
function isCurrentMutation(
  state: Draft<PaperFullState>,
  key: string,
  requestId: string,
): boolean {
  const stack = state.mutationStackByEntity[key];
  return stack !== undefined && stack[stack.length - 1] === requestId;
}
function dropMutationKey(
  state: Draft<PaperFullState>,
  key: string,
  requestId: string,
): void {
  const stack = state.mutationStackByEntity[key];
  if (stack === undefined) return;
  const next = stack.filter((id) => id !== requestId);
  if (next.length > 0) state.mutationStackByEntity[key] = next;
  else delete state.mutationStackByEntity[key];
}
function sealMutationKey(state: Draft<PaperFullState>, key: string): void {
  delete state.mutationStackByEntity[key];
}

function ledgerKey(kind: PaperLedgerKind, runId: string): string {
  return `${kind}:${runId}`;
}

const paperSlice = createSlice({
  name: "paper",
  initialState,
  reducers: {},
  extraReducers: (builder) => {
    const onPending =
      (op: PaperOp) =>
      (
        state: Draft<PaperFullState>,
        action: { meta: { requestId: string } },
      ) => {
        startOp(state, op, action.meta.requestId);
      };
    const onRejected =
      (op: PaperOp) =>
      (
        state: Draft<PaperFullState>,
        action: {
          meta: { requestId: string; aborted: boolean };
          payload?: ApiError;
        },
      ) => {
        failOp(
          state,
          op,
          action.meta.requestId,
          action.meta.aborted,
          action.payload,
        );
      };
    builder
      .addCase(fetchStrategies.pending, onPending("strategies"))
      .addCase(fetchStrategies.rejected, onRejected("strategies"))
      .addCase(fetchVersions.pending, onPending("versions"))
      .addCase(fetchVersions.rejected, onRejected("versions"))
      .addCase(fetchBacktest.pending, onPending("backtest"))
      .addCase(fetchBacktest.rejected, onRejected("backtest"))
      .addCase(fetchBacktests.pending, onPending("backtest"))
      .addCase(fetchBacktests.rejected, onRejected("backtest"))
      .addCase(fetchLive.pending, (state, action) => {
        startOp(state, "live", action.meta.requestId);
        state.liveReads[action.meta.arg] = action.meta.requestId;
        state.liveOpRunId = action.meta.arg;
      })
      .addCase(fetchLive.rejected, onRejected("live"))
      .addCase(fetchLiveList.pending, (state, action) => {
        startOp(state, "live", action.meta.requestId);
        state.liveOpRunId = "__list__";
      })
      .addCase(fetchLiveList.rejected, onRejected("live"))
      .addCase(fetchOrders.pending, onPending("orders"))
      .addCase(fetchOrders.rejected, onRejected("orders"))
      .addCase(fetchFills.pending, onPending("fills"))
      .addCase(fetchFills.rejected, onRejected("fills"))
      .addCase(createStrategy.pending, (state, action) =>
        startMutation(state, action.meta.requestId),
      )
      .addCase(createStrategy.rejected, (state, action) =>
        failMutation(
          state,
          action.meta.requestId,
          action.meta.aborted,
          action.payload,
        ),
      )
      .addCase(updateStrategy.pending, (state, action) => {
        startMutation(state, action.meta.requestId);
        pushMutationKey(
          state,
          `strategy:${action.meta.arg.id}`,
          action.meta.requestId,
        );
      })
      .addCase(updateStrategy.rejected, (state, action) => {
        failMutation(
          state,
          action.meta.requestId,
          action.meta.aborted,
          action.payload,
        );
        dropMutationKey(
          state,
          `strategy:${action.meta.arg.id}`,
          action.meta.requestId,
        );
      })
      .addCase(deleteStrategy.pending, (state, action) => {
        startMutation(state, action.meta.requestId);
        pushMutationKey(
          state,
          `strategy:${action.meta.arg}`,
          action.meta.requestId,
        );
      })
      .addCase(deleteStrategy.rejected, (state, action) => {
        failMutation(
          state,
          action.meta.requestId,
          action.meta.aborted,
          action.payload,
        );
        dropMutationKey(
          state,
          `strategy:${action.meta.arg}`,
          action.meta.requestId,
        );
      })
      .addCase(createVersion.pending, (state, action) => {
        startMutation(state, action.meta.requestId);
        pushMutationKey(
          state,
          `strategy:${action.meta.arg.strategyId}`,
          action.meta.requestId,
        );
      })
      .addCase(createVersion.rejected, (state, action) => {
        failMutation(
          state,
          action.meta.requestId,
          action.meta.aborted,
          action.payload,
        );
        dropMutationKey(
          state,
          `strategy:${action.meta.arg.strategyId}`,
          action.meta.requestId,
        );
      })
      .addCase(submitBacktest.pending, (state, action) =>
        startMutation(state, action.meta.requestId),
      )
      .addCase(submitBacktest.rejected, (state, action) =>
        failMutation(
          state,
          action.meta.requestId,
          action.meta.aborted,
          action.payload,
        ),
      )
      .addCase(createLive.pending, (state, action) =>
        startMutation(state, action.meta.requestId),
      )
      .addCase(createLive.rejected, (state, action) =>
        failMutation(
          state,
          action.meta.requestId,
          action.meta.aborted,
          action.payload,
        ),
      )
      .addCase(pauseLive.pending, (state, action) => {
        startMutation(state, action.meta.requestId);
        pushMutationKey(
          state,
          `live:${action.meta.arg}`,
          action.meta.requestId,
        );
      })
      .addCase(pauseLive.rejected, (state, action) => {
        failMutation(
          state,
          action.meta.requestId,
          action.meta.aborted,
          action.payload,
        );
        dropMutationKey(
          state,
          `live:${action.meta.arg}`,
          action.meta.requestId,
        );
      })
      .addCase(resumeLive.pending, (state, action) => {
        startMutation(state, action.meta.requestId);
        pushMutationKey(
          state,
          `live:${action.meta.arg}`,
          action.meta.requestId,
        );
      })
      .addCase(resumeLive.rejected, (state, action) => {
        failMutation(
          state,
          action.meta.requestId,
          action.meta.aborted,
          action.payload,
        );
        dropMutationKey(
          state,
          `live:${action.meta.arg}`,
          action.meta.requestId,
        );
      })
      .addCase(stopLive.pending, (state, action) => {
        startMutation(state, action.meta.requestId);
        pushMutationKey(
          state,
          `live:${action.meta.arg}`,
          action.meta.requestId,
        );
      })
      .addCase(stopLive.rejected, (state, action) => {
        failMutation(
          state,
          action.meta.requestId,
          action.meta.aborted,
          action.payload,
        );
        dropMutationKey(
          state,
          `live:${action.meta.arg}`,
          action.meta.requestId,
        );
      });

    builder
      .addCase(fetchStrategies.fulfilled, (state, action) => {
        if (state.activeOps.strategies !== action.meta.requestId) return;
        strategiesAdapter.setAll(state.strategies, action.payload.items);
        state.error = null;
        settleOp(state, "strategies");
      })
      .addCase(fetchVersions.fulfilled, (state, action) => {
        if (state.activeOps.versions !== action.meta.requestId) return;
        state.versionsByStrategy[action.payload.strategyId] = action.payload
          .items as unknown as Draft<PaperStrategyVersionDto>[];
        state.error = null;
        settleOp(state, "versions");
      })
      .addCase(fetchBacktest.fulfilled, (state, action) => {
        if (state.activeOps.backtest !== action.meta.requestId) return;
        backtestsAdapter.upsertOne(state.backtests, action.payload);
        state.error = null;
        settleOp(state, "backtest");
      })
      .addCase(fetchBacktests.fulfilled, (state, action) => {
        if (state.activeOps.backtest !== action.meta.requestId) return;
        // List rows carry placeholder report fields; never overwrite a full
        // report that was already loaded for the same run.
        const merged = action.payload.items.map((item) => {
          const existing = state.backtests.entities[item.id];
          return existing !== undefined &&
            (existing.metrics !== null || existing.equityCurve.length > 0)
            ? {
                ...item,
                metrics: existing.metrics,
                equityCurve: existing.equityCurve,
                gaps: existing.gaps,
                staleAssets: existing.staleAssets,
              }
            : item;
        });
        backtestsAdapter.setAll(state.backtests, merged);
        state.error = null;
        settleOp(state, "backtest");
      })
      .addCase(fetchLive.fulfilled, (state, action) => {
        if (state.activeOps.live !== action.meta.requestId) return;
        // A lifecycle acknowledgement after this read started invalidates it.
        if (state.liveReads[action.payload.id] !== action.meta.requestId)
          return;
        liveAdapter.upsertOne(state.live, action.payload);
        state.error = null;
        if (state.activeOps.live === action.meta.requestId) {
          state.activeOps.live = null;
          state.liveOpRunId = null;
          if (!isAnyActive(state)) state.status = "idle";
        }
      })
      .addCase(fetchLiveList.fulfilled, (state, action) => {
        if (state.activeOps.live !== action.meta.requestId) return;
        const merged = action.payload.items.map((item) => {
          const existing = state.live.entities[item.id];
          return existing !== undefined &&
            (existing.cash !== null ||
              existing.metrics !== null ||
              existing.equityCurve.length > 0)
            ? {
                ...item,
                cash: existing.cash,
                holdings: existing.holdings,
                lastMarketDataAt: existing.lastMarketDataAt,
                metrics: existing.metrics,
                equityCurve: existing.equityCurve,
                gaps: existing.gaps,
                staleAssets: existing.staleAssets,
              }
            : item;
        });
        liveAdapter.setAll(state.live, merged);
        state.error = null;
        if (state.activeOps.live === action.meta.requestId) {
          state.activeOps.live = null;
          state.liveOpRunId = null;
          if (!isAnyActive(state)) state.status = "idle";
        }
      })
      .addCase(fetchOrders.fulfilled, (state, action) => {
        if (state.activeOps.orders !== action.meta.requestId) return;
        const key = ledgerKey(action.meta.arg.kind, action.meta.arg.runId);
        const bucket = state.ordersByRun[key] ?? {
          items: [],
          nextCursor: null,
        };
        bucket.items =
          action.meta.arg.cursor === undefined
            ? [...action.payload.items]
            : [...bucket.items, ...action.payload.items];
        bucket.nextCursor = action.payload.nextCursor;
        state.ordersByRun[key] = bucket;
        state.error = null;
        settleOp(state, "orders");
      })
      .addCase(fetchFills.fulfilled, (state, action) => {
        if (state.activeOps.fills !== action.meta.requestId) return;
        const key = ledgerKey(action.meta.arg.kind, action.meta.arg.runId);
        const bucket = state.fillsByRun[key] ?? { items: [], nextCursor: null };
        bucket.items =
          action.meta.arg.cursor === undefined
            ? [...action.payload.items]
            : [...bucket.items, ...action.payload.items];
        bucket.nextCursor = action.payload.nextCursor;
        state.fillsByRun[key] = bucket;
        state.error = null;
        settleOp(state, "fills");
      })
      .addCase(createStrategy.fulfilled, (state, action) => {
        if (!state.activeMutations.includes(action.meta.requestId)) return;
        strategiesAdapter.upsertOne(state.strategies, action.payload);
        state.error = null;
        settleMutation(state, action.meta.requestId);
      })
      .addCase(updateStrategy.fulfilled, (state, action) => {
        if (!state.activeMutations.includes(action.meta.requestId)) return;
        // A later mutation for the same strategy (e.g. delete) supersedes
        // this response; applying it would resurrect stale state.
        if (
          isCurrentMutation(
            state,
            `strategy:${action.meta.arg.id}`,
            action.meta.requestId,
          )
        ) {
          sealMutationKey(state, `strategy:${action.meta.arg.id}`);
          strategiesAdapter.upsertOne(state.strategies, action.payload);
          state.error = null;
        } else {
          dropMutationKey(
            state,
            `strategy:${action.meta.arg.id}`,
            action.meta.requestId,
          );
        }
        settleMutation(state, action.meta.requestId);
      })
      .addCase(deleteStrategy.fulfilled, (state, action) => {
        if (!state.activeMutations.includes(action.meta.requestId)) return;
        if (
          isCurrentMutation(
            state,
            `strategy:${action.meta.arg}`,
            action.meta.requestId,
          )
        ) {
          sealMutationKey(state, `strategy:${action.meta.arg}`);
          strategiesAdapter.removeOne(state.strategies, action.payload);
          delete state.versionsByStrategy[action.payload];
          state.error = null;
        } else {
          dropMutationKey(
            state,
            `strategy:${action.meta.arg}`,
            action.meta.requestId,
          );
        }
        settleMutation(state, action.meta.requestId);
      })
      .addCase(createVersion.fulfilled, (state, action) => {
        if (!state.activeMutations.includes(action.meta.requestId)) return;
        if (
          !isCurrentMutation(
            state,
            `strategy:${action.meta.arg.strategyId}`,
            action.meta.requestId,
          )
        ) {
          dropMutationKey(
            state,
            `strategy:${action.meta.arg.strategyId}`,
            action.meta.requestId,
          );
          settleMutation(state, action.meta.requestId);
          return;
        }
        sealMutationKey(state, `strategy:${action.meta.arg.strategyId}`);
        const list = state.versionsByStrategy[action.payload.strategyId] ?? [];
        const rest = list.filter((v) => v.id !== action.payload.id);
        state.versionsByStrategy[action.payload.strategyId] = [
          ...rest,
          action.payload,
        ].sort(
          (a, b) => a.versionNo - b.versionNo,
        ) as unknown as Draft<PaperStrategyVersionDto>[];
        state.error = null;
        settleMutation(state, action.meta.requestId);
      })
      .addCase(submitBacktest.fulfilled, (state, action) => {
        if (!state.activeMutations.includes(action.meta.requestId)) return;
        backtestsAdapter.upsertOne(state.backtests, action.payload);
        state.error = null;
        settleMutation(state, action.meta.requestId);
      })
      .addCase(createLive.fulfilled, (state, action) => {
        if (!state.activeMutations.includes(action.meta.requestId)) return;
        liveAdapter.upsertOne(state.live, action.payload);
        state.error = null;
        settleMutation(state, action.meta.requestId);
      })
      .addCase(pauseLive.fulfilled, (state, action) => {
        if (!state.activeMutations.includes(action.meta.requestId)) return;
        if (
          isCurrentMutation(
            state,
            `live:${action.meta.arg}`,
            action.meta.requestId,
          )
        ) {
          sealMutationKey(state, `live:${action.meta.arg}`);
          // Invalidate only this run's read slot; another run's pending
          // read keeps its requestId and still applies.
          delete state.liveReads[action.payload.id];
          if (state.liveOpRunId === action.payload.id) {
            state.liveOpRunId = null;
            state.activeOps.live = null;
          }
          liveAdapter.upsertOne(state.live, action.payload);
          state.error = null;
        } else {
          dropMutationKey(
            state,
            `live:${action.meta.arg}`,
            action.meta.requestId,
          );
        }
        settleMutation(state, action.meta.requestId);
      })
      .addCase(resumeLive.fulfilled, (state, action) => {
        if (!state.activeMutations.includes(action.meta.requestId)) return;
        if (
          isCurrentMutation(
            state,
            `live:${action.meta.arg}`,
            action.meta.requestId,
          )
        ) {
          sealMutationKey(state, `live:${action.meta.arg}`);
          // Invalidate only this run's read slot; another run's pending
          // read keeps its requestId and still applies.
          delete state.liveReads[action.payload.id];
          if (state.liveOpRunId === action.payload.id) {
            state.liveOpRunId = null;
            state.activeOps.live = null;
          }
          liveAdapter.upsertOne(state.live, action.payload);
          state.error = null;
        } else {
          dropMutationKey(
            state,
            `live:${action.meta.arg}`,
            action.meta.requestId,
          );
        }
        settleMutation(state, action.meta.requestId);
      })
      .addCase(stopLive.fulfilled, (state, action) => {
        if (!state.activeMutations.includes(action.meta.requestId)) return;
        if (
          isCurrentMutation(
            state,
            `live:${action.meta.arg}`,
            action.meta.requestId,
          )
        ) {
          sealMutationKey(state, `live:${action.meta.arg}`);
          // Invalidate only this run's read slot; another run's pending
          // read keeps its requestId and still applies.
          delete state.liveReads[action.payload.id];
          if (state.liveOpRunId === action.payload.id) {
            state.liveOpRunId = null;
            state.activeOps.live = null;
          }
          liveAdapter.upsertOne(state.live, action.payload);
          state.error = null;
        } else {
          dropMutationKey(
            state,
            `live:${action.meta.arg}`,
            action.meta.requestId,
          );
        }
        settleMutation(state, action.meta.requestId);
      })
      // Private cache belongs to one account: logout (and a fresh explicit
      // sign-in) drops it, and a refresh answering for a different user
      // resets instead of leaking the previous account's reports.
      .addCase(logoutUser.pending, (state) => {
        resetPaperState(state, null);
      })
      .addCase(loginUser.fulfilled, (state, action) => {
        resetPaperState(state, action.payload.user.id);
      })
      .addCase(registerUser.fulfilled, (state, action) => {
        resetPaperState(state, action.payload.user.id);
      })
      .addCase(refreshSession.fulfilled, (state, action) => {
        if (
          state.sessionUserId !== null &&
          state.sessionUserId !== action.payload.user.id
        ) {
          resetPaperState(state, action.payload.user.id);
          return;
        }
        state.sessionUserId = action.payload.user.id;
      });
  },
});

export const paperReducer = paperSlice.reducer;

// --- Selectors -------------------------------------------------------------

interface PaperRoot {
  readonly paper: PaperFullState;
}

const selectStrategiesState = (state: PaperRoot) => state.paper.strategies;
const selectBacktestsState = (state: PaperRoot) => state.paper.backtests;
const selectLiveState = (state: PaperRoot) => state.paper.live;

export const {
  selectAll: selectAllStrategies,
  selectById: selectStrategyById,
} = strategiesAdapter.getSelectors(selectStrategiesState);
export const { selectAll: selectAllBacktests, selectById: selectBacktestById } =
  backtestsAdapter.getSelectors(selectBacktestsState);
export const { selectAll: selectAllLive, selectById: selectLiveById } =
  liveAdapter.getSelectors(selectLiveState);

export const selectVersionsFor =
  (strategyId: string) =>
  (state: PaperRoot): readonly PaperStrategyVersionDto[] =>
    state.paper.versionsByStrategy[strategyId] ?? [];

export const selectOrdersByRun =
  (kind: PaperLedgerKind, runId: string) =>
  (state: PaperRoot): LedgerBucket<PaperOrderDto> =>
    state.paper.ordersByRun[ledgerKey(kind, runId)] ?? {
      items: [],
      nextCursor: null,
    };

export const selectFillsByRun =
  (kind: PaperLedgerKind, runId: string) =>
  (state: PaperRoot): LedgerBucket<PaperFillDto> =>
    state.paper.fillsByRun[ledgerKey(kind, runId)] ?? {
      items: [],
      nextCursor: null,
    };

export const selectPaperStatus = (state: PaperRoot) => state.paper.status;
export const selectPaperError = (state: PaperRoot) => state.paper.error;
