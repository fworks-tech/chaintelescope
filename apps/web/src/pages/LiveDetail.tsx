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
  const [attempt, setAttempt] = useState(0);
  const requests = useRef<{ abort: () => void }[]>([]);

  const loadLedger = useCallback(() => {
    if (id === undefined) return;
    requests.current = [
      ...requests.current,
      dispatch(fetchOrders({ kind: "live-simulations", runId: id })),
      dispatch(fetchFills({ kind: "live-simulations", runId: id })),
    ];
  }, [dispatch, id]);

  const load = useCallback(() => {
    if (id === undefined) return;
    for (const req of requests.current) req.abort();
    requests.current = [];
    setLoadError(null);
    const main = dispatch(fetchLive(id));
    requests.current = [main];
    void main.unwrap().catch((err: ApiError) => {
      if (err.code !== "aborted") setLoadError(err);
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

  // The runner ticks server-side; reflect its writes without a manual reload
  // while the simulation is active. Paused/stopped runs stay still.
  const liveStatus = run?.status;
  useEffect(() => {
    if (id === undefined) return;
    if (liveStatus !== "running" && liveStatus !== "paused") return;
    const timer = setInterval(() => {
      void dispatch(fetchLive(id));
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [dispatch, id, liveStatus]);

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

      <Stack direction="row" spacing={1} sx={{ mb: 2, flexWrap: "wrap" }}>
        <Button
          variant="outlined"
          disabled={!isRunning}
          onClick={() => void dispatch(pauseLive(id))}
        >
          Pause simulation
        </Button>
        <Button
          variant="outlined"
          disabled={!isPaused}
          onClick={() => void dispatch(resumeLive(id))}
        >
          Resume simulation
        </Button>
        <Button
          variant="outlined"
          color="error"
          disabled={!isRunning && !isPaused}
          onClick={() => void dispatch(stopLive(id))}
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

      <OrdersTable
        orders={orders.items}
        nextCursor={orders.nextCursor}
        onLoadMore={() => {
          if (orders.nextCursor !== null) {
            void dispatch(
              fetchOrders({
                kind: "live-simulations",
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
                kind: "live-simulations",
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
