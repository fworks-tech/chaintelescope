/**
 * @fileoverview Rate limit por token bucket nas rotas caras (`/scans` e
 * `/auth/*`). Interface pronta para um backend Redis; a implementação é
 * em memória e por processo.
 * @module api/plugins/rate-limit
 */

import type { Plugin, Request, Server } from "@hapi/hapi";
import { TooManyRequestsError } from "../errors/index.js";

export interface RateLimitDecision {
  readonly allowed: boolean;
  /** Segundos até o próximo token; 0 quando permitido. */
  readonly retryAfterSeconds: number;
}

export interface RateLimiter {
  tryConsume(key: string): Promise<RateLimitDecision>;
}

export interface BucketOptions {
  readonly capacity: number;
  /** Tokens repostos por segundo (capacidade / janela). */
  readonly refillPerSec: number;
}

interface Bucket {
  tokens: number;
  lastRefillAt: number;
}

const MAX_TRACKED_KEYS = 10_000;

export class TokenBucketLimiter implements RateLimiter {
  readonly #buckets = new Map<string, Bucket>();
  readonly #now: () => number;

  constructor(
    private readonly options: BucketOptions,
    now: () => number = Date.now,
  ) {
    this.#now = now;
  }

  async tryConsume(key: string): Promise<RateLimitDecision> {
    if (this.#buckets.size >= MAX_TRACKED_KEYS) this.#prune();

    const now = this.#now();
    const current = this.#buckets.get(key) ?? {
      tokens: this.options.capacity,
      lastRefillAt: now,
    };

    const elapsedSec = Math.max(0, now - current.lastRefillAt) / 1_000;
    const tokens = Math.min(
      this.options.capacity,
      current.tokens + elapsedSec * this.options.refillPerSec,
    );

    if (tokens < 1) {
      this.#buckets.set(key, { tokens, lastRefillAt: now });
      return {
        allowed: false,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((1 - tokens) / this.options.refillPerSec),
        ),
      };
    }

    this.#buckets.set(key, { tokens: tokens - 1, lastRefillAt: now });
    return { allowed: true, retryAfterSeconds: 0 };
  }

  #prune(): void {
    const now = this.#now();
    for (const [key, bucket] of this.#buckets) {
      const refilled =
        bucket.tokens +
        ((now - bucket.lastRefillAt) / 1_000) * this.options.refillPerSec;
      if (refilled >= this.options.capacity) this.#buckets.delete(key);
    }
  }
}

export interface RateLimitRule {
  readonly prefix: string;
  readonly capacity: number;
  readonly refillPerSec: number;
}

const DEFAULT_RULES: readonly RateLimitRule[] = [
  // Upload e leitura de scans: 30/min.
  { prefix: "/scans", capacity: 30, refillPerSec: 30 / 60 },
  // Market routes são públicas e chamam provedores externos; 30/min por IP.
  { prefix: "/api", capacity: 30, refillPerSec: 30 / 60 },
  // Backtest busca candles externos; submit e leitura juntos: 10/min.
  { prefix: "/paper/backtests", capacity: 10, refillPerSec: 10 / 60 },
  // Login é a rota mais cara (Argon2id); 5/min por IP.
  { prefix: "/auth/login", capacity: 5, refillPerSec: 5 / 60 },
  { prefix: "/auth", capacity: 10, refillPerSec: 10 / 60 },
];

const EXEMPT = new Set(["/healthz", "/readyz"]);

export interface RateLimitOptions {
  /** Desliga o limite (testes de outras rotas). */
  readonly enabled?: boolean;
  readonly now?: () => number;
  readonly rules?: readonly RateLimitRule[];
  /**
   * Entradas do `X-Forwarded-For` anexadas pelos proxies confiáveis a pular
   * da direita ao resolver o cliente (ver `clientAddress`). Padrão 1 (ALB);
   * 0 confia só no anexo do ALB (válido se o Vercel sumir do caminho).
   */
  readonly trustedProxyHops?: number;
}

function matches(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * Endereço do cliente para chaves de limite por IP, resolvido pela cadeia
 * de proxies confiáveis.
 *
 * Atrás do ALB (e dos rewrites do Vercel) o peer do socket é o nó do proxy,
 * compartilhado por todos os clientes; usar `remoteAddress` colocaria todo
 * mundo no mesmo balde. Cada proxy anexa o endereço de quem o chamou ao
 * `X-Forwarded-For`: a entrada mais à direita é o peer que o ALB recebeu
 * (egresso do Vercel no caminho web), não o cliente. `trustedProxyHops`
 * pula esse segmento confiável a partir da direita — 1 por padrão (só o
 * anexo do ALB) — e o cliente é a primeira entrada além dele; entradas à
 * esquerda disso foram alegadas pelo cliente antes do primeiro proxy e são
 * ignoradas. Sem XFF, vale o peer do socket.
 *
 * shortcut: falar direto com o ALB com 2+ entradas forjadas resolve para a
 * entrada alegada (não há como distinguir, na aplicação, de uma cadeia
 * Vercel+ALB honesta). Mitigar de verdade exige restringir a origem ao
 * egresso do Vercel (WAF/security group), não parsing de cabeçalho. O
 * throttle de login mantém a chave por e-mail como trava independente.
 */
export function clientAddress(
  request: Request,
  trustedProxyHops = 1,
): string {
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
  const index = Math.max(0, entries.length - 1 - trustedProxyHops);
  return entries[index] ?? request.info.remoteAddress;
}

function requestKey(request: Request, trustedProxyHops: number): string {
  const credentials = request.auth.credentials as
    { user?: unknown } | null | undefined;
  return typeof credentials?.user === "string"
    ? `user:${credentials.user}`
    : `ip:${clientAddress(request, trustedProxyHops)}`;
}

export function rateLimitPlugin(options: RateLimitOptions = {}): Plugin<void> {
  return {
    name: "rate-limit",
    version: "0.0.0",
    register(server: Server) {
      if (options.enabled === false) return;

      const rules = options.rules ?? DEFAULT_RULES;
      const trustedProxyHops = Math.max(
        0,
        Math.floor(options.trustedProxyHops ?? 1),
      );
      const limiters = rules.map(
        (rule) =>
          [
            rule,
            new TokenBucketLimiter(rule, options.now ?? Date.now),
          ] as const,
      );

      server.ext("onPreHandler", async (request, h) => {
        if (request.method === "options" || EXEMPT.has(request.path)) {
          return h.continue;
        }

        const matched = limiters.find(([rule]) =>
          matches(request.path, rule.prefix),
        );
        if (matched === undefined) return h.continue;

        const [rule, limiter] = matched;
        const decision = await limiter.tryConsume(
          requestKey(request, trustedProxyHops),
        );
        if (!decision.allowed) {
          throw new TooManyRequestsError(
            "rate_limited",
            "Too many requests",
            decision.retryAfterSeconds,
          );
        }

        return h.continue;
      });
    },
  };
}
