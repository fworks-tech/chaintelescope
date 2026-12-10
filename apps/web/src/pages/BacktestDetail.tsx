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
import { formatApiError, isAbortError } from "../lib/paper.ts";
import { useAppDispatch, useAppSelector } from "../store/hooks.ts";
import {
  fetchBacktest,
  fetchFills,
  fetchOrders,
  selectBacktestById,
  type FetchLedgerArgs,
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
  const [ordersError, setOrdersError] = useState<ApiError | null>(null);
  const [fillsError, setFillsError] = useState<ApiError | null>(null);
  // Exact args of the failed ledger request: Retry replays those, so a
  // failed first page never masquerades as a cursor page (and vice versa).
  const [failedOrdersArgs, setFailedOrdersArgs] =
    useState<FetchLedgerArgs | null>(null);
  const [failedFillsArgs, setFailedFillsArgs] =
    useState<FetchLedgerArgs | null>(null);
  const [attempt, setAttempt] = useState(0);
  const requests = useRef<{ abort: () => void }[]>([]);

  // Track in-flight requests and prune each one as it settles, so retries
  // and cursor pages never accumulate settled promises.
  const track = useCallback(<T extends { abort: () => void }>(req: T): T => {
    requests.current.push(req);
    const prune = () => {
      requests.current = requests.current.filter((r) => r !== req);
    };
    void (req as unknown as Promise<unknown>).then(prune, prune);
    return req;
  }, []);

  const runOrders = useCallback(
    (args: FetchLedgerArgs) => {
      const req = track(dispatch(fetchOrders(args)));
      void req
        .unwrap()
        .then(() => {
          setOrdersError(null);
          setFailedOrdersArgs(null);
        })
        .catch((err: unknown) => {
          if (!isAbortError(err)) {
            setOrdersError(err as ApiError);
            setFailedOrdersArgs(args);
          }
        });
    },
    [dispatch, track],
  );

  const runFills = useCallback(
    (args: FetchLedgerArgs) => {
      const req = track(dispatch(fetchFills(args)));
      void req
        .unwrap()
        .then(() => {
          setFillsError(null);
          setFailedFillsArgs(null);
        })
        .catch((err: unknown) => {
          if (!isAbortError(err)) {
            setFillsError(err as ApiError);
            setFailedFillsArgs(args);
          }
        });
    },
    [dispatch, track],
  );

  const loadLedger = useCallback(() => {
    if (id === undefined) return;
    setOrdersError(null);
    setFillsError(null);
    runOrders({ kind: "backtests", runId: id });
    runFills({ kind: "backtests", runId: id });
  }, [id, runOrders, runFills]);

  const loadMoreOrders = useCallback(() => {
    if (id === undefined || orders.nextCursor === null) return;
    runOrders({ kind: "backtests", runId: id, cursor: orders.nextCursor });
  }, [id, orders.nextCursor, runOrders]);

  const loadMoreFills = useCallback(() => {
    if (id === undefined || fills.nextCursor === null) return;
    runFills({ kind: "backtests", runId: id, cursor: fills.nextCursor });
  }, [id, fills.nextCursor, runFills]);

  const retryOrders = () =>
    failedOrdersArgs !== null ? runOrders(failedOrdersArgs) : loadLedger();
  const retryFills = () =>
    failedFillsArgs !== null ? runFills(failedFillsArgs) : loadLedger();

  const load = useCallback(() => {
    if (id === undefined) return;
    for (const req of requests.current) req.abort();
    setLoadError(null);
    const main = track(dispatch(fetchBacktest(id)));
    void main.unwrap().catch((err: unknown) => {
      if (!isAbortError(err)) setLoadError(err as ApiError);
    });
    loadLedger();
  }, [dispatch, id, loadLedger]);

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

      {ordersError !== null ? (
        <Alert
          severity="error"
          sx={{ mt: 2 }}
          action={
            <Button color="inherit" size="small" onClick={retryOrders}>
              Retry orders
            </Button>
          }
        >
          Orders unavailable: {formatApiError(ordersError)}
        </Alert>
      ) : null}
      <OrdersTable
        orders={orders.items}
        nextCursor={orders.nextCursor}
        errorMessage={
          ordersError !== null ? "Could not load orders — retry above." : null
        }
        onLoadMore={loadMoreOrders}
      />
      {fillsError !== null ? (
        <Alert
          severity="error"
          sx={{ mt: 2 }}
          action={
            <Button color="inherit" size="small" onClick={retryFills}>
              Retry fills
            </Button>
          }
        >
          Fills unavailable: {formatApiError(fillsError)}
        </Alert>
      ) : null}
      <FillsTable
        fills={fills.items}
        nextCursor={fills.nextCursor}
        errorMessage={
          fillsError !== null ? "Could not load fills — retry above." : null
        }
        onLoadMore={loadMoreFills}
      />
    </>
  );
}
