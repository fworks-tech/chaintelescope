import { useState, type JSX } from "react";
import {
  Alert,
  Button,
  Card,
  CardContent,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useNavigate, useSearchParams } from "react-router-dom";
import PageHeader from "../components/PageHeader.tsx";
import { PaperBanner } from "../components/PaperPanels.tsx";
import { formatApiError } from "../lib/paper.ts";
import {
  loginUser,
  registerUser,
  selectAuthError,
  selectAuthLoggingOut,
  selectAuthStatus,
} from "../store/auth/authSlice.js";
import { useAppDispatch, useAppSelector } from "../store/hooks.ts";

/** Only same-origin absolute paths are honored as post-login targets. */
function safeReturnTo(raw: string | null): string {
  if (raw !== null && raw.startsWith("/") && !raw.startsWith("//")) return raw;
  return "/";
}

export default function Login(): JSX.Element {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const error = useAppSelector(selectAuthError);
  const status = useAppSelector(selectAuthStatus);
  const loggingOut = useAppSelector(selectAuthLoggingOut);
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const submit = async () => {
    const thunk = mode === "login" ? loginUser : registerUser;
    const result = await dispatch(thunk({ email: email.trim(), password }));
    if (thunk.fulfilled.match(result)) {
      navigate(safeReturnTo(params.get("returnTo")), { replace: true });
    }
  };

  return (
    <>
      <PageHeader
        title={mode === "login" ? "Sign in" : "Create account"}
        caption="Sign in to manage private paper-trading strategies and simulations."
      />
      <PaperBanner />
      <Card sx={{ maxWidth: 440 }}>
        <CardContent>
          <Stack direction="row" spacing={1} sx={{ mb: 2 }}>
            <Button
              variant={mode === "login" ? "contained" : "outlined"}
              aria-label="Show sign-in form"
              aria-pressed={mode === "login"}
              onClick={() => setMode("login")}
            >
              Sign in
            </Button>
            <Button
              variant={mode === "register" ? "contained" : "outlined"}
              aria-label="Show create-account form"
              aria-pressed={mode === "register"}
              onClick={() => setMode("register")}
            >
              Create account
            </Button>
          </Stack>

          {error !== null ? (
            <Alert severity="error" sx={{ mb: 2 }} aria-label="Sign-in error">
              {formatApiError(error)}
            </Alert>
          ) : null}

          <Stack
            component="form"
            spacing={2}
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <TextField
              label="Email"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              fullWidth
            />
            <TextField
              label="Password"
              type="password"
              autoComplete={
                mode === "login" ? "current-password" : "new-password"
              }
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              fullWidth
            />
            <Button
              type="submit"
              variant="contained"
              disabled={status === "loading" || loggingOut}
            >
              {mode === "login" ? "Sign in" : "Create account"}
            </Button>
            <Typography variant="body2" sx={{ color: "text.secondary" }}>
              Access tokens stay in memory; the refresh cookie on this origin
              keeps you signed in across reloads.
            </Typography>
          </Stack>
        </CardContent>
      </Card>
    </>
  );
}
