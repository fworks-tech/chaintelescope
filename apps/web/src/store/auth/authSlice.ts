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
 */

export const loginUser = createAsyncThunk<
  AuthSessionResponse,
  LoginPayload,
  { rejectValue: ApiError }
>("auth/login", async (payload, { signal, rejectWithValue }) => {
  try {
    return await loginRequest(payload, signal);
  } catch (err) {
    return rejectWithValue(toApiError(err));
  }
});

export const registerUser = createAsyncThunk<
  AuthSessionResponse,
  LoginPayload,
  { rejectValue: ApiError }
>("auth/register", async (payload, { signal, rejectWithValue }) => {
  try {
    return await registerRequest(payload, signal);
  } catch (err) {
    return rejectWithValue(toApiError(err));
  }
});

let bootstrapAttempted = false;

export const refreshSession = createAsyncThunk<
  AuthSessionResponse,
  void,
  { rejectValue: ApiError; state: { auth: AuthState } }
>(
  "auth/refresh",
  async (_arg, { signal, rejectWithValue }) => {
    try {
      return await refreshRequest(signal);
    } catch (err) {
      return rejectWithValue(toApiError(err));
    }
  },
  // StrictMode remounts must not rotate the anonymous bootstrap cookie
  // twice (replaying a rotated token revokes the family server-side), but a
  // 401 retry while signed in must always be allowed through.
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
}

const initialState: AuthState = {
  token: null,
  user: null,
  status: "idle",
  error: null,
  bootstrapped: false,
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
      state.bootstrapped = true;
      state.status = "idle";
      state.error = null;
    },
  },
  extraReducers: (builder) => {
    const pending = (state: AuthState) => {
      state.status = "loading";
      state.error = null;
    };
    const fulfilled = (
      state: AuthState,
      action: { payload: { accessToken: string; user: AuthUser } },
    ) => {
      state.token = action.payload.accessToken;
      state.user = action.payload.user;
      state.status = "idle";
      state.error = null;
      state.bootstrapped = true;
    };
    const rejected = (
      state: AuthState,
      action: { payload?: ApiError; meta: { aborted: boolean } },
    ) => {
      clearSession(state);
      state.bootstrapped = true;
      if (action.meta.aborted) {
        state.status = "idle";
        return;
      }
      state.status = "error";
      state.error = action.payload ?? {
        code: "network",
        message: "API unreachable",
      };
    };
    builder
      .addCase(loginUser.pending, pending)
      .addCase(registerUser.pending, pending)
      .addCase(refreshSession.pending, pending)
      .addCase(loginUser.fulfilled, fulfilled)
      .addCase(registerUser.fulfilled, fulfilled)
      .addCase(refreshSession.fulfilled, fulfilled)
      .addCase(loginUser.rejected, rejected)
      .addCase(registerUser.rejected, rejected)
      .addCase(refreshSession.rejected, rejected)
      .addCase(logoutUser.fulfilled, (state) => {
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
export const selectIsAuthenticated = (state: { auth: AuthState }) =>
  state.auth.token !== null;
