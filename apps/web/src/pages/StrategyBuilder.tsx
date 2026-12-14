import { useEffect, useMemo, useRef, useState, type JSX } from "react";
import {
  Alert,
  AlertTitle,
  Checkbox,
  FormControlLabel,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  MenuItem,
  Skeleton,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useNavigate, useParams } from "react-router-dom";
import {
  validatePaperStrategyDefinition,
  type PaperCandleInterval,
  type PaperStrategyDefinition,
  type PaperStrategyVersionDto,
} from "@chaintelescope/shared";
import type { ApiError } from "../api/client.ts";
import IndicatorEditor from "../components/IndicatorEditor.tsx";
import PageHeader from "../components/PageHeader.tsx";
import { PaperBanner } from "../components/PaperPanels.tsx";
import RuleGroupEditor from "../components/RuleGroupEditor.tsx";
import {
  PAPER_ASSET_CANDIDATES,
  defaultDefinition,
  defaultDcaDefinition,
  defaultGridDefinition,
  formatApiError,
  formatTimestamp,
  isAbortError,
} from "../lib/paper.ts";
import { useAppDispatch, useAppSelector } from "../store/hooks.ts";
import {
  createLive,
  createVersion,
  fetchStrategies,
  fetchVersions,
  selectStrategyById,
  selectVersionsFor,
  submitBacktest,
} from "../store/paper/paperSlice.js";

const INTERVAL_MS: Record<PaperCandleInterval, number> = {
  "1h": 3_600_000,
  "1d": 86_400_000,
};
const MAX_CANDLES = 720;

type SafetyOrder = { priceDeviationPct: number; sizeMultiplier: number };

function formatSafetyOrders(
  orders: readonly SafetyOrder[] | undefined,
): string {
  return (orders ?? [])
    .map((s) => `${s.priceDeviationPct}:${s.sizeMultiplier}`)
    .join(",");
}

/** Parseia segmentos válidos; `invalid` marca segmento não-vazio malformado. */
function parseSafetyDraft(text: string): {
  orders: SafetyOrder[];
  invalid: boolean;
} {
  const orders: SafetyOrder[] = [];
  let invalid = false;
  for (const part of text.split(",").map((p) => p.trim())) {
    if (part === "") continue;
    const [d, m] = part.split(":");
    const priceDeviationPct = Number(d);
    const sizeMultiplier = Number(m);
    if (
      Number.isFinite(priceDeviationPct) &&
      Number.isFinite(sizeMultiplier) &&
      m !== undefined
    ) {
      orders.push({ priceDeviationPct, sizeMultiplier });
    } else {
      invalid = true;
    }
  }
  return { orders, invalid };
}

function toLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export default function StrategyBuilder(): JSX.Element {
  const { id: strategyId } = useParams();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const strategy = useAppSelector((state) =>
    strategyId === undefined
      ? undefined
      : selectStrategyById(state, strategyId),
  );
  const versions = useAppSelector(selectVersionsFor(strategyId ?? ""));

  const [definition, setDefinition] = useState<PaperStrategyDefinition | null>(
    null,
  );
  const [safetyDraft, setSafetyDraft] = useState("");
  const [safetyDraftInvalid, setSafetyDraftInvalid] = useState(false);
  const [currentVersion, setCurrentVersion] =
    useState<PaperStrategyVersionDto | null>(null);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const pendingRef = useRef(false);

  // Synchronous ref guard: a second activation in the same tick cannot
  // double-create versions/runs (server mints fresh idempotency keys).
  const guard = async (key: string, run: () => Promise<void>) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPendingAction(key);
    try {
      await run();
    } finally {
      pendingRef.current = false;
      setPendingAction(null);
    }
  };

  const now = useMemo(() => new Date(), []);
  const [dateFrom, setDateFrom] = useState(() =>
    toLocalInput(new Date(now.getTime() - 7 * 86_400_000)),
  );
  const [dateTo, setDateTo] = useState(() => toLocalInput(now));
  const [balance, setBalance] = useState(10_000);
  const [feeBps, setFeeBps] = useState(40);
  const [slippageBps, setSlippageBps] = useState(10);
  const [liveBalance, setLiveBalance] = useState(10_000);
  const [liveFeeBps, setLiveFeeBps] = useState(40);
  const [liveSlippageBps, setLiveSlippageBps] = useState(10);

  useEffect(() => {
    if (strategyId === undefined) return;
    let alive = true;
    setDefinition(null);
    setCurrentVersion(null);
    setLoadError(null);
    void dispatch(fetchStrategies());
    const request = dispatch(fetchVersions(strategyId));
    void request
      .unwrap()
      .then(({ items }) => {
        if (!alive) return;
        const latest = items.at(-1);
        setCurrentVersion(latest ?? null);
        // Versões mínimas DCA/GRID podem omitir indicators/entry/exit (o
        // validator aceita); preencher defaults para os editors não quebrarem.
        const fallback = defaultDefinition();
        const loaded = latest?.definition;
        // Normalização editor-safe: DCA sem entry continua incondicional
        // (grupo vazio, nunca a crossover do signal) e valores não-grupo que
        // o validator aceita para kinds que os ignoram viram grupo vazio.
        const validGroup = (value: unknown): boolean =>
          typeof value === "object" &&
          value !== null &&
          Array.isArray((value as { conditions?: unknown }).conditions);
        const emptyGroup = { op: "and", conditions: [] } as const;
        // Grupo vazio aceito sem `op` (ex.: DCA entry {conditions:[]}) ganha
        // operador no load — senão a primeira condição adicionada herda a
        // ausência e o validator rejeita entry.op.
        const withOp = <T,>(value: T): T => {
          const group = value as { op?: unknown };
          return (
            group.op === "and" || group.op === "or"
              ? value
              : { ...(value as object), op: "and" }
          ) as T;
        };
        const loadedKind = loaded?.kind ?? "signal";
        // Legado sem kind: TP/SL foram ignorados até aqui; o rascunho vira
        // signal explícito ao salvar — não carregar os percentuais velhos
        // (podem ser inválidos ou ativar TP/SL sem o usuário pedir).
        const {
          kind: _legacyKind,
          takeProfitPct: _legacyTp,
          stopLossPct: _legacySl,
          ...loadedRest
        } = loaded ?? ({} as PaperStrategyDefinition);
        const baseLoaded = (
          loaded !== undefined && loaded.kind === undefined
            ? loadedRest
            : loaded
        ) as PaperStrategyDefinition;
        setDefinition(
          loaded
            ? {
                ...baseLoaded,
                // Draft explícito: validação do cliente = a do servidor
                // (kind carimbado no save), inclusive para TP/SL legados.
                kind: loadedKind,
                indicators: Array.isArray(loaded.indicators)
                  ? loaded.indicators
                  : [],
                entry: validGroup(loaded.entry)
                  ? withOp(loaded.entry)
                  : loadedKind === "signal"
                    ? fallback.entry
                    : emptyGroup,
                exit: validGroup(loaded.exit)
                  ? withOp(loaded.exit)
                  : loadedKind === "signal"
                    ? fallback.exit
                    : emptyGroup,
              }
            : fallback,
        );
        // safetyOrders legado pode ser qualquer lixo ignorado: só DCA lê.
        setSafetyDraft(
          loadedKind === "dca" ? formatSafetyOrders(loaded?.safetyOrders) : "",
        );
        setSafetyDraftInvalid(false);
      })
      .catch((err: unknown) => {
        if (alive && !isAbortError(err)) setLoadError(err as ApiError);
      });
    return () => {
      alive = false;
      request.abort();
    };
  }, [dispatch, strategyId, attempt]);

  const errors = useMemo(
    () =>
      definition === null ? [] : validatePaperStrategyDefinition(definition),
    [definition],
  );

  if (strategyId === undefined) return <></>;

  if (loadError !== null) {
    return (
      <>
        <PageHeader title="Strategy builder" />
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
          <AlertTitle>Strategy unavailable</AlertTitle>
          {formatApiError(loadError)}
        </Alert>
      </>
    );
  }

  if (definition === null) {
    return (
      <>
        <PageHeader
          title="Strategy builder"
          caption="Loading the latest saved version…"
        />
        <Card>
          <CardContent>
            <Skeleton width="35%" height={24} />
            <Skeleton variant="rounded" height={180} sx={{ mt: 2 }} />
          </CardContent>
        </Card>
      </>
    );
  }

  const assetOptions = [
    ...new Set([...PAPER_ASSET_CANDIDATES, ...definition.assets]),
  ];

  const saveVersion = async () => {
    setActionError(null);
    if (definition.kind === "dca" && parseSafetyDraft(safetyDraft).invalid) {
      setSafetyDraftInvalid(true);
      setActionError(
        "Safety orders: check the deviation%:multiplier list before saving.",
      );
      return;
    }
    try {
      const saved = await dispatch(
        createVersion({ strategyId, definition }),
      ).unwrap();
      setCurrentVersion(saved);
    } catch (err) {
      setActionError(formatApiError(err as ApiError));
    }
  };

  const runBacktest = async () => {
    if (currentVersion === null) return;
    setActionError(null);
    const from = new Date(dateFrom);
    const to = new Date(dateTo);
    if (
      Number.isNaN(from.getTime()) ||
      Number.isNaN(to.getTime()) ||
      from >= to ||
      to.getTime() - from.getTime() >
        MAX_CANDLES * INTERVAL_MS[currentVersion.definition.interval]
    ) {
      setActionError(
        `Date range must be positive and within ${MAX_CANDLES} candles of the saved version's interval.`,
      );
      return;
    }
    try {
      const run = await dispatch(
        submitBacktest({
          strategyVersionId: currentVersion.id,
          dateFrom: from.toISOString(),
          dateTo: to.toISOString(),
          startingBalance: balance,
          feeBps,
          slippageBps,
        }),
      ).unwrap();
      navigate(`/paper/backtests/${run.id}`);
    } catch (err) {
      setActionError(formatApiError(err as ApiError));
    }
  };

  const startLive = async () => {
    if (currentVersion === null) return;
    setActionError(null);
    try {
      const run = await dispatch(
        createLive({
          strategyVersionId: currentVersion.id,
          startingBalance: liveBalance,
          feeBps: liveFeeBps,
          slippageBps: liveSlippageBps,
        }),
      ).unwrap();
      navigate(`/paper/live/${run.id}`);
    } catch (err) {
      setActionError(formatApiError(err as ApiError));
    }
  };

  return (
    <>
      <PageHeader
        title={strategy?.name ?? "Strategy builder"}
        caption="Define indicators and AND/OR entry/exit rules visually — no code. Saving creates a new immutable version; runs pin the version they start from."
      />
      <PaperBanner />

      {actionError !== null ? (
        <Alert severity="error" sx={{ mb: 2 }}>
          {actionError}
        </Alert>
      ) : null}

      <Card>
        <CardContent>
          <Stack spacing={2.5}>
            <Box>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                Assets (Top-10 candidates)
              </Typography>
              <Typography variant="caption" sx={{ color: "text.secondary" }}>
                Eligibility is checked against the live Top-10 snapshot captured
                when a run starts.
              </Typography>
              <Stack direction="row" sx={{ flexWrap: "wrap", mt: 0.5 }}>
                {assetOptions.map((symbol) => (
                  <FormControlLabel
                    key={symbol}
                    control={
                      <Checkbox
                        checked={definition.assets.includes(symbol)}
                        onChange={(e) => {
                          const assets = e.target.checked
                            ? [...definition.assets, symbol]
                            : definition.assets.filter((a) => a !== symbol);
                          setDefinition({ ...definition, assets });
                        }}
                        size="small"
                      />
                    }
                    label={symbol}
                  />
                ))}
              </Stack>
            </Box>

            <TextField
              select
              label="Candle interval"
              value={definition.interval}
              onChange={(e) =>
                setDefinition({
                  ...definition,
                  interval: e.target.value as PaperCandleInterval,
                })
              }
              size="small"
              sx={{ maxWidth: 220 }}
            >
              <MenuItem value="1h">1 hour</MenuItem>
              <MenuItem value="1d">1 day</MenuItem>
            </TextField>

            <TextField
              select
              label="Strategy kind"
              value={definition.kind ?? "signal"}
              onChange={(e) => {
                const kind = e.target.value as PaperStrategyDefinition["kind"];
                const base =
                  kind === "dca"
                    ? defaultDcaDefinition()
                    : kind === "grid"
                      ? defaultGridDefinition()
                      : defaultDefinition();
                // Troca de kind = rascunho novo do kind: só assets/interval
                // sobrevivem (stopLossPct de DCA não vaza para GRID).
                setDefinition({
                  ...base,
                  kind,
                  assets: definition.assets,
                  interval: definition.interval,
                });
                setSafetyDraft(formatSafetyOrders(base.safetyOrders));
                setSafetyDraftInvalid(false);
              }}
              size="small"
              sx={{ maxWidth: 220 }}
            >
              <MenuItem value="signal">Signal rules (+ TP/SL)</MenuItem>
              <MenuItem value="dca">DCA (base + safety orders)</MenuItem>
              <MenuItem value="grid">GRID (range ladder)</MenuItem>
            </TextField>

            {(() => {
              const num = (
                label: string,
                key:
                  | "takeProfitPct"
                  | "stopLossPct"
                  | "baseOrderUsdt"
                  | "lowerPrice"
                  | "upperPrice"
                  | "gridLevels"
                  | "orderSizeUsdt",
              ) => (
                <TextField
                  key={label}
                  label={label}
                  type="number"
                  size="small"
                  sx={{ maxWidth: 200 }}
                  value={definition[key] ?? ""}
                  onChange={(e) => {
                    const v =
                      e.target.value === ""
                        ? undefined
                        : Number(e.target.value);
                    setDefinition({ ...definition, [key]: v });
                  }}
                />
              );
              const kind = definition.kind ?? "signal";
              return (
                <Stack direction="row" spacing={1.5} sx={{ flexWrap: "wrap" }}>
                  {kind !== "grid" && num("Take profit %", "takeProfitPct")}
                  {num("Stop loss %", "stopLossPct")}
                  {kind === "dca" && num("Base order USDT", "baseOrderUsdt")}
                  {kind === "dca" && (
                    <TextField
                      label="Safety orders (deviation%:multiplier, comma-sep)"
                      size="small"
                      sx={{ minWidth: 320 }}
                      value={safetyDraft}
                      error={safetyDraftInvalid}
                      helperText={
                        safetyDraftInvalid
                          ? "Some entries are not deviation%:multiplier"
                          : undefined
                      }
                      onChange={(e) => {
                        // Rascunho local: texto incompleto (ex.: vírgula no
                        // fim) fica visível; segmentos válidos já vão para a
                        // definição para o Save não perder o que foi digitado.
                        setSafetyDraft(e.target.value);
                        const parsed = parseSafetyDraft(e.target.value);
                        setSafetyDraftInvalid(parsed.invalid);
                        setDefinition({
                          ...definition,
                          safetyOrders: parsed.orders,
                        });
                      }}
                      onBlur={() => {
                        const parsed = parseSafetyDraft(safetyDraft);
                        setSafetyDraftInvalid(parsed.invalid);
                        if (!parsed.invalid) {
                          setDefinition({
                            ...definition,
                            safetyOrders: parsed.orders,
                          });
                        }
                      }}
                    />
                  )}
                  {kind === "grid" && num("Lower price", "lowerPrice")}
                  {kind === "grid" && num("Upper price", "upperPrice")}
                  {kind === "grid" && num("Grid levels", "gridLevels")}
                  {kind === "grid" && num("Order size USDT", "orderSizeUsdt")}
                  {kind === "grid" && (
                    <TextField
                      select
                      label="Spacing"
                      size="small"
                      sx={{ maxWidth: 180 }}
                      value={definition.spacingType ?? "arithmetic"}
                      onChange={(e) =>
                        setDefinition({
                          ...definition,
                          spacingType: e.target.value as
                            "arithmetic" | "geometric",
                        })
                      }
                    >
                      <MenuItem value="arithmetic">Arithmetic</MenuItem>
                      <MenuItem value="geometric">Geometric</MenuItem>
                    </TextField>
                  )}
                  {kind === "grid" && (
                    <TextField
                      select
                      label="Initial position"
                      size="small"
                      sx={{ maxWidth: 180 }}
                      value={definition.initialPosition ?? "flat"}
                      onChange={(e) =>
                        setDefinition({
                          ...definition,
                          initialPosition: e.target.value as
                            "flat" | "market_buy",
                        })
                      }
                    >
                      <MenuItem value="flat">Flat</MenuItem>
                      <MenuItem value="market_buy">Market buy</MenuItem>
                    </TextField>
                  )}
                </Stack>
              );
            })()}

            <IndicatorEditor
              indicators={definition.indicators}
              onChange={(indicators) =>
                setDefinition({ ...definition, indicators })
              }
            />

            {(definition.kind ?? "signal") !== "grid" && (
              <RuleGroupEditor
                title="Entry rules"
                group={definition.entry}
                indicators={definition.indicators}
                onChange={(entry) => setDefinition({ ...definition, entry })}
              />
            )}

            {(definition.kind ?? "signal") === "signal" && (
              <RuleGroupEditor
                title="Exit rules"
                group={definition.exit}
                indicators={definition.indicators}
                onChange={(exit) => setDefinition({ ...definition, exit })}
              />
            )}

            {errors.length > 0 ? (
              <Alert severity="error">
                <AlertTitle>Fix the definition before saving</AlertTitle>
                <ul style={{ margin: 0, paddingLeft: "1.25rem" }}>
                  {errors.map((error, i) => (
                    <li key={`${error.path}-${error.code}-${i}`}>
                      {error.path ? `${error.path}: ` : ""}
                      {error.message}
                    </li>
                  ))}
                </ul>
              </Alert>
            ) : null}

            <Stack
              direction="row"
              spacing={1.5}
              sx={{ alignItems: "center", flexWrap: "wrap" }}
            >
              <Button
                variant="contained"
                disabled={errors.length > 0 || pendingAction !== null}
                onClick={() => void guard("save", saveVersion)}
              >
                Save new version
              </Button>
              {currentVersion !== null ? (
                <Typography variant="body2" sx={{ color: "text.secondary" }}>
                  Saved as version {currentVersion.versionNo} ·{" "}
                  {formatTimestamp(currentVersion.createdAt)}
                </Typography>
              ) : (
                <Typography variant="body2" sx={{ color: "text.secondary" }}>
                  Not saved yet — runs need a saved version first.
                </Typography>
              )}
            </Stack>

            {versions.length > 0 ? (
              <Stack direction="row" spacing={0.75} sx={{ flexWrap: "wrap" }}>
                {versions.map((v) => (
                  <Chip
                    key={v.id}
                    label={`v${v.versionNo}`}
                    size="small"
                    variant={
                      currentVersion?.id === v.id ? "filled" : "outlined"
                    }
                    color={currentVersion?.id === v.id ? "primary" : "default"}
                  />
                ))}
              </Stack>
            ) : null}
          </Stack>
        </CardContent>
      </Card>

      <Card sx={{ mt: 2 }}>
        <CardContent>
          <Typography variant="h6" component="h2">
            Backtest
          </Typography>
          <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>
            History is limited to the provider&apos;s most recent 720 candles
            per interval. Results use today&apos;s Top-10 snapshot and carry
            survivorship bias.
          </Typography>
          <Stack
            direction={{ xs: "column", md: "row" }}
            spacing={1.5}
            sx={{ mt: 1.5, flexWrap: "wrap" }}
            component="form"
            onSubmit={(e) => {
              e.preventDefault();
              void guard("backtest", runBacktest);
            }}
          >
            <TextField
              label="Backtest from"
              type="datetime-local"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              size="small"
              slotProps={{ inputLabel: { shrink: true } }}
            />
            <TextField
              label="Backtest to"
              type="datetime-local"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              size="small"
              slotProps={{ inputLabel: { shrink: true } }}
            />
            <TextField
              label="Starting balance (USDT)"
              type="number"
              value={balance}
              onChange={(e) =>
                setBalance((e.target as HTMLInputElement).valueAsNumber)
              }
              size="small"
              sx={{ minWidth: 170 }}
            />
            <TextField
              label="Fee (bps)"
              type="number"
              value={feeBps}
              onChange={(e) =>
                setFeeBps((e.target as HTMLInputElement).valueAsNumber)
              }
              size="small"
              sx={{ minWidth: 110 }}
            />
            <TextField
              label="Slippage (bps)"
              type="number"
              value={slippageBps}
              onChange={(e) =>
                setSlippageBps((e.target as HTMLInputElement).valueAsNumber)
              }
              size="small"
              sx={{ minWidth: 130 }}
            />
            <Button
              type="submit"
              variant="contained"
              disabled={currentVersion === null || pendingAction !== null}
            >
              Run backtest
            </Button>
          </Stack>
        </CardContent>
      </Card>

      <Card sx={{ mt: 2 }}>
        <CardContent>
          <Typography variant="h6" component="h2">
            Live simulation
          </Typography>
          <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>
            Starts evaluating closed candles as they arrive. Missing or stale
            data pauses the simulation instead of fabricating fills.
          </Typography>
          <Stack
            direction={{ xs: "column", md: "row" }}
            spacing={1.5}
            sx={{ mt: 1.5, flexWrap: "wrap" }}
            component="form"
            onSubmit={(e) => {
              e.preventDefault();
              void guard("live", startLive);
            }}
          >
            <TextField
              label="Live starting balance (USDT)"
              type="number"
              value={liveBalance}
              onChange={(e) =>
                setLiveBalance((e.target as HTMLInputElement).valueAsNumber)
              }
              size="small"
              sx={{ minWidth: 190 }}
            />
            <TextField
              label="Live fee (bps)"
              type="number"
              value={liveFeeBps}
              onChange={(e) =>
                setLiveFeeBps((e.target as HTMLInputElement).valueAsNumber)
              }
              size="small"
              sx={{ minWidth: 120 }}
            />
            <TextField
              label="Live slippage (bps)"
              type="number"
              value={liveSlippageBps}
              onChange={(e) =>
                setLiveSlippageBps((e.target as HTMLInputElement).valueAsNumber)
              }
              size="small"
              sx={{ minWidth: 140 }}
            />
            <Button
              type="submit"
              variant="contained"
              disabled={currentVersion === null || pendingAction !== null}
            >
              Start live simulation
            </Button>
          </Stack>
        </CardContent>
      </Card>
    </>
  );
}
