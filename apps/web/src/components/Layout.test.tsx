import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { authReducer } from "../store/auth/authSlice.js";
import { newsReducer } from "../store/news/newsSlice.js";
import { paperReducer } from "../store/paper/paperSlice.js";
import { scansReducer } from "../store/scans/scansSlice.js";
import { StoreProvider } from "../store/StoreProvider.tsx";
import { uploadProgressReducer } from "../store/uploadProgress/uploadProgressSlice.js";
import Layout from "./Layout.tsx";

vi.mock("../api/client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client.js")>()),
  logout: vi.fn(),
}));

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

function renderLayout(store = makeStore()) {
  return render(
    <StoreProvider store={store}>
      <MemoryRouter initialEntries={["/"]}>
        <Layout />
      </MemoryRouter>
    </StoreProvider>,
  );
}

function seedLogin(store: ReturnType<typeof makeStore>) {
  store.dispatch({
    type: "auth/login/fulfilled",
    payload: {
      accessToken: "tok",
      expiresIn: 900,
      user: { id: "u1", email: "a@b.co", role: "user" },
    },
    meta: { arg: { email: "a@b.co", password: "pw" }, requestId: "r" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Layout", () => {
  it("renders all page links including paper trading", () => {
    renderLayout();
    for (const label of [
      "Dashboard",
      "News",
      "Paper trading",
      "Alerts",
      "Risk",
      "Newsletter",
    ]) {
      expect(screen.getByRole("link", { name: label })).toBeInTheDocument();
    }
  });

  it("marks the current page with aria-current", () => {
    render(
      <StoreProvider store={makeStore()}>
        <MemoryRouter initialEntries={["/news"]}>
          <Layout />
        </MemoryRouter>
      </StoreProvider>,
    );
    expect(screen.getByRole("link", { name: "News" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "Dashboard" })).not.toHaveAttribute(
      "aria-current",
    );
  });

  it("offers sign-in when anonymous", () => {
    renderLayout();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/login",
    );
  });

  it("shows the signed-in email and logs out through the API", async () => {
    const client = await import("../api/client.js");
    vi.mocked(client.logout).mockResolvedValueOnce(undefined);
    const store = makeStore();
    seedLogin(store);
    renderLayout(store);

    expect(screen.getByText("a@b.co")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));

    await waitFor(() =>
      expect(screen.getByRole("link", { name: "Sign in" })).toBeInTheDocument(),
    );
    expect(vi.mocked(client.logout)).toHaveBeenCalled();
  });
});
