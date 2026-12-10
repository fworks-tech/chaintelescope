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
  PAPER_RULE_OPERATORS,
  PAPER_STRATEGY_LIMITS,
  type PaperGroupOperator,
  type PaperIndicatorRef,
  type PaperRuleCondition,
  type PaperRuleGroup,
  type PaperRuleOperator,
} from "@chaintelescope/shared";
import { operatorLabel } from "../lib/paper.ts";
import OperandEditor from "./OperandEditor.tsx";

interface RuleGroupEditorProps {
  readonly title: string;
  readonly group: PaperRuleGroup;
  readonly indicators: readonly PaperIndicatorRef[];
  readonly onChange: (group: PaperRuleGroup) => void;
  /** 1 at the entry/exit root; nested groups increment. Max depth is validated server-side too. */
  readonly depth?: number;
}

function isGroup(
  node: PaperRuleCondition | PaperRuleGroup,
): node is PaperRuleGroup {
  return "conditions" in node;
}

const defaultCondition = (): PaperRuleCondition => ({
  left: { kind: "price", field: "close" },
  op: "gt",
  right: { kind: "constant", value: 0 },
});

export default function RuleGroupEditor({
  title,
  group,
  indicators,
  onChange,
  depth = 1,
}: RuleGroupEditorProps): JSX.Element {
  // Per-kind numbering for accessible names, computed once per render.
  let conditionCount = 0;
  let groupCount = 0;
  const nodeNumbers = group.conditions.map((node) =>
    isGroup(node)
      ? { kind: "group" as const, n: (groupCount += 1) }
      : { kind: "condition" as const, n: (conditionCount += 1) },
  );

  const updateNode = (
    index: number,
    node: PaperRuleCondition | PaperRuleGroup,
  ) => {
    onChange({
      ...group,
      conditions: group.conditions.map((c, i) => (i === index ? node : c)),
    });
  };
  const removeNode = (index: number) => {
    onChange({
      ...group,
      conditions: group.conditions.filter((_, i) => i !== index),
    });
  };

  return (
    <Box>
      <Stack
        direction="row"
        spacing={1}
        sx={{ alignItems: "center", flexWrap: "wrap", gap: 1 }}
      >
        <Typography variant="h6" component="h3">
          {title}
        </Typography>
        <TextField
          select
          label={`${title} group operator`}
          value={group.op}
          onChange={(e) =>
            onChange({ ...group, op: e.target.value as PaperGroupOperator })
          }
          size="small"
          sx={{ minWidth: 150 }}
        >
          <MenuItem value="and">All must match (AND)</MenuItem>
          <MenuItem value="or">Any may match (OR)</MenuItem>
        </TextField>
      </Stack>

      <Stack spacing={1.5} sx={{ mt: 1.5 }}>
        {group.conditions.map((node, i) => {
          if (isGroup(node)) {
            const label = `${title} group ${nodeNumbers[i]!.n}`;
            return (
              <Box
                key={i}
                sx={{
                  border: "1px solid",
                  borderColor: "divider",
                  borderRadius: 2,
                  p: 1.5,
                  ml: { xs: 0, sm: 2 },
                }}
              >
                <Stack
                  direction="row"
                  sx={{
                    alignItems: "flex-start",
                    justifyContent: "space-between",
                  }}
                >
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <RuleGroupEditor
                      title={label}
                      group={node}
                      indicators={indicators}
                      onChange={(next) => updateNode(i, next)}
                      depth={depth + 1}
                    />
                  </Box>
                  <IconButton
                    aria-label={`Remove ${label}`}
                    onClick={() => removeNode(i)}
                    size="small"
                  >
                    ✕
                  </IconButton>
                </Stack>
              </Box>
            );
          }
          const n = nodeNumbers[i]!.n;
          return (
            <Stack
              key={i}
              direction={{ xs: "column", lg: "row" }}
              spacing={1}
              sx={{ alignItems: { lg: "flex-start" } }}
            >
              <OperandEditor
                label={`${title} condition ${n} left`}
                operand={node.left}
                indicators={indicators}
                onChange={(left) => updateNode(i, { ...node, left })}
              />
              <TextField
                select
                label={`${title} condition ${n} operator`}
                value={node.op}
                onChange={(e) =>
                  updateNode(i, {
                    ...node,
                    op: e.target.value as PaperRuleOperator,
                  })
                }
                size="small"
                sx={{ minWidth: 170 }}
              >
                {PAPER_RULE_OPERATORS.map((op) => (
                  <MenuItem key={op} value={op}>
                    {operatorLabel(op)}
                  </MenuItem>
                ))}
              </TextField>
              <OperandEditor
                label={`${title} condition ${n} right`}
                operand={node.right}
                indicators={indicators}
                onChange={(right) => updateNode(i, { ...node, right })}
              />
              <IconButton
                aria-label={`Remove ${title} condition ${n}`}
                onClick={() => removeNode(i)}
                size="small"
              >
                ✕
              </IconButton>
            </Stack>
          );
        })}
      </Stack>

      <Stack direction="row" spacing={1} sx={{ mt: 1.5 }}>
        <Button
          variant="outlined"
          size="small"
          aria-label={`Add condition to ${title}`}
          onClick={() =>
            onChange({
              ...group,
              conditions: [...group.conditions, defaultCondition()],
            })
          }
        >
          Add condition
        </Button>
        {depth < PAPER_STRATEGY_LIMITS.maxDepth ? (
          <Button
            variant="outlined"
            size="small"
            aria-label={`Add group to ${title}`}
            onClick={() =>
              onChange({
                ...group,
                conditions: [
                  ...group.conditions,
                  { op: "and", conditions: [defaultCondition()] },
                ],
              })
            }
          >
            Add group
          </Button>
        ) : null}
      </Stack>
    </Box>
  );
}
