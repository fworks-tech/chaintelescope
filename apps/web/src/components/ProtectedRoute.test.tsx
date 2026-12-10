import { render, screen } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { authReducer, loginUser } from "../store/auth/authSlice.js";
import { newsReducer } from "../store/news/newsSlice.js";
import { paperReducer } from "../store/paper/paperSlice.js";
import { scansReducer } from "../store/scans/scansSlice.js";
import { uploadProgressReducer } from "../store/uploadProgress/uploadProgressSlice.js";
import { StoreProvider } from "../store/StoreProvider.tsx";
import ProtectedRoute from "./ProtectedRoute.tsx";

function makeStore() {
  return configureStore({
    reducer: {
      auth: authReducer,
      news: newsReducer,
      paper: paperReducer,
      scans: scansReducer,
      uploadProgress: uploadProgressReducer,
    },
  });
}

function renderGuarded(store: ReturnType<typeof makeStore>) {
  return render(
    <StoreProvider store={store}>
      <MemoryRouter initialEntries={["/paper"]}>
        <Routes>
          <Route
            path="/paper"
            element={
              <ProtectedRoute>
                <div>protected content</div>
              </ProtectedRoute>
            }
          />
          <Route path="/login" element={<div>login page</div>} />
        </Routes>
      </MemoryRouter>
    </StoreProvider>,
  );
}

describe("ProtectedRoute", () => {
  it("shows a checking state before bootstrap settles", () => {
    renderGuarded(makeStore());
    expect(screen.getByText(/Checking your session/i)).toBeInTheDocument();
  });

  it("redirects anonymous bootstrapped users to login with returnTo", async () => {
    const store = makeStore();
    store.dispatch({
      type: "auth/refresh/rejected",
      meta: { aborted: false },
      payload: { code: "no_token", message: "none", status: 401 },
    });
    renderGuarded(store);
    expect(await screen.findByText("login page")).toBeInTheDocument();
  });

  it("renders children when authenticated", async () => {
    const store = makeStore();
    store.dispatch({
      type: "auth/login/fulfilled",
      payload: {
        accessToken: "tok",
        expiresIn: 900,
        user: { id: "u1", email: "a@b.co", role: "user" },
      },
      meta: { arg: { email: "a@b.co", password: "pw" }, requestId: "r" },
    });
    renderGuarded(store);
    expect(screen.getByText("protected content")).toBeInTheDocument();
    expect(loginUser).toBeDefined();
  });
});
