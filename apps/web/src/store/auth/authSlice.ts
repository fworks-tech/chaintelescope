import { createAsyncThunk, createSlice } from "@reduxjs/toolkit";
import type {
  AuthSessionResponse,
  AuthUser,
  LoginPayload,
} from "@chaintelescope/shared";
import {
  login as loginRequest,
  logout as logoutRequest,
  refreshSession as refreshRequest,
  register as registerRequest,
  toApiError,
  type ApiError,
} from "../../api/client.js";

/**
 * Session state: the access token lives in memory only (never web storage);
 * the HttpOnly refresh cookie re-mints it on load and on a 401 retry.
 *
 * Refresh tokens are single-use with family revocation on reuse, so:
 * - concurrent refreshes share one in-flight promise (single-flight) and
 *   every waiter receives the same new token;
 * - an anonymous bootstrap refresh runs at most once per document;
 * - completions are epoch-checked: a refresh that resolves after logout
 *   started cannot resurrect the session logout just cleared;
 * - only an explicit 401 clears an existing session — a transport failure
 *   keeps it and surfaces a retryable error instead.
 */

export const loginUser = createAsyncThunk<
  AuthSessionResponse,
  LoginPayload,
  { rejectValue: ApiError; state: { auth: AuthState } }
>(
  "auth/login",
  async (payload, { signal, rejectWithValue }) => {
    try {
      return await loginRequest(payload, signal);
    } catch (err) {
      return rejectWithValue(toApiError(err));
    }
  },
  // A sign-in racing a pending logout would lose its cookie/session to the
  // older logout response — block until logout settles.
  { condition: (_arg, { getState }) => !getState().auth.loggingOut },
);

export const registerUser = createAsyncThunk<
  AuthSessionResponse,
  LoginPayload,
  { rejectValue: ApiError; state: { auth: AuthState } }
>(
  "auth/register",
  async (payload, { signal, rejectWithValue }) => {
    try {
      // POST /auth/register returns the created user only (no session): sign
      // in with the same credentials so the slice always stores a real token.
      await registerRequest(payload, signal);
      return await loginRequest(payload, signal);
    } catch (err) {
      return rejectWithValue(toApiError(err));
    }
  },
  { condition: (_arg, { getState }) => !getState().auth.loggingOut },
);

let bootstrapAttempted = false;
let refreshInFlight: Promise<AuthSessionResponse> | null = null;

export const refreshSession = createAsyncThunk<
  AuthSessionResponse,
  void,
  { rejectValue: ApiError; state: { auth: AuthState } }
>(
  "auth/refresh",
  async (_arg, { rejectWithValue }) => {
    try {
      // No per-dispatch signal: the shared promise outlives any one waiter.
      refreshInFlight ??= refreshRequest().finally(() => {
        refreshInFlight = null;
      });
      return await refreshInFlight;
    } catch (err) {
      return rejectWithValue(toApiError(err));
    }
  },
  {
    condition: (_arg, { getState }) => {
      if (getState().auth.token !== null) return true;
      if (bootstrapAttempted) return false;
      bootstrapAttempted = true;
      return true;
    },
  },
);

export const logoutUser = createAsyncThunk(
  "auth/logout",
  async (_arg, { signal }) => {
    try {
      await logoutRequest(signal);
    } catch {
      // Local session ends either way; a dead network must not strand it.
    }
  },
);

export interface AuthState {
  token: string | null;
  user: AuthUser | null;
  status: "idle" | "loading" | "error";
  error: ApiError | null;
  /** True once a bootstrap refresh settled; gates the protected routes. */
  bootstrapped: boolean;
  /** Bumped on logout: completions from older epochs are ignored. */
  epoch: number;
  /** True while a logout request is in flight; sign-in waits for it. */
  loggingOut: boolean;
  /** Session epoch captured when each auth request started, by requestId. */
  pendingEpochs: Record<string, number>;
}

const initialState: AuthState = {
  token: null,
  user: null,
  status: "idle",
  error: null,
  bootstrapped: false,
  epoch: 0,
  loggingOut: false,
  pendingEpochs: {},
};

function clearSession(state: AuthState): void {
  state.token = null;
  state.user = null;
}

const authSlice = createSlice({
  name: "auth",
  initialState,
  reducers: {
    clearSession(state) {
      clearSession(state);
      state.epoch += 1;
      state.loggingOut = false;
      state.bootstrapped = true;
      state.status = "idle";
      state.error = null;
    },
  },
  extraReducers: (builder) => {
    const pending =
      (isLogout: boolean) =>
      (state: AuthState, action: { meta: { requestId: string } }) => {
        if (isLogout) {
          // Invalidate everything in flight and clear immediately: a slow
          // refresh must not resurrect the session behind the user's back.
          // Pending records stay: their epoch no longer matches, so their
          // completions are ignored whenever they eventually land.
          state.epoch += 1;
          state.loggingOut = true;
          clearSession(state);
          state.bootstrapped = true;
          state.status = "idle";
          state.error = null;
          return;
        }
        state.status = "loading";
        state.error = null;
        state.pendingEpochs[action.meta.requestId] = state.epoch;
      };

    const fulfilled = (
      state: AuthState,
      action: {
        payload: { accessToken: string; user: AuthUser };
        meta: { requestId: string };
      },
    ) => {
      const startedEpoch = state.pendingEpochs[action.meta.requestId];
      if (startedEpoch !== undefined && startedEpoch !== state.epoch) return;
      delete state.pendingEpochs[action.meta.requestId];
      state.token = action.payload.accessToken;
      state.user = action.payload.user;
      state.status = "idle";
      state.error = null;
      state.bootstrapped = true;
    };

    const rejected =
      (isRefresh: boolean) =>
      (
        state: AuthState,
        action: {
          payload?: ApiError;
          meta: { requestId: string; aborted: boolean };
        },
      ) => {
        const startedEpoch = state.pendingEpochs[action.meta.requestId];
        if (startedEpoch !== undefined && startedEpoch !== state.epoch) return;
        delete state.pendingEpochs[action.meta.requestId];
        state.bootstrapped = true;
        if (action.meta.aborted) {
          state.status = "idle";
          return;
        }
        // Only an explicit unauthenticated response ends a session; transport
        // failures keep it so a retry can recover without signing in again.
        if (action.payload?.status === 401) {
          clearSession(state);
          if (isRefresh) {
            // Another auth request still in flight owns status/error; a
            // settling refresh must not clobber its loading state or error.
            if (Object.keys(state.pendingEpochs).length > 0) return;
            // No cookie at all (anonymous bootstrap): the expected state,
            // not a form error to render.
            if (action.payload.code === "missing_refresh_token") {
              state.status = "idle";
              state.error = null;
              return;
            }
            // A cookie existed but is dead/revoked/reused: the session is
            // gone — say so generically, without echoing server internals.
            state.status = "error";
            state.error = {
              code: "session_expired",
              message: "Your session has expired. Please sign in again.",
              status: 401,
            };
            return;
          }
        }
        state.status = "error";
        state.error = action.payload ?? {
          code: "network",
          message: "API unreachable",
        };
      };

    builder
      .addCase(loginUser.pending, pending(false))
      .addCase(registerUser.pending, pending(false))
      .addCase(refreshSession.pending, pending(false))
      .addCase(logoutUser.pending, pending(true))
      .addCase(loginUser.fulfilled, fulfilled)
      .addCase(registerUser.fulfilled, fulfilled)
      .addCase(refreshSession.fulfilled, fulfilled)
      .addCase(loginUser.rejected, rejected(false))
      .addCase(registerUser.rejected, rejected(false))
      .addCase(refreshSession.rejected, rejected(true))
      .addCase(logoutUser.fulfilled, (state) => {
        state.loggingOut = false;
        clearSession(state);
        state.status = "idle";
        state.error = null;
        state.bootstrapped = true;
      });
  },
});

export const authReducer = authSlice.reducer;
export const { clearSession: clearSessionAction } = authSlice.actions;

export const selectAccessToken = (state: { auth: AuthState }) =>
  state.auth.token;
export const selectAuthUser = (state: { auth: AuthState }) => state.auth.user;
export const selectAuthStatus = (state: { auth: AuthState }) =>
  state.auth.status;
export const selectAuthError = (state: { auth: AuthState }) => state.auth.error;
export const selectAuthBootstrapped = (state: { auth: AuthState }) =>
  state.auth.bootstrapped;
export const selectAuthLoggingOut = (state: { auth: AuthState }) =>
  state.auth.loggingOut;
export const selectIsAuthenticated = (state: { auth: AuthState }) =>
  typeof state.auth.token === "string" && state.auth.token.length > 0;
