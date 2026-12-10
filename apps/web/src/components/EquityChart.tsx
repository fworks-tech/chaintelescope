import { useId, type JSX } from "react";
import { Box, Card, CardContent, Stack, Typography } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { PaperEquityPointDto } from "@chaintelescope/shared";
import { chartTokens } from "../theme.ts";
import { compactFormat, priceFormat } from "../lib/format.ts";
import { formatTimestamp } from "../lib/paper.ts";

interface EquityChartProps {
  readonly points: readonly PaperEquityPointDto[];
}

/**
 * Equity + cash curve of a paper run. Own file so pages lazy-load recharts,
 * mirroring TrendChart.
 */
export default function EquityChart({ points }: EquityChartProps): JSX.Element {
  const mui = useTheme();
  const fillId = useId().replace(/:/g, "");
  return (
    <Card sx={{ mt: 2 }}>
      <CardContent>
        <Stack
          direction="row"
          sx={{
            alignItems: "flex-start",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 1,
          }}
        >
          <Typography variant="h6" component="h2">
            Equity curve
          </Typography>
          <Typography variant="caption" sx={{ color: "text.secondary" }}>
            Equity · Cash (USDT)
          </Typography>
        </Stack>
        {points.length === 0 ? (
          <Typography variant="body2" sx={{ mt: 1.5, color: "text.secondary" }}>
            No equity data yet.
          </Typography>
        ) : (
          <Box sx={{ mt: 2, mx: -1 }}>
            <ResponsiveContainer width="100%" height={300}>
              <ComposedChart
                data={[...points]}
                margin={{ top: 12, right: 8, bottom: 0, left: 0 }}
              >
                <defs>
                  <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
                    <stop
                      offset="0%"
                      stopColor={mui.palette.primary.main}
                      stopOpacity={0.22}
                    />
                    <stop
                      offset="100%"
                      stopColor={mui.palette.primary.main}
                      stopOpacity={0}
                    />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} stroke={chartTokens.grid} />
                <XAxis
                  dataKey="timestamp"
                  tickFormatter={(value: string) =>
                    formatTimestamp(value).slice(0, 12)
                  }
                  tickLine={false}
                  axisLine={false}
                  minTickGap={40}
                  tick={{ fontSize: 11, fill: chartTokens.tick }}
                  tickMargin={8}
                />
                <YAxis
                  domain={["auto", "auto"]}
                  padding={{ top: 12, bottom: 4 }}
                  width={52}
                  tickLine={false}
                  axisLine={false}
                  tick={{ fontSize: 11, fill: chartTokens.tick }}
                  tickFormatter={(value: number) => compactFormat.format(value)}
                />
                <Tooltip
                  cursor={{ stroke: chartTokens.trend, strokeDasharray: "3 3" }}
                  contentStyle={{
                    borderRadius: 10,
                    border: `1px solid ${mui.palette.divider}`,
                    boxShadow: "0 12px 28px rgba(16, 24, 40, 0.12)",
                    fontSize: 12,
                    padding: "8px 12px",
                  }}
                  labelStyle={{
                    color: mui.palette.text.secondary,
                    fontWeight: 600,
                    marginBottom: 4,
                  }}
                  itemStyle={{ padding: 0 }}
                  labelFormatter={(label) =>
                    formatTimestamp(String(label ?? ""))
                  }
                  formatter={(value, name) => [
                    `${priceFormat.format(Number(value))} USDT`,
                    String(name),
                  ]}
                />
                <Area
                  type="monotone"
                  dataKey="equity"
                  name="Equity"
                  stroke={mui.palette.primary.main}
                  strokeWidth={2.4}
                  fill={`url(#${fillId})`}
                  dot={false}
                  activeDot={{ r: 4, strokeWidth: 2, stroke: "#ffffff" }}
                />
                <Line
                  type="monotone"
                  dataKey="cash"
                  name="Cash"
                  stroke={chartTokens.trend}
                  strokeWidth={1.6}
                  strokeDasharray="5 5"
                  dot={false}
                  activeDot={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </Box>
        )}
      </CardContent>
    </Card>
  );
}
