import type { JSX } from "react";
import { MenuItem, Stack, TextField } from "@mui/material";
import {
  PAPER_INDICATOR_SPECS,
  PAPER_PRICE_FIELDS,
  type PaperIndicatorRef,
  type PaperOperand,
  type PaperPriceField,
} from "@chaintelescope/shared";

interface OperandEditorProps {
  /** Accessible-name prefix, e.g. "Entry rules condition 1 left". */
  readonly label: string;
  readonly operand: PaperOperand;
  readonly indicators: readonly PaperIndicatorRef[];
  readonly onChange: (operand: PaperOperand) => void;
}

const KINDS = [
  { value: "price", label: "Price" },
  { value: "indicator", label: "Indicator" },
  { value: "constant", label: "Constant" },
] as const;

export default function OperandEditor({
  label,
  operand,
  indicators,
  onChange,
}: OperandEditorProps): JSX.Element {
  const indicator =
    operand.kind === "indicator"
      ? indicators.find((item) => item.id === operand.id)
      : undefined;
  const outputs = indicator
    ? [
        ...new Set([
          ...PAPER_INDICATOR_SPECS[indicator.type].outputs,
          operand.kind === "indicator" ? operand.output : "",
        ]),
      ]
    : [];

  const changeKind = (kind: PaperOperand["kind"]) => {
    if (kind === "price") onChange({ kind: "price", field: "close" });
    else if (kind === "constant") onChange({ kind: "constant", value: 0 });
    else {
      const first = indicators[0];
      onChange({
        kind: "indicator",
        id: first?.id ?? "",
        output: first ? PAPER_INDICATOR_SPECS[first.type].outputs[0]! : "value",
      });
    }
  };

  return (
    <Stack
      direction={{ xs: "column", sm: "row" }}
      spacing={1}
      sx={{ alignItems: "flex-start" }}
    >
      <TextField
        select
        label={`${label} kind`}
        value={operand.kind}
        onChange={(e) => changeKind(e.target.value as PaperOperand["kind"])}
        size="small"
        sx={{ minWidth: 130 }}
      >
        {KINDS.map((kind) => (
          <MenuItem key={kind.value} value={kind.value}>
            {kind.label}
          </MenuItem>
        ))}
      </TextField>

      {operand.kind === "price" ? (
        <TextField
          select
          label={`${label} field`}
          value={operand.field}
          onChange={(e) =>
            onChange({
              kind: "price",
              field: e.target.value as PaperPriceField,
            })
          }
          size="small"
          sx={{ minWidth: 110 }}
        >
          {PAPER_PRICE_FIELDS.map((field) => (
            <MenuItem key={field} value={field}>
              {field}
            </MenuItem>
          ))}
        </TextField>
      ) : null}

      {operand.kind === "indicator" ? (
        <>
          <TextField
            select
            label={`${label} indicator`}
            value={operand.id}
            onChange={(e) => {
              const next = indicators.find(
                (item) => item.id === e.target.value,
              );
              onChange({
                kind: "indicator",
                id: e.target.value,
                output: next
                  ? PAPER_INDICATOR_SPECS[next.type].outputs[0]!
                  : operand.output,
              });
            }}
            size="small"
            sx={{ minWidth: 130 }}
          >
            {indicators.map((item) => (
              <MenuItem key={item.id} value={item.id}>
                {item.id} ({item.type})
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            label={`${label} output`}
            value={operand.output}
            onChange={(e) =>
              onChange({
                kind: "indicator",
                id: operand.id,
                output: e.target.value,
              })
            }
            size="small"
            sx={{ minWidth: 130 }}
          >
            {outputs.sort().map((output) => (
              <MenuItem key={output} value={output}>
                {output}
              </MenuItem>
            ))}
          </TextField>
        </>
      ) : null}

      {operand.kind === "constant" ? (
        <TextField
          label={`${label} value`}
          type="number"
          value={Number.isFinite(operand.value) ? operand.value : ""}
          onChange={(e) =>
            onChange({
              kind: "constant",
              value: (e.target as HTMLInputElement).valueAsNumber,
            })
          }
          size="small"
          sx={{ minWidth: 130 }}
        />
      ) : null}
    </Stack>
  );
}
