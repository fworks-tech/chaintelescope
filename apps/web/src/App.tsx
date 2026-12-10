import { useEffect } from "react";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import Layout from "./components/Layout.tsx";
import ProtectedRoute from "./components/ProtectedRoute.tsx";
import BacktestDetail from "./pages/BacktestDetail.tsx";
import Dashboard from "./pages/Dashboard.tsx";
import LiveDetail from "./pages/LiveDetail.tsx";
import Login from "./pages/Login.tsx";
import News from "./pages/News.tsx";
import NotFound from "./pages/NotFound.tsx";
import Paper from "./pages/Paper.tsx";
import Placeholder from "./pages/Placeholder.tsx";
import StrategyBuilder from "./pages/StrategyBuilder.tsx";
import { refreshSession } from "./store/auth/authSlice.js";
import { useAppDispatch } from "./store/hooks.ts";

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { index: true, element: <Dashboard /> },
      {
        path: "news",
        element: <News />,
      },
      {
        path: "alerts",
        element: (
          <Placeholder
            title="Alerts"
            description="Threshold and momentum alerts for the assets you track."
          />
        ),
      },
      {
        path: "risk",
        element: (
          <Placeholder
            title="Risk"
            description="Concentration and volatility view across the watchlist."
          />
        ),
      },
      {
        path: "newsletter",
        element: (
          <Placeholder
            title="Newsletter"
            description="Weekly digest subscriptions and delivery preferences."
          />
        ),
      },
      { path: "login", element: <Login /> },
      {
        path: "paper",
        element: (
          <ProtectedRoute>
            <Paper />
          </ProtectedRoute>
        ),
      },
      {
        path: "paper/strategies/:id/builder",
        element: (
          <ProtectedRoute>
            <StrategyBuilder />
          </ProtectedRoute>
        ),
      },
      {
        path: "paper/backtests/:id",
        element: (
          <ProtectedRoute>
            <BacktestDetail />
          </ProtectedRoute>
        ),
      },
      {
        path: "paper/live/:id",
        element: (
          <ProtectedRoute>
            <LiveDetail />
          </ProtectedRoute>
        ),
      },
      { path: "*", element: <NotFound /> },
    ],
  },
]);

export default function App() {
  const dispatch = useAppDispatch();
  // Re-mint the access token from the refresh cookie once on boot; the thunk
  // condition dedupes StrictMode remounts so the cookie rotates only once.
  useEffect(() => {
    void dispatch(refreshSession());
  }, [dispatch]);
  return <RouterProvider router={router} />;
}
