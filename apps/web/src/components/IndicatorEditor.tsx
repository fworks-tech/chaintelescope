import type { JSX } from "react";
import {
  Box,
  Button,
  IconButton,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import {
  PAPER_INDICATOR_SPECS,
  PAPER_INDICATOR_TYPES,
  PAPER_STRATEGY_LIMITS,
  type PaperIndicatorRef,
  type PaperIndicatorType,
} from "@chaintelescope/shared";
import { defaultIndicatorParams } from "../lib/paper.ts";

interface IndicatorEditorProps {
  readonly indicators: readonly PaperIndicatorRef[];
  readonly onChange: (indicators: PaperIndicatorRef[]) => void;
}

function nextId(type: PaperIndicatorType, taken: ReadonlySet<string>): string {
  const base = type.toLowerCase();
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export default function IndicatorEditor({
  indicators,
  onChange,
}: IndicatorEditorProps): JSX.Element {
  const taken = new Set(indicators.map((item) => item.id));

  const update = (index: number, patch: Partial<PaperIndicatorRef>) => {
    onChange(
      indicators.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    );
  };

  return (
    <Box>
      <Typography variant="h6" component="h3" sx={{ mb: 1 }}>
        Indicators
      </Typography>
      <Stack spacing={1.5}>
        {indicators.map((indicator, i) => {
          const spec = PAPER_INDICATOR_SPECS[indicator.type];
          return (
            <Stack
              key={i}
              direction={{ xs: "column", md: "row" }}
              spacing={1}
              sx={{ alignItems: { md: "flex-start" } }}
            >
              <TextField
                label={`Indicator ${i + 1} id`}
                value={indicator.id}
                onChange={(e) => update(i, { id: e.target.value })}
                size="small"
                sx={{ minWidth: 140 }}
              />
              <TextField
                select
                label={`Indicator ${i + 1} type`}
                value={indicator.type}
                onChange={(e) => {
                  const type = e.target.value as PaperIndicatorType;
                  update(i, { type, params: defaultIndicatorParams(type) });
                }}
                size="small"
                sx={{ minWidth: 130 }}
              >
                {PAPER_INDICATOR_TYPES.map((type) => (
                  <MenuItem key={type} value={type}>
                    {type}
                  </MenuItem>
                ))}
              </TextField>
              {spec.params.map((param) => (
                <TextField
                  key={param.name}
                  label={`Indicator ${i + 1} ${param.name}`}
                  type="number"
                  value={
                    Number.isFinite(indicator.params[param.name])
                      ? indicator.params[param.name]
                      : ""
                  }
                  onChange={(e) =>
                    update(i, {
                      params: {
                        ...indicator.params,
                        [param.name]: (e.target as HTMLInputElement)
                          .valueAsNumber,
                      },
                    })
                  }
                  helperText={`${param.min}–${param.max}`}
                  size="small"
                  sx={{ minWidth: 130 }}
                />
              ))}
              <IconButton
                aria-label={`Remove indicator ${i + 1}`}
                onClick={() => onChange(indicators.filter((_, j) => j !== i))}
                size="small"
              >
                ✕
              </IconButton>
            </Stack>
          );
        })}
      </Stack>
      <Button
        variant="outlined"
        size="small"
        sx={{ mt: 1.5 }}
        disabled={indicators.length >= PAPER_STRATEGY_LIMITS.maxIndicators}
        onClick={() =>
          onChange([
            ...indicators,
            {
              id: nextId("SMA", taken),
              type: "SMA",
              params: defaultIndicatorParams("SMA"),
            },
          ])
        }
        aria-label="Add indicator"
      >
        Add indicator
      </Button>
    </Box>
  );
}
