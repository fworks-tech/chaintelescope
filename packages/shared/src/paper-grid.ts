/**
 * @fileoverview Matemática pura do GRID: arredondamento na fronteira e linhas
 * de preço. Vive no shared para o validador e o engine calcularem exatamente
 * as mesmas linhas quantizadas (ADR-0015).
 * @module shared/paper-grid
 */

/**
 * Arredonda para baixo em 8 casas: preço/quantidade limit na fronteira.
 * Deslocamento decimal via notação científica: `value * 1e8` em float não é
 * idempotente (0.29 * 1e8 = 28999999.999…), o que derrubava preços que já
 * estavam em 8 casas; `"0.29e8"` faz parse exato para 29000000.
 */
export function quantizeDown(value: number): number {
  if (!Number.isFinite(value)) return value;
  // +1e-4 na escala 1e8 (um décimo de milésimo de tick) absorve erro de float
  // de contas como 100 * (1 - 0.34) = 65.99999999999999 sem subir um tick real.
  const floorShifted = (shifted: number) => Math.floor(shifted + 1e-4) / 1e8;
  const shifted = Number(`${value}e8`);
  if (Number.isFinite(shifted)) return floorShifted(shifted);
  // value em notação exponencial (ex.: 1e-9): soma o expoente antes de parsear.
  const [mantissa, exponent] = String(value).split("e");
  const shiftedExp = Number(`${mantissa}e${Number(exponent ?? 0) + 8}`);
  return floorShifted(shiftedExp);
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
    // Endpoints são os bounds configurados, quantizados direto: interpolar
    // até eles acumula erro de float (ex.: 30 viraria 29.99999999).
    if (i === 0) {
      lines.push(quantizeDown(lowerPrice));
    } else if (i === levels - 1) {
      lines.push(quantizeDown(upperPrice));
    } else {
      const price =
        spacingType === "geometric"
          ? lowerPrice * Math.pow(upperPrice / lowerPrice, i / (levels - 1))
          : lowerPrice + ((upperPrice - lowerPrice) / (levels - 1)) * i;
      lines.push(quantizeDown(price));
    }
  }
  return lines;
}
