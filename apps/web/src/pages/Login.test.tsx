import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HttpApiError } from "../api/client.js";
import { authReducer } from "../store/auth/authSlice.js";
import { newsReducer } from "../store/news/newsSlice.js";
import { paperReducer } from "../store/paper/paperSlice.js";
import { scansReducer } from "../store/scans/scansSlice.js";
import { uploadProgressReducer } from "../store/uploadProgress/uploadProgressSlice.js";
import { StoreProvider } from "../store/StoreProvider.tsx";
import Login from "./Login.tsx";

vi.mock("../api/client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client.js")>()),
  login: vi.fn(),
  register: vi.fn(),
}));

async function loadMocks() {
  const client = await import("../api/client.js");
  return {
    login: vi.mocked(client.login),
    register: vi.mocked(client.register),
  };
}

const session = {
  accessToken: "access-1",
  expiresIn: 900,
  user: { id: "u1", email: "a@b.co", role: "user" as const },
};

function renderLogin(entry = "/login?returnTo=/paper") {
  const store = configureStore({
    reducer: {
      auth: authReducer,
      news: newsReducer,
      paper: paperReducer,
      scans: scansReducer,
      uploadProgress: uploadProgressReducer,
    },
  });
  const view = render(
    <StoreProvider store={store}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/paper" element={<div>paper home</div>} />
          <Route path="/" element={<div>root home</div>} />
        </Routes>
      </MemoryRouter>
    </StoreProvider>,
  );
  return { ...view, store };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Login", () => {
  it("signs in and navigates to the return target", async () => {
    const { login } = await loadMocks();
    login.mockResolvedValueOnce(session);
    renderLogin();

    fireEvent.change(screen.getByLabelText(/Email/), {
      target: { value: "a@b.co" },
    });
    fireEvent.change(screen.getByLabelText(/Password/), {
      target: { value: "secret-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("paper home")).toBeInTheDocument();
    expect(login).toHaveBeenCalledWith(
      { email: "a@b.co", password: "secret-password" },
      expect.anything(),
    );
  });

  it("falls back to root for external return targets", async () => {
    const { login } = await loadMocks();
    login.mockResolvedValueOnce(session);
    renderLogin("/login?returnTo=https://evil.example/phish");

    fireEvent.change(screen.getByLabelText(/Email/), {
      target: { value: "a@b.co" },
    });
    fireEvent.change(screen.getByLabelText(/Password/), {
      target: { value: "secret-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("root home")).toBeInTheDocument();
  });

  it("shows the server error on bad credentials", async () => {
    const { login } = await loadMocks();
    login.mockRejectedValueOnce(
      new HttpApiError(401, "Invalid credentials", "invalid_credentials"),
    );
    renderLogin();

    fireEvent.change(screen.getByLabelText(/Email/), {
      target: { value: "a@b.co" },
    });
    fireEvent.change(screen.getByLabelText(/Password/), {
      target: { value: "wrong-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() =>
      expect(
        screen.getByRole("alert", { name: "Sign-in error" }),
      ).toHaveTextContent("Invalid credentials"),
    );
  });

  it("registers in create-account mode", async () => {
    const { register, login } = await loadMocks();
    register.mockResolvedValueOnce(session.user);
    login.mockResolvedValueOnce(session);
    renderLogin();

    fireEvent.click(
      screen.getByRole("button", { name: "Show create-account form" }),
    );
    fireEvent.change(screen.getByLabelText(/Email/), {
      target: { value: "new@b.co" },
    });
    fireEvent.change(screen.getByLabelText(/Password/), {
      target: { value: "secret-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    expect(await screen.findByText("paper home")).toBeInTheDocument();
    expect(register).toHaveBeenCalledWith(
      { email: "new@b.co", password: "secret-password" },
      expect.anything(),
    );
  });
});
