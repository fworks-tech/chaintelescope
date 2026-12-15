import { configureStore } from "@reduxjs/toolkit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HttpApiError } from "../../api/client.js";
import {
  authReducer,
  loginUser,
  logoutUser,
  refreshSession,
  registerUser,
  selectAccessToken,
  selectAuthBootstrapped,
  selectAuthUser,
  selectIsAuthenticated,
} from "./authSlice.js";

vi.mock("../../api/client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client.js")>()),
  login: vi.fn(),
  register: vi.fn(),
  refreshSession: vi.fn(),
  logout: vi.fn(),
}));

async function loadMocks() {
  const client = await import("../../api/client.js");
  return {
    login: vi.mocked(client.login),
    register: vi.mocked(client.register),
    refreshSession: vi.mocked(client.refreshSession),
    logout: vi.mocked(client.logout),
  };
}

const session = {
  accessToken: "access-1",
  expiresIn: 900,
  user: { id: "u1", email: "a@b.co", role: "user" as const },
};

function makeStore() {
  return configureStore({ reducer: { auth: authReducer } });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("auth store", () => {
  it("stores the access token in memory on login", async () => {
    const { login } = await loadMocks();
    login.mockResolvedValueOnce(session);
    const store = makeStore();

    await store.dispatch(loginUser({ email: "a@b.co", password: "pw" }));

    expect(selectAccessToken(store.getState())).toBe("access-1");
    expect(selectAuthUser(store.getState())?.email).toBe("a@b.co");
    expect(selectIsAuthenticated(store.getState())).toBe(true);
    expect(selectAuthBootstrapped(store.getState())).toBe(true);
    expect(login).toHaveBeenCalledWith(
      { email: "a@b.co", password: "pw" },
      expect.anything(),
    );
  });

  it("registers then signs in, because register returns no session", async () => {
    const { register, login } = await loadMocks();
    register.mockResolvedValueOnce(session.user);
    login.mockResolvedValueOnce(session);
    const store = makeStore();

    await store.dispatch(registerUser({ email: "a@b.co", password: "pw" }));

    expect(register).toHaveBeenCalledOnce();
    expect(login).toHaveBeenCalledWith(
      { email: "a@b.co", password: "pw" },
      expect.anything(),
    );
    expect(selectAccessToken(store.getState())).toBe("access-1");
    expect(selectAuthUser(store.getState())?.email).toBe("a@b.co");
  });

  it("bootstraps anonymous when refresh has no cookie", async () => {
    const { refreshSession: refresh } = await loadMocks();
    refresh.mockRejectedValueOnce(
      new HttpApiError(
        401,
        "Refresh token cookie is missing",
        "missing_refresh_token",
      ),
    );
    const store = makeStore();

    await store.dispatch(refreshSession());

    expect(selectAccessToken(store.getState())).toBeNull();
    expect(selectAuthBootstrapped(store.getState())).toBe(true);
    expect(selectIsAuthenticated(store.getState())).toBe(false);
    // Anonymous bootstrap is not an error: the login form must stay clean.
    expect(store.getState().auth.error).toBeNull();
    expect(store.getState().auth.status).toBe("idle");
  });

  it("clears the session on logout even when the request fails", async () => {
    const { login, logout } = await loadMocks();
    login.mockResolvedValueOnce(session);
    logout.mockRejectedValueOnce(new TypeError("fetch failed"));
    const store = makeStore();
    await store.dispatch(loginUser({ email: "a@b.co", password: "pw" }));

    await store.dispatch(logoutUser());

    expect(selectAccessToken(store.getState())).toBeNull();
    expect(selectAuthUser(store.getState())).toBeNull();
    expect(selectAuthBootstrapped(store.getState())).toBe(true);
  });

  it("keeps the login error for the form to render", async () => {
    const { login } = await loadMocks();
    login.mockRejectedValueOnce(
      new HttpApiError(401, "Invalid credentials", "invalid_credentials"),
    );
    const store = makeStore();

    await store.dispatch(loginUser({ email: "a@b.co", password: "wrong" }));

    const state = store.getState();
    expect(selectIsAuthenticated(state)).toBe(false);
    expect(state.auth.error).toMatchObject({
      code: "invalid_credentials",
      status: 401,
    });
  });

  it("keeps a register 401 visible to the form", async () => {
    const { register } = await loadMocks();
    register.mockRejectedValueOnce(
      new HttpApiError(401, "Invalid credentials", "invalid_credentials"),
    );
    const store = makeStore();

    await store.dispatch(registerUser({ email: "a@b.co", password: "pw" }));

    expect(store.getState().auth.error).toMatchObject({
      code: "invalid_credentials",
      status: 401,
    });
    expect(selectIsAuthenticated(store.getState())).toBe(false);
  });
});

describe("auth refresh races", () => {
  it("shares one in-flight refresh between concurrent waiters", async () => {
    const { login, refreshSession: refresh } = await loadMocks();
    login.mockResolvedValueOnce(session);
    let resolveRefresh!: (v: typeof session) => void;
    refresh.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRefresh = resolve;
      }),
    );
    const store = makeStore();
    await store.dispatch(loginUser({ email: "a@b.co", password: "pw" }));

    const first = store.dispatch(refreshSession());
    const second = store.dispatch(refreshSession());
    resolveRefresh({ ...session, accessToken: "access-2" });
    await Promise.all([first, second]);

    expect(refresh).toHaveBeenCalledOnce();
    expect(selectAccessToken(store.getState())).toBe("access-2");
  });

  it("ignores a refresh that resolves after logout", async () => {
    const { login, logout, refreshSession: refresh } = await loadMocks();
    login.mockResolvedValueOnce(session);
    logout.mockResolvedValueOnce(undefined);
    let resolveRefresh!: (v: typeof session) => void;
    refresh.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRefresh = resolve;
      }),
    );
    const store = makeStore();
    await store.dispatch(loginUser({ email: "a@b.co", password: "pw" }));

    const refreshing = store.dispatch(refreshSession());
    await store.dispatch(logoutUser());
    resolveRefresh(session);
    await refreshing;

    expect(selectAccessToken(store.getState())).toBeNull();
    expect(selectAuthUser(store.getState())).toBeNull();
  });

  it("preserves the session on a transport refresh failure", async () => {
    const { login, refreshSession: refresh } = await loadMocks();
    login.mockResolvedValueOnce(session);
    refresh.mockRejectedValueOnce(new TypeError("fetch failed"));
    const store = makeStore();
    await store.dispatch(loginUser({ email: "a@b.co", password: "pw" }));

    await store.dispatch(refreshSession());

    expect(selectAccessToken(store.getState())).toBe("access-1");
    expect(store.getState().auth.error).toMatchObject({ code: "network" });
  });

  it("clears the session on an explicit 401 refresh rejection", async () => {
    const { login, refreshSession: refresh } = await loadMocks();
    login.mockResolvedValueOnce(session);
    refresh.mockRejectedValueOnce(
      new HttpApiError(401, "reuse detected", "refresh_token_reuse"),
    );
    const store = makeStore();
    await store.dispatch(loginUser({ email: "a@b.co", password: "pw" }));

    await store.dispatch(refreshSession());

    // Dead/reused cookie: session gone, generic expired message (no server
    // internals echoed), unlike the silent missing-cookie bootstrap.
    expect(selectAccessToken(store.getState())).toBeNull();
    expect(store.getState().auth.error).toMatchObject({
      code: "session_expired",
      status: 401,
    });
    expect(store.getState().auth.status).toBe("error");
  });

  it("does not clobber a concurrent login with a refresh 401", async () => {
    const { login, refreshSession: refresh } = await loadMocks();
    login.mockResolvedValueOnce(session);
    const store = makeStore();
    await store.dispatch(loginUser({ email: "a@b.co", password: "pw" }));

    let rejectLogin!: (err: unknown) => void;
    login.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectLogin = reject;
      }),
    );
    refresh.mockRejectedValueOnce(
      new HttpApiError(401, "reuse detected", "refresh_token_reuse"),
    );
    const loggingIn = store.dispatch(
      loginUser({ email: "a@b.co", password: "pw" }),
    );
    await store.dispatch(refreshSession());

    // Login still owns the surface: still loading, no error yet.
    expect(store.getState().auth.status).toBe("loading");
    expect(store.getState().auth.error).toBeNull();

    rejectLogin(
      new HttpApiError(401, "Invalid credentials", "invalid_credentials"),
    );
    await loggingIn;
    expect(store.getState().auth.error).toMatchObject({
      code: "invalid_credentials",
    });
  });

  it("ignores a refresh 401 that rejects after logout", async () => {
    const { login, logout, refreshSession: refresh } = await loadMocks();
    login.mockResolvedValueOnce(session);
    logout.mockResolvedValueOnce(undefined);
    let rejectRefresh!: (err: unknown) => void;
    refresh.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectRefresh = reject;
      }),
    );
    const store = makeStore();
    await store.dispatch(loginUser({ email: "a@b.co", password: "pw" }));

    const refreshing = store.dispatch(refreshSession());
    await store.dispatch(logoutUser());
    rejectRefresh(
      new HttpApiError(
        401,
        "Refresh token cookie is missing",
        "missing_refresh_token",
      ),
    );
    await refreshing;

    expect(selectAccessToken(store.getState())).toBeNull();
    expect(store.getState().auth.error).toBeNull();
    expect(store.getState().auth.status).toBe("idle");
  });
});

describe("logout settling", () => {
  it("blocks sign-in while logout is still pending", async () => {
    const { login, logout } = await loadMocks();
    login.mockResolvedValueOnce(session);
    let resolveLogout!: (v: undefined) => void;
    logout.mockReturnValueOnce(
      new Promise<undefined>((resolve) => {
        resolveLogout = resolve;
      }),
    );
    const store = makeStore();
    await store.dispatch(loginUser({ email: "a@b.co", password: "pw" }));

    const loggingOut = store.dispatch(logoutUser());
    expect(store.getState().auth.loggingOut).toBe(true);
    expect(selectAccessToken(store.getState())).toBeNull();

    await store.dispatch(loginUser({ email: "a@b.co", password: "pw" }));
    expect(login).toHaveBeenCalledOnce();
    expect(selectAccessToken(store.getState())).toBeNull();

    resolveLogout(undefined);
    await loggingOut;
    expect(store.getState().auth.loggingOut).toBe(false);
  });
});
