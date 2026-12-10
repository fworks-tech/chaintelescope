import type { JSX } from "react";
import {
  Alert,
  AlertTitle,
  Button,
  Card,
  CardContent,
  Chip,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from "@mui/material";
import type {
  PaperBacktestMetricsDto,
  PaperFillDto,
  PaperOrderDto,
  PaperUniverseSnapshot,
} from "@chaintelescope/shared";
import { priceFormat } from "../lib/format.ts";
import {
  exclusionReasonLabel,
  formatBps,
  formatQuantity,
  formatSignedPercent,
  formatTimestamp,
  formatUsdt,
} from "../lib/paper.ts";
import StatTile from "./StatTile.tsx";

/** Paper-only disclosure rendered on every simulation surface. */
export function PaperBanner(): JSX.Element {
  return (
    <Alert severity="info" sx={{ mb: 2 }}>
      <AlertTitle>Simulated (paper) trading</AlertTitle>
      Virtual USDT only — no real orders are placed, signed, or routed to any
      exchange, and nothing here is investment advice.
    </Alert>
  );
}

interface UniverseDisclosureProps {
  readonly universe: PaperUniverseSnapshot;
  readonly dataSource: string;
}

/**
 * The Top-10 snapshot pinned to the run: ranking source, captured instant,
 * eligible Kraken USDT pairs, exclusions with reasons, and the survivorship
 * limitation of ranking by today's market cap.
 */
export function UniverseDisclosure({
  universe,
  dataSource,
}: UniverseDisclosureProps): JSX.Element {
  return (
    <Card sx={{ mt: 2 }}>
      <CardContent>
        <Typography variant="h6" component="h2">
          Universe snapshot
        </Typography>
        <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>
          Captured {formatTimestamp(universe.capturedAt)} from{" "}
          {universe.rankingSource} (Top-10 by market cap, cut at ten) ×{" "}
          {dataSource} USDT pairs.
        </Typography>
        <TableContainer sx={{ mt: 1 }}>
          <Table size="small" aria-label="Captured universe">
            <TableHead>
              <TableRow>
                <TableCell>Rank</TableCell>
                <TableCell>Asset</TableCell>
                <TableCell>Pair</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {universe.assets.map((asset) => (
                <TableRow key={asset.symbol} hover>
                  <TableCell>{asset.rank}</TableCell>
                  <TableCell>{asset.symbol}</TableCell>
                  <TableCell>{asset.krakenPair}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
        {universe.excluded.length > 0 ? (
          <Typography variant="body2" sx={{ mt: 1.5 }}>
            Excluded:{" "}
            {universe.excluded.map((entry, i) => (
              <span key={`${entry.symbol}-${entry.rank}`}>
                {i > 0 ? "; " : ""}
                {entry.symbol} — {exclusionReasonLabel(entry.reason)}
              </span>
            ))}
          </Typography>
        ) : null}
        <Alert severity="warning" sx={{ mt: 2 }}>
          <AlertTitle>Survivorship limitation</AlertTitle>
          This universe is today&apos;s Top-10 snapshot captured when the run
          started. Assets that were prominent earlier but have since fallen out
          of the Top-10 are absent, so results carry survivorship bias.
        </Alert>
      </CardContent>
    </Card>
  );
}

interface RunAssumptionsProps {
  readonly startingBalance: number;
  readonly feeBps: number;
  readonly slippageBps: number;
  readonly interval: string;
  readonly dataSource: string;
  readonly dateFrom?: string;
  readonly dateTo?: string;
}

/** Pinned execution assumptions every run carries (fees/slippage as %). */
export function RunAssumptions({
  startingBalance,
  feeBps,
  slippageBps,
  interval,
  dataSource,
  dateFrom,
  dateTo,
}: RunAssumptionsProps): JSX.Element {
  const rows: [string, string][] = [
    ["Starting balance", formatUsdt(startingBalance)],
    ["Fee per fill", `${formatBps(feeBps)} (${feeBps} bps)`],
    ["Market slippage", `${formatBps(slippageBps)} (${slippageBps} bps)`],
    ["Candle interval", interval === "1h" ? "1 hour" : "1 day"],
    ["Price source", dataSource],
    ...(dateFrom !== undefined && dateTo !== undefined
      ? [
          [
            "Range",
            `${formatTimestamp(dateFrom)} → ${formatTimestamp(dateTo)}`,
          ] as [string, string],
        ]
      : []),
  ];
  return (
    <Card sx={{ mt: 2 }}>
      <CardContent>
        <Typography variant="h6" component="h2">
          Assumptions
        </Typography>
        <TableContainer sx={{ mt: 1 }}>
          <Table size="small" aria-label="Run assumptions">
            <TableBody>
              {rows.map(([label, value]) => (
                <TableRow key={label} hover>
                  <TableCell
                    component="th"
                    scope="row"
                    sx={{ fontWeight: 600 }}
                  >
                    {label}
                  </TableCell>
                  <TableCell>{value}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </CardContent>
    </Card>
  );
}

export function MetricsTiles({
  metrics,
}: {
  readonly metrics: PaperBacktestMetricsDto;
}): JSX.Element {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
      <StatTile
        label="Net return"
        value={formatSignedPercent(metrics.netReturn)}
        tone={metrics.netReturn >= 0 ? "up" : "down"}
      />
      <StatTile
        label="Max drawdown"
        value={`${(metrics.maxDrawdown * 100).toFixed(2)}%`}
        tone="down"
      />
      <StatTile
        label="Win rate"
        value={`${(metrics.winRate * 100).toFixed(2)}%`}
        hint={`${metrics.tradeCount} closed trade${metrics.tradeCount === 1 ? "" : "s"}`}
      />
      <StatTile label="Closed trades" value={String(metrics.tradeCount)} />
      <StatTile label="Fees paid" value={formatUsdt(metrics.feesTotal)} />
    </div>
  );
}

interface OrdersTableProps {
  readonly orders: readonly PaperOrderDto[];
  readonly nextCursor: string | null;
  readonly onLoadMore: () => void;
  /** Shown instead of the empty state when the ledger request failed. */
  readonly errorMessage?: string | null;
}

export function OrdersTable({
  orders,
  nextCursor,
  onLoadMore,
  errorMessage,
}: OrdersTableProps): JSX.Element {
  return (
    <Card sx={{ mt: 2 }}>
      <CardContent>
        <Typography variant="h6" component="h2">
          Orders
        </Typography>
        {orders.length === 0 ? (
          <Typography variant="body2" sx={{ mt: 1, color: "text.secondary" }}>
            {errorMessage ?? "No orders yet."}
          </Typography>
        ) : (
          <>
            <TableContainer sx={{ mt: 1 }}>
              <Table size="small" aria-label="Paper orders">
                <TableHead>
                  <TableRow>
                    <TableCell>Side</TableCell>
                    <TableCell>Asset</TableCell>
                    <TableCell align="right">Quantity</TableCell>
                    <TableCell>Type</TableCell>
                    <TableCell>Status</TableCell>
                    <TableCell>Decided candle</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {orders.map((order) => (
                    <TableRow key={order.id} hover>
                      <TableCell>
                        <Chip
                          label={order.side === "buy" ? "▲ Buy" : "▼ Sell"}
                          size="small"
                          color={order.side === "buy" ? "success" : "error"}
                          variant="outlined"
                        />
                      </TableCell>
                      <TableCell>{order.asset}</TableCell>
                      <TableCell align="right">
                        {formatQuantity(order.quantity)}
                      </TableCell>
                      <TableCell>
                        {order.type}
                        {order.limitPrice !== null
                          ? ` @ ${priceFormat.format(order.limitPrice)}`
                          : ""}
                      </TableCell>
                      <TableCell>{order.status}</TableCell>
                      <TableCell>
                        {formatTimestamp(order.decidedCandle)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
            {nextCursor !== null ? (
              <Button size="small" sx={{ mt: 1 }} onClick={onLoadMore}>
                Load more orders
              </Button>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}

interface FillsTableProps {
  readonly fills: readonly PaperFillDto[];
  readonly nextCursor: string | null;
  readonly onLoadMore: () => void;
  /** Shown instead of the empty state when the ledger request failed. */
  readonly errorMessage?: string | null;
}

export function FillsTable({
  fills,
  nextCursor,
  onLoadMore,
  errorMessage,
}: FillsTableProps): JSX.Element {
  return (
    <Card sx={{ mt: 2 }}>
      <CardContent>
        <Typography variant="h6" component="h2">
          Fills
        </Typography>
        {fills.length === 0 ? (
          <Typography variant="body2" sx={{ mt: 1, color: "text.secondary" }}>
            {errorMessage ?? "No fills yet."}
          </Typography>
        ) : (
          <>
            <TableContainer sx={{ mt: 1 }}>
              <Table size="small" aria-label="Paper fills">
                <TableHead>
                  <TableRow>
                    <TableCell>Side</TableCell>
                    <TableCell>Asset</TableCell>
                    <TableCell align="right">Quantity</TableCell>
                    <TableCell align="right">Price (USDT)</TableCell>
                    <TableCell align="right">Fee (USDT)</TableCell>
                    <TableCell>Candle</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {fills.map((fill) => (
                    <TableRow key={fill.id} hover>
                      <TableCell>
                        <Chip
                          label={fill.side === "buy" ? "▲ Buy" : "▼ Sell"}
                          size="small"
                          color={fill.side === "buy" ? "success" : "error"}
                          variant="outlined"
                        />
                      </TableCell>
                      <TableCell>{fill.asset}</TableCell>
                      <TableCell align="right">
                        {formatQuantity(fill.quantity)}
                      </TableCell>
                      <TableCell align="right">
                        {priceFormat.format(fill.price)}
                      </TableCell>
                      <TableCell align="right">
                        {priceFormat.format(fill.fee)}
                      </TableCell>
                      <TableCell>{formatTimestamp(fill.candleTs)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
            {nextCursor !== null ? (
              <Button size="small" sx={{ mt: 1 }} onClick={onLoadMore}>
                Load more fills
              </Button>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
