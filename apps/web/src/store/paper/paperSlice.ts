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
import { refreshSession, type AuthState } from "../auth/authSlice.js";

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
  const token = api.getState().auth.token;
  if (token === null) {
    throw new HttpApiError(401, "Missing authentication", "no_token");
  }
  try {
    return await run(token, api.signal);
  } catch (err) {
    if (err instanceof HttpApiError && err.status === 401) {
      const action = await api.dispatch(refreshSession());
      if (refreshSession.fulfilled.match(action)) {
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

export const fetchVersions = thunk(
  "paper/fetchVersions",
  async (api, strategyId: string) => {
    const page = await withToken(api, (token, signal) =>
      listVersionsRequest(token, strategyId, { limit: 100 }, signal),
    );
    return { strategyId, items: page.items };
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
  | "strategies"
  | "versions"
  | "backtest"
  | "live"
  | "orders"
  | "fills"
  | "mutate";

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
  versionsByStrategy: Record<string, PaperStrategyVersionDto[]>;
  ordersByRun: Record<string, LedgerBucket<PaperOrderDto>>;
  fillsByRun: Record<string, LedgerBucket<PaperFillDto>>;
}

const initialState: PaperFullState = {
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
    mutate: null,
  },
  versionsByStrategy: {},
  ordersByRun: {},
  fillsByRun: {},
};

function isOpActive(state: Draft<PaperFullState>): boolean {
  return Object.values(state.activeOps).some((id) => id !== null);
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
      .addCase(fetchLive.pending, onPending("live"))
      .addCase(fetchLive.rejected, onRejected("live"))
      .addCase(fetchLiveList.pending, onPending("live"))
      .addCase(fetchLiveList.rejected, onRejected("live"))
      .addCase(fetchOrders.pending, onPending("orders"))
      .addCase(fetchOrders.rejected, onRejected("orders"))
      .addCase(fetchFills.pending, onPending("fills"))
      .addCase(fetchFills.rejected, onRejected("fills"))
      .addCase(createStrategy.pending, onPending("mutate"))
      .addCase(createStrategy.rejected, onRejected("mutate"))
      .addCase(updateStrategy.pending, onPending("mutate"))
      .addCase(updateStrategy.rejected, onRejected("mutate"))
      .addCase(deleteStrategy.pending, onPending("mutate"))
      .addCase(deleteStrategy.rejected, onRejected("mutate"))
      .addCase(createVersion.pending, onPending("mutate"))
      .addCase(createVersion.rejected, onRejected("mutate"))
      .addCase(submitBacktest.pending, onPending("mutate"))
      .addCase(submitBacktest.rejected, onRejected("mutate"))
      .addCase(createLive.pending, onPending("mutate"))
      .addCase(createLive.rejected, onRejected("mutate"))
      .addCase(pauseLive.pending, onPending("mutate"))
      .addCase(pauseLive.rejected, onRejected("mutate"))
      .addCase(resumeLive.pending, onPending("mutate"))
      .addCase(resumeLive.rejected, onRejected("mutate"))
      .addCase(stopLive.pending, onPending("mutate"))
      .addCase(stopLive.rejected, onRejected("mutate"));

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
        backtestsAdapter.setAll(state.backtests, action.payload.items);
        state.error = null;
        settleOp(state, "backtest");
      })
      .addCase(fetchLive.fulfilled, (state, action) => {
        if (state.activeOps.live !== action.meta.requestId) return;
        liveAdapter.upsertOne(state.live, action.payload);
        state.error = null;
        settleOp(state, "live");
      })
      .addCase(fetchLiveList.fulfilled, (state, action) => {
        if (state.activeOps.live !== action.meta.requestId) return;
        liveAdapter.setAll(state.live, action.payload.items);
        state.error = null;
        settleOp(state, "live");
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
        if (state.activeOps.mutate !== action.meta.requestId) return;
        strategiesAdapter.upsertOne(state.strategies, action.payload);
        state.error = null;
        settleOp(state, "mutate");
      })
      .addCase(updateStrategy.fulfilled, (state, action) => {
        if (state.activeOps.mutate !== action.meta.requestId) return;
        strategiesAdapter.upsertOne(state.strategies, action.payload);
        state.error = null;
        settleOp(state, "mutate");
      })
      .addCase(deleteStrategy.fulfilled, (state, action) => {
        if (state.activeOps.mutate !== action.meta.requestId) return;
        strategiesAdapter.removeOne(state.strategies, action.payload);
        delete state.versionsByStrategy[action.payload];
        state.error = null;
        settleOp(state, "mutate");
      })
      .addCase(createVersion.fulfilled, (state, action) => {
        if (state.activeOps.mutate !== action.meta.requestId) return;
        const list = state.versionsByStrategy[action.payload.strategyId] ?? [];
        const rest = list.filter((v) => v.id !== action.payload.id);
        state.versionsByStrategy[action.payload.strategyId] = [
          ...rest,
          action.payload,
        ].sort(
          (a, b) => a.versionNo - b.versionNo,
        ) as unknown as Draft<PaperStrategyVersionDto>[];
        state.error = null;
        settleOp(state, "mutate");
      })
      .addCase(submitBacktest.fulfilled, (state, action) => {
        if (state.activeOps.mutate !== action.meta.requestId) return;
        backtestsAdapter.upsertOne(state.backtests, action.payload);
        state.error = null;
        settleOp(state, "mutate");
      })
      .addCase(createLive.fulfilled, (state, action) => {
        if (state.activeOps.mutate !== action.meta.requestId) return;
        liveAdapter.upsertOne(state.live, action.payload);
        state.error = null;
        settleOp(state, "mutate");
      })
      .addCase(pauseLive.fulfilled, (state, action) => {
        if (state.activeOps.mutate !== action.meta.requestId) return;
        liveAdapter.upsertOne(state.live, action.payload);
        state.error = null;
        settleOp(state, "mutate");
      })
      .addCase(resumeLive.fulfilled, (state, action) => {
        if (state.activeOps.mutate !== action.meta.requestId) return;
        liveAdapter.upsertOne(state.live, action.payload);
        state.error = null;
        settleOp(state, "mutate");
      })
      .addCase(stopLive.fulfilled, (state, action) => {
        if (state.activeOps.mutate !== action.meta.requestId) return;
        liveAdapter.upsertOne(state.live, action.payload);
        state.error = null;
        settleOp(state, "mutate");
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
