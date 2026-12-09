/**
 * @fileoverview Máquina de estados do run de paper-trading: as arestas
 * permitidas ficam num só lugar. O banco só conhece os CHECKs de campos
 * terminais, não o grafo — ver `ScansRepo.transition` para o padrão.
 * @module api/paper-trading/state-machine
 */

import type { PaperRunStatus } from "../db/schema.js";

export const PAPER_RUN_STATUSES: readonly PaperRunStatus[] = [
  "pending",
  "running",
  "paused",
  "completed",
  "stopped",
  "failed",
  "cancelled",
];

/**
 * Arestas permitidas.
 *
 * `paused` existe só para o live (backtest nunca pausa); `stopped` é o fim
 * normal de um live, `cancelled` o descarte antes de terminar. `failed`
 * volta a `pending` para retry, como nos scans.
 */
export const PAPER_RUN_TRANSITIONS: Record<
  PaperRunStatus,
  readonly PaperRunStatus[]
> = {
  pending: ["running", "cancelled"],
  running: ["paused", "completed", "stopped", "failed", "cancelled"],
  paused: ["running", "stopped", "failed", "cancelled"],
  completed: [],
  stopped: [],
  failed: ["pending"],
  cancelled: [],
};

export class InvalidPaperRunTransitionError extends Error {
  constructor(
    readonly from: PaperRunStatus,
    readonly to: PaperRunStatus,
  ) {
    super(`invalid paper run transition: ${from} -> ${to}`);
    this.name = "InvalidPaperRunTransitionError";
  }
}

/**
 * @param {PaperRunStatus} from - Estado atual.
 * @param {PaperRunStatus} to - Estado destino.
 * @throws {InvalidPaperRunTransitionError} Se a aresta não existir.
 */
export function assertPaperRunTransition(
  from: PaperRunStatus,
  to: PaperRunStatus,
): void {
  if (!PAPER_RUN_TRANSITIONS[from].includes(to)) {
    throw new InvalidPaperRunTransitionError(from, to);
  }
}
