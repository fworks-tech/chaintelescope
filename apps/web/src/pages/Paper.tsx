import { useCallback, useEffect, useRef, useState, type JSX } from "react";
import {
  Alert,
  AlertTitle,
  Button,
  Card,
  CardContent,
  Chip,
  Skeleton,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from "@mui/material";
import { Link, useNavigate } from "react-router-dom";
import PageHeader from "../components/PageHeader.tsx";
import { PaperBanner } from "../components/PaperPanels.tsx";
import {
  formatApiError,
  isAbortError,
  formatTimestamp,
  formatUsdt,
  statusLabel,
} from "../lib/paper.ts";
import type { ApiError } from "../api/client.ts";
import { useAppDispatch, useAppSelector } from "../store/hooks.ts";
import {
  createStrategy,
  deleteStrategy,
  fetchBacktests,
  fetchLiveList,
  fetchStrategies,
  selectAllBacktests,
  selectAllLive,
  selectAllStrategies,
  selectPaperError,
  selectPaperStatus,
  updateStrategy,
} from "../store/paper/paperSlice.js";

function StatusChip({ status }: { readonly status: string }): JSX.Element {
  const color =
    status === "running"
      ? "success"
      : status === "paused"
        ? "warning"
        : status === "failed"
          ? "error"
          : "default";
  return (
    <Chip
      label={statusLabel(status)}
      size="small"
      color={color}
      variant="outlined"
    />
  );
}

export default function Paper(): JSX.Element {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const status = useAppSelector(selectPaperStatus);
  const error = useAppSelector(selectPaperError);
  const strategies = useAppSelector(selectAllStrategies);
  const backtests = useAppSelector(selectAllBacktests);
  const liveRuns = useAppSelector(selectAllLive);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [strategiesError, setStrategiesError] = useState<ApiError | null>(null);
  const [createError, setCreateError] = useState<ApiError | null>(null);
  const requests = useRef<{ abort: () => void }[]>([]);

  const loadAll = useCallback(() => {
    for (const req of requests.current) req.abort();
    setStrategiesError(null);
    const strategiesReq = dispatch(fetchStrategies());
    requests.current = [
      strategiesReq,
      dispatch(fetchBacktests()),
      dispatch(fetchLiveList()),
    ];
    void strategiesReq.unwrap().catch((err: unknown) => {
      if (!isAbortError(err)) setStrategiesError(err as ApiError);
    });
  }, [dispatch]);

  useEffect(() => {
    loadAll();
    return () => {
      for (const req of requests.current) req.abort();
      requests.current = [];
    };
  }, [loadAll]);

  const create = async () => {
    setCreateError(null);
    const request = dispatch(
      createStrategy({ name: name.trim(), description: description.trim() }),
    );
    // Tracked so unmount aborts it (including a post-401 refresh retry).
    requests.current.push(request);
    const result = await request;
    if (createStrategy.fulfilled.match(result)) {
      navigate(`/paper/strategies/${result.payload.id}/builder`);
      return;
    }
    if (createStrategy.rejected.match(result) && !result.meta.aborted) {
      setCreateError(
        (result.payload as ApiError | undefined) ?? {
          code: "unknown",
          message: "Could not create the strategy.",
        },
      );
    }
  };

  if (strategiesError !== null && strategies.length === 0) {
    return (
      <>
        <PageHeader
          title="Paper trading"
          caption="Private simulated strategies and runs."
        />
        <PaperBanner />
        <Alert
          severity="error"
          aria-label="Paper workspace error"
          action={
            <Button color="inherit" size="small" onClick={loadAll}>
              Try again
            </Button>
          }
        >
          <AlertTitle>Paper trading unavailable</AlertTitle>
          {formatApiError(strategiesError)}
        </Alert>
      </>
    );
  }

  if (status === "loading" && strategies.length === 0) {
    return (
      <>
        <PageHeader
          title="Paper trading"
          caption="Loading your paper trading workspace…"
        />
        <PaperBanner />
        <Card>
          <CardContent>
            <Skeleton width="40%" height={22} />
            <Skeleton height={36} sx={{ mt: 1 }} />
            <Skeleton height={36} sx={{ mt: 1 }} />
          </CardContent>
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Paper trading"
        caption="Private strategies with simulated backtests and live paper portfolios in virtual USDT."
      />
      <PaperBanner />
      {error !== null ? (
        <Alert severity="error" sx={{ mb: 2 }}>
          {formatApiError(error)}
        </Alert>
      ) : null}

      <Card>
        <CardContent>
          <Typography variant="h6" component="h2">
            New strategy
          </Typography>
          {createError !== null ? (
            <Alert severity="error" sx={{ mt: 1.5 }}>
              {formatApiError(createError)}
            </Alert>
          ) : null}
          <Stack
            component="form"
            direction={{ xs: "column", sm: "row" }}
            spacing={1.5}
            sx={{ mt: 1.5 }}
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <TextField
              label="Strategy name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              size="small"
              sx={{ flex: 1 }}
            />
            <TextField
              label="Description (optional)"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              size="small"
              sx={{ flex: 2 }}
            />
            <Button
              type="submit"
              variant="contained"
              disabled={name.trim() === ""}
            >
              Create strategy
            </Button>
          </Stack>
        </CardContent>
      </Card>

      <Card sx={{ mt: 2 }}>
        <CardContent>
          <Typography variant="h6" component="h2">
            Your strategies
          </Typography>
          {strategies.length === 0 ? (
            <Typography variant="body2" sx={{ mt: 1, color: "text.secondary" }}>
              No strategies yet. Create one above, then define its rules in the
              builder.
            </Typography>
          ) : (
            <TableContainer sx={{ mt: 1 }}>
              <Table size="small" aria-label="Paper strategies">
                <TableHead>
                  <TableRow>
                    <TableCell>Name</TableCell>
                    <TableCell>Updated</TableCell>
                    <TableCell>Enabled</TableCell>
                    <TableCell>Actions</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {strategies.map((strategy) => (
                    <TableRow key={strategy.id} hover>
                      <TableCell>
                        <Link to={`/paper/strategies/${strategy.id}/builder`}>
                          {strategy.name}
                        </Link>
                        {strategy.description ? (
                          <Typography
                            variant="caption"
                            sx={{ color: "text.secondary", display: "block" }}
                          >
                            {strategy.description}
                          </Typography>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        {formatTimestamp(strategy.updatedAt)}
                      </TableCell>
                      <TableCell>
                        <Switch
                          slotProps={{
                            input: { "aria-label": `Enable ${strategy.name}` },
                          }}
                          checked={strategy.enabled}
                          onChange={(e) =>
                            void dispatch(
                              updateStrategy({
                                id: strategy.id,
                                patch: { enabled: e.target.checked },
                              }),
                            )
                          }
                        />
                      </TableCell>
                      <TableCell>
                        {confirmDeleteId === strategy.id ? (
                          <Stack direction="row" spacing={1}>
                            <Button
                              size="small"
                              color="error"
                              onClick={() => {
                                setConfirmDeleteId(null);
                                void dispatch(deleteStrategy(strategy.id));
                              }}
                            >
                              Confirm delete
                            </Button>
                            <Button
                              size="small"
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              Cancel
                            </Button>
                          </Stack>
                        ) : (
                          <Button
                            size="small"
                            color="error"
                            onClick={() => setConfirmDeleteId(strategy.id)}
                          >
                            Delete
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </CardContent>
      </Card>

      <Card sx={{ mt: 2 }}>
        <CardContent>
          <Typography variant="h6" component="h2">
            Recent backtests
          </Typography>
          {backtests.length === 0 ? (
            <Typography variant="body2" sx={{ mt: 1, color: "text.secondary" }}>
              No backtests yet. Open a strategy builder and run one.
            </Typography>
          ) : (
            <TableContainer sx={{ mt: 1 }}>
              <Table size="small" aria-label="Recent backtests">
                <TableHead>
                  <TableRow>
                    <TableCell>Created</TableCell>
                    <TableCell>Status</TableCell>
                    <TableCell>Interval</TableCell>
                    <TableCell align="right">Starting balance</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {backtests.map((run) => (
                    <TableRow key={run.id} hover>
                      <TableCell>
                        <Link
                          to={`/paper/backtests/${run.id}`}
                          aria-label={`${statusLabel(run.status)} backtest ${formatTimestamp(run.createdAt)}`}
                        >
                          {formatTimestamp(run.createdAt)}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <StatusChip status={run.status} />
                      </TableCell>
                      <TableCell>{run.interval}</TableCell>
                      <TableCell align="right">
                        {formatUsdt(run.startingBalance)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </CardContent>
      </Card>

      <Card sx={{ mt: 2 }}>
        <CardContent>
          <Typography variant="h6" component="h2">
            Live simulations
          </Typography>
          {liveRuns.length === 0 ? (
            <Typography variant="body2" sx={{ mt: 1, color: "text.secondary" }}>
              No live simulations yet. Start one from a strategy builder.
            </Typography>
          ) : (
            <TableContainer sx={{ mt: 1 }}>
              <Table size="small" aria-label="Live simulations">
                <TableHead>
                  <TableRow>
                    <TableCell>Created</TableCell>
                    <TableCell>Status</TableCell>
                    <TableCell align="right">Virtual cash</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {liveRuns.map((run) => (
                    <TableRow key={run.id} hover>
                      <TableCell>
                        <Link
                          to={`/paper/live/${run.id}`}
                          aria-label={`${statusLabel(run.status)} simulation ${formatTimestamp(run.createdAt)}`}
                        >
                          {formatTimestamp(run.createdAt)}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <StatusChip status={run.status} />
                      </TableCell>
                      <TableCell align="right">
                        {run.cash === null ? "—" : formatUsdt(run.cash)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </CardContent>
      </Card>
    </>
  );
}
