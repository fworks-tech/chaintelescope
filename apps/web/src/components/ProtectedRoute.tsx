import type { JSX, ReactNode } from "react";
import { Skeleton } from "@mui/material";
import { Navigate, useLocation } from "react-router-dom";
import {
  selectAccessToken,
  selectAuthBootstrapped,
} from "../store/auth/authSlice.js";
import { useAppSelector } from "../store/hooks.ts";

/**
 * Gates authenticated surfaces (paper trading): while the bootstrap refresh
 * is unsettled show a checking state instead of flashing the login page;
 * anonymous users go to /login with their target preserved.
 */
export default function ProtectedRoute({
  children,
}: {
  readonly children: ReactNode;
}): JSX.Element {
  const bootstrapped = useAppSelector(selectAuthBootstrapped);
  const token = useAppSelector(selectAccessToken);
  const location = useLocation();

  if (!bootstrapped) {
    return (
      <>
        <p>Checking your session…</p>
        <Skeleton variant="rounded" height={120} />
      </>
    );
  }
  if (token === null) {
    const returnTo = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?returnTo=${returnTo}`} replace />;
  }
  return <>{children}</>;
}
