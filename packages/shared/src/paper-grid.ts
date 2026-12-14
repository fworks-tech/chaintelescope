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
  if (!Number.isFinite(value) || value < 0) return value;
  // Trunca os dígitos decimais da representação, sem passar por um inteiro
  // escalado possivelmente impreciso (value*1e8 pode passar de
  // MAX_SAFE_INTEGER e o parse arredondaria para cima antes do floor).
  // Sem viés para cima: tolerância a erro de float é do cálculo chamador.
  const [mantissa, expPart] = String(value).split("e");
  const exponent = expPart === undefined ? 0 : Number(expPart);
  const [intPart = "", fracPart = ""] = (mantissa ?? "").split(".");
  const digits = `${intPart}${fracPart}`;
  const point = intPart.length + exponent; // posição do ponto em `digits`
  const plainInt = point <= 0 ? "0" : digits.slice(0, point).padEnd(point, "0");
  const plainFrac =
    point <= 0 ? "0".repeat(-point) + digits : digits.slice(point) || "0";
  return Number(`${plainInt}.${plainFrac.slice(0, 8)}`);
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
