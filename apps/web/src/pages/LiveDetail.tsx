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
  Chip,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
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
import StatTile from "../components/StatTile.tsx";
import {
  failureReasonLabel,
  formatApiError,
  isAbortError,
  formatQuantity,
  formatTimestamp,
  formatUsdt,
  statusLabel,
} from "../lib/paper.ts";
import { useAppDispatch, useAppSelector } from "../store/hooks.ts";
import {
  fetchFills,
  fetchLive,
  fetchOrders,
  pauseLive,
  resumeLive,
  selectFillsByRun,
  selectLiveById,
  selectOrdersByRun,
  type FetchLedgerArgs,
  stopLive,
} from "../store/paper/paperSlice.js";

const EquityChart = lazy(() => import("../components/EquityChart.tsx"));

const REFRESH_MS = 30_000;

export default function LiveDetail(): JSX.Element {
  const { id } = useParams();
  const dispatch = useAppDispatch();
  const run = useAppSelector((state) =>
    id === undefined ? undefined : selectLiveById(state, id),
  );
  const orders = useAppSelector(
    selectOrdersByRun("live-simulations", id ?? ""),
  );
  const fills = useAppSelector(selectFillsByRun("live-simulations", id ?? ""));
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [ordersError, setOrdersError] = useState<ApiError | null>(null);
  const [fillsError, setFillsError] = useState<ApiError | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [failedOrdersArgs, setFailedOrdersArgs] =
    useState<FetchLedgerArgs | null>(null);
  const [failedFillsArgs, setFailedFillsArgs] =
    useState<FetchLedgerArgs | null>(null);
  const [attempt, setAttempt] = useState(0);
  const requests = useRef<{ abort: () => void }[]>([]);

  // Prune settled requests and count ledger flights: the 30s poll must
  // neither accumulate settled promises nor supersede a user load-more.
  const ledgerInFlight = useRef(0);
  const track = useCallback(<T extends { abort: () => void }>(req: T): T => {
    requests.current.push(req);
    const prune = () => {
      requests.current = requests.current.filter((r) => r !== req);
    };
    void (req as unknown as Promise<unknown>).then(prune, prune);
    return req;
  }, []);
  const trackLedger = useCallback(
    <T extends { abort: () => void; unwrap: () => Promise<unknown> }>(
      req: T,
      onError: (err: ApiError) => void,
      onSuccess?: () => void,
    ): T => {
      ledgerInFlight.current += 1;
      const settle = () => {
        ledgerInFlight.current = Math.max(0, ledgerInFlight.current - 1);
      };
      void (req as unknown as Promise<unknown>).then(settle, settle);
      void req
        .unwrap()
        .then(() => onSuccess?.())
        .catch((err: unknown) => {
          if (!isAbortError(err)) onError(err as ApiError);
        });
      return track(req);
    },
    [track],
  );

  const runOrders = useCallback(
    (args: FetchLedgerArgs) => {
      trackLedger(
        dispatch(fetchOrders(args)),
        (err) => {
          setOrdersError(err);
          setFailedOrdersArgs(args);
        },
        () => {
          setOrdersError(null);
          setFailedOrdersArgs(null);
        },
      );
    },
    [dispatch, trackLedger],
  );

  const runFills = useCallback(
    (args: FetchLedgerArgs) => {
      trackLedger(
        dispatch(fetchFills(args)),
        (err) => {
          setFillsError(err);
          setFailedFillsArgs(args);
        },
        () => {
          setFillsError(null);
          setFailedFillsArgs(null);
        },
      );
    },
    [dispatch, trackLedger],
  );

  const loadLedger = useCallback(() => {
    if (id === undefined) return;
    setOrdersError(null);
    setFillsError(null);
    runOrders({ kind: "live-simulations", runId: id });
    runFills({ kind: "live-simulations", runId: id });
  }, [id, runOrders, runFills]);

  const loadMoreOrders = useCallback(() => {
    if (id === undefined || orders.nextCursor === null) return;
    runOrders({
      kind: "live-simulations",
      runId: id,
      cursor: orders.nextCursor,
    });
  }, [id, orders.nextCursor, runOrders]);

  const loadMoreFills = useCallback(() => {
    if (id === undefined || fills.nextCursor === null) return;
    runFills({
      kind: "live-simulations",
      runId: id,
      cursor: fills.nextCursor,
    });
  }, [id, fills.nextCursor, runFills]);

  const retryOrders = () =>
    failedOrdersArgs !== null ? runOrders(failedOrdersArgs) : loadLedger();
  const retryFills = () =>
    failedFillsArgs !== null ? runFills(failedFillsArgs) : loadLedger();

  const load = useCallback(() => {
    if (id === undefined) return;
    for (const req of requests.current) req.abort();
    requests.current = [];
    setLoadError(null);
    const main = track(dispatch(fetchLive(id)));
    void main.unwrap().catch((err: unknown) => {
      if (!isAbortError(err)) setLoadError(err as ApiError);
    });
    loadLedger();
  }, [dispatch, id, loadLedger, track]);

  useEffect(() => {
    load();
    return () => {
      for (const req of requests.current) req.abort();
      requests.current = [];
    };
  }, [load, attempt]);

  // The runner ticks server-side; reflect its writes without a manual reload
  // while the simulation is active. Paused/stopped runs stay still. Ledger
  // buckets refresh too — unless the user paginated past page one, which a
  // first-page refetch would truncate (manual Refresh still reloads page 1).
  const liveStatus = run?.status;
  const ordersLenRef = useRef(0);
  const fillsLenRef = useRef(0);
  useEffect(() => {
    ordersLenRef.current = orders.items.length;
    fillsLenRef.current = fills.items.length;
  }, [orders.items.length, fills.items.length]);
  useEffect(() => {
    if (id === undefined) return;
    if (liveStatus !== "running" && liveStatus !== "paused") return;
    const timer = setInterval(() => {
      void dispatch(fetchLive(id));
      if (
        ledgerInFlight.current === 0 &&
        ordersLenRef.current <= 50 &&
        fillsLenRef.current <= 50
      ) {
        loadLedger();
      }
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [dispatch, id, liveStatus, loadLedger]);

  if (id === undefined) return <></>;

  if (loadError !== null && run === undefined) {
    return (
      <>
        <PageHeader title="Live simulation" />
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
          <AlertTitle>Live simulation unavailable</AlertTitle>
          {formatApiError(loadError)}
        </Alert>
      </>
    );
  }

  if (run === undefined) {
    return (
      <>
        <PageHeader
          title="Live simulation"
          caption="Loading live simulation…"
        />
        <Card>
          <CardContent>
            <Skeleton width="40%" height={24} />
            <Skeleton variant="rounded" height={220} sx={{ mt: 2 }} />
          </CardContent>
        </Card>
      </>
    );
  }

  const runLifecycle = async (
    thunkAction: typeof pauseLive | typeof resumeLive | typeof stopLive,
  ) => {
    setActionError(null);
    const result = await dispatch(thunkAction(id));
    const rejected =
      pauseLive.rejected.match(result) ||
      resumeLive.rejected.match(result) ||
      stopLive.rejected.match(result);
    if (rejected) {
      const payload = (result as { payload?: ApiError }).payload;
      setActionError(
        formatApiError(
          payload ?? { code: "network", message: "API unreachable" },
        ),
      );
    }
  };

  const holdings = Object.entries(run.holdings).filter(([, qty]) => qty > 0);
  const isRunning = run.status === "running";
  const isPaused = run.status === "paused";
  const statusColor =
    run.status === "running"
      ? "success"
      : run.status === "paused"
        ? "warning"
        : run.status === "failed"
          ? "error"
          : "default";

  return (
    <>
      <PageHeader
        title="Live paper simulation"
        caption={`Started ${formatTimestamp(run.startedAt)}. Last market data: ${formatTimestamp(run.lastMarketDataAt)}.`}
        actions={
          <Stack direction="row" spacing={1} sx={{ flexWrap: "wrap" }}>
            <Chip label={statusLabel(run.status)} color={statusColor} />
            <Button size="small" variant="outlined" onClick={load}>
              Refresh
            </Button>
          </Stack>
        }
      />
      <PaperBanner />

      {run.failureReason !== null ? (
        <Alert severity="warning" sx={{ mb: 2 }}>
          <AlertTitle>
            {statusLabel(run.status)} — {failureReasonLabel(run.failureReason)}
          </AlertTitle>
          Resume when the feed is back; the next tick re-checks the same range
          before trading again.
        </Alert>
      ) : null}

      {actionError !== null ? (
        <Alert severity="error" sx={{ mb: 2 }}>
          {actionError}
        </Alert>
      ) : null}
      <Stack direction="row" spacing={1} sx={{ mb: 2, flexWrap: "wrap" }}>
        <Button
          variant="outlined"
          disabled={!isRunning}
          onClick={() => void runLifecycle(pauseLive)}
        >
          Pause simulation
        </Button>
        <Button
          variant="outlined"
          disabled={!isPaused}
          onClick={() => void runLifecycle(resumeLive)}
        >
          Resume simulation
        </Button>
        <Button
          variant="outlined"
          color="error"
          disabled={!isRunning && !isPaused}
          onClick={() => void runLifecycle(stopLive)}
        >
          Stop simulation
        </Button>
      </Stack>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <StatTile
          label="Virtual cash"
          value={run.cash === null ? "—" : formatUsdt(run.cash)}
          hint="USDT (simulated)"
        />
        <StatTile
          label="Last market data"
          value={formatTimestamp(run.lastMarketDataAt)}
          hint={`Source: ${run.dataSource}`}
        />
        <StatTile
          label="Positions"
          value={String(holdings.length)}
          hint={
            holdings.length === 0
              ? "Flat — no holdings"
              : holdings.map(([a]) => a).join(", ")
          }
        />
      </div>

      <Card sx={{ mt: 2 }}>
        <CardContent>
          <Typography variant="h6" component="h2">
            Holdings (virtual)
          </Typography>
          {holdings.length === 0 ? (
            <Typography variant="body2" sx={{ mt: 1, color: "text.secondary" }}>
              No holdings yet.
            </Typography>
          ) : (
            <TableContainer sx={{ mt: 1 }}>
              <Table size="small" aria-label="Virtual holdings">
                <TableHead>
                  <TableRow>
                    <TableCell>Asset</TableCell>
                    <TableCell align="right">Quantity</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {holdings.map(([asset, quantity]) => (
                    <TableRow key={asset} hover>
                      <TableCell>{asset}</TableCell>
                      <TableCell align="right">
                        {formatQuantity(quantity)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </CardContent>
      </Card>

      {run.metrics !== null ? <MetricsTiles metrics={run.metrics} /> : null}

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

      <RunAssumptions
        startingBalance={run.startingBalance}
        feeBps={run.feeBps}
        slippageBps={run.slippageBps}
        interval={run.interval}
        dataSource={run.dataSource}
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
