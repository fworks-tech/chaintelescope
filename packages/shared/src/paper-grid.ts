/**
 * @fileoverview Matemática pura do GRID: arredondamento na fronteira e linhas
 * de preço. Vive no shared para o validador e o engine calcularem exatamente
 * as mesmas linhas quantizadas (ADR-0015).
 * @module shared/paper-grid
 */

/** Arredonda para baixo em 8 casas: preço/quantidade limit na fronteira. */
export function quantizeDown(value: number): number {
  return Math.floor(value * 1e8) / 1e8;
}

/**
 * Linhas do GRID (matemática adaptada de `packages/tools/src/grid` do
 * OpenTrader, Apache-2.0 © bludnic — ver docs/third-party). Aritmético:
 * passo constante; geométrico: razão constante entre linhas.
 */
export function calcGridLines(
  lowerPrice: number,
  upperPrice: number,
  levels: number,
  spacingType: "arithmetic" | "geometric" = "arithmetic",
): number[] {
  if (levels < 2) throw new Error("grid needs at least 2 levels");
  const lines: number[] = [];
  for (let i = 0; i < levels; i += 1) {
    const price =
      spacingType === "geometric"
        ? lowerPrice * Math.pow(upperPrice / lowerPrice, i / (levels - 1))
        : lowerPrice + ((upperPrice - lowerPrice) / (levels - 1)) * i;
    lines.push(quantizeDown(price));
  }
  return lines;
}
