import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
  type JSX,
} from "react";
import {
  Alert,
  AlertTitle,
  Button,
  Card,
  CardContent,
  Skeleton,
} from "@mui/material";
import { useParams } from "react-router-dom";
import type { ApiError } from "../api/client.ts";
import PageHeader from "../components/PageHeader.tsx";
import {
  FillsTable,
  MetricsTiles,
  OrdersTable,
  PaperBanner,
  RunAssumptions,
  UniverseDisclosure,
} from "../components/PaperPanels.tsx";
import { formatApiError } from "../lib/paper.ts";
import { useAppDispatch, useAppSelector } from "../store/hooks.ts";
import {
  fetchBacktest,
  fetchFills,
  fetchOrders,
  selectBacktestById,
  selectFillsByRun,
  selectOrdersByRun,
} from "../store/paper/paperSlice.js";

const EquityChart = lazy(() => import("../components/EquityChart.tsx"));

export default function BacktestDetail(): JSX.Element {
  const { id } = useParams();
  const dispatch = useAppDispatch();
  const run = useAppSelector((state) =>
    id === undefined ? undefined : selectBacktestById(state, id),
  );
  const orders = useAppSelector(selectOrdersByRun("backtests", id ?? ""));
  const fills = useAppSelector(selectFillsByRun("backtests", id ?? ""));
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const requests = useRef<{ abort: () => void }[]>([]);

  const load = useCallback(() => {
    if (id === undefined) return;
    for (const req of requests.current) req.abort();
    setLoadError(null);
    const main = dispatch(fetchBacktest(id));
    requests.current = [
      main,
      dispatch(fetchOrders({ kind: "backtests", runId: id })),
      dispatch(fetchFills({ kind: "backtests", runId: id })),
    ];
    void main.unwrap().catch((err: ApiError) => {
      if (err.code !== "aborted") setLoadError(err);
    });
  }, [dispatch, id]);

  useEffect(() => {
    load();
    return () => {
      for (const req of requests.current) req.abort();
      requests.current = [];
    };
  }, [load, attempt]);

  if (id === undefined) return <></>;

  if (loadError !== null && run === undefined) {
    return (
      <>
        <PageHeader title="Backtest" />
        <Alert
          severity="error"
          action={
            <Button
              color="inherit"
              size="small"
              onClick={() => setAttempt((n) => n + 1)}
            >
              Try again
            </Button>
          }
        >
          <AlertTitle>Backtest unavailable</AlertTitle>
          {formatApiError(loadError)}
        </Alert>
      </>
    );
  }

  if (run === undefined) {
    return (
      <>
        <PageHeader title="Backtest" caption="Loading backtest…" />
        <Card>
          <CardContent>
            <Skeleton width="40%" height={24} />
            <Skeleton variant="rounded" height={220} sx={{ mt: 2 }} />
          </CardContent>
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Backtest report"
        caption={`Simulated over ${run.dateFrom.slice(0, 10)} → ${run.dateTo.slice(0, 10)} at ${run.interval} candles.`}
      />
      <PaperBanner />

      {run.status === "failed" && run.failureReason !== null ? (
        <Alert severity="error" sx={{ mb: 2 }}>
          Backtest failed: {run.failureReason}
        </Alert>
      ) : null}

      {run.metrics !== null ? (
        <MetricsTiles metrics={run.metrics} />
      ) : (
        <Alert severity="info">
          No metrics yet — this backtest has not completed.
        </Alert>
      )}

      <Suspense
        fallback={
          <Card sx={{ mt: 2 }}>
            <CardContent>
              <Skeleton variant="rounded" height={300} />
            </CardContent>
          </Card>
        }
      >
        <EquityChart points={run.equityCurve} />
      </Suspense>

      {run.gaps.length > 0 || run.staleAssets.length > 0 ? (
        <Alert severity="warning" sx={{ mt: 2 }}>
          <AlertTitle>Data coverage</AlertTitle>
          {run.gaps.length > 0
            ? `${run.gaps.length} missing candles in the source series were reported as gaps, never filled in. `
            : ""}
          {run.staleAssets.length > 0
            ? `Stale assets: ${run.staleAssets.join(", ")}`
            : ""}
        </Alert>
      ) : null}

      <RunAssumptions
        startingBalance={run.startingBalance}
        feeBps={run.feeBps}
        slippageBps={run.slippageBps}
        interval={run.interval}
        dataSource={run.dataSource}
        dateFrom={run.dateFrom}
        dateTo={run.dateTo}
      />
      <UniverseDisclosure universe={run.universe} dataSource={run.dataSource} />

      <OrdersTable
        orders={orders.items}
        nextCursor={orders.nextCursor}
        onLoadMore={() => {
          if (orders.nextCursor !== null) {
            void dispatch(
              fetchOrders({
                kind: "backtests",
                runId: id,
                cursor: orders.nextCursor,
              }),
            );
          }
        }}
      />
      <FillsTable
        fills={fills.items}
        nextCursor={fills.nextCursor}
        onLoadMore={() => {
          if (fills.nextCursor !== null) {
            void dispatch(
              fetchFills({
                kind: "backtests",
                runId: id,
                cursor: fills.nextCursor,
              }),
            );
          }
        }}
      />
    </>
  );
}
