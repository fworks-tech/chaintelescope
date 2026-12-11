/**
 * @fileoverview Endereço do cliente para chaves de limite por IP, resolvido
 * pela cadeia de proxies confiáveis.
 * @module api/http/client-address
 */

import type { Request } from "@hapi/hapi";

/** Entradas do `X-Forwarded-For` anexadas pelo ALB a pular da direita. */
const TRUSTED_PROXY_HOPS = 1;

/**
 * Atrás do ALB (e dos rewrites do Vercel) o peer do socket é o nó do proxy,
 * compartilhado por todos os clientes; usar `remoteAddress` colocaria todo
 * mundo no mesmo balde. Cada proxy anexa o endereço de quem o chamou ao
 * `X-Forwarded-For`: a entrada mais à direita é o peer que o ALB recebeu
 * (egresso do Vercel no caminho web), não o cliente. Pulando esse segmento
 * confiável, o cliente é a primeira entrada além dele; entradas à esquerda
 * disso foram alegadas pelo cliente antes do primeiro proxy e são ignoradas.
 * Sem XFF, vale o peer do socket.
 *
 * shortcut: falar direto com o ALB com 2+ entradas forjadas resolve para a
 * entrada alegada (não há como distinguir, na aplicação, de uma cadeia
 * Vercel+ALB honesta). Mitigar de verdade exige restringir a origem ao
 * tráfego do Vercel (header secreto de origem, issue #239), não parsing de
 * cabeçalho. O throttle de login mantém a chave por e-mail como trava
 * independente.
 */
export function clientAddress(request: Request): string {
  const forwarded: unknown = request.headers["x-forwarded-for"];
  const raw =
    typeof forwarded === "string"
      ? forwarded
      : Array.isArray(forwarded)
        ? forwarded.join(",")
        : undefined;
  const entries =
    raw
      ?.split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0) ?? [];
  if (entries.length === 0) return request.info.remoteAddress;
  const index = Math.max(0, entries.length - 1 - TRUSTED_PROXY_HOPS);
  return entries[index] ?? request.info.remoteAddress;
}
