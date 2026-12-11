/**
 * @fileoverview Token bucket e resolução do endereço do cliente: testes
 * puros, sem banco — rodam no `pnpm test` padrão.
 */

import type { Request } from "@hapi/hapi";
import { describe, expect, test } from "vitest";
import { clientAddress } from "../src/http/client-address.js";
import { TokenBucketLimiter } from "../src/plugins/rate-limit.js";

describe("token bucket", () => {
  test("refills at the configured rate and reports the wait", async () => {
    let now = 0;
    const limiter = new TokenBucketLimiter(
      { capacity: 2, refillPerSec: 1 },
      () => now,
    );

    expect((await limiter.tryConsume("ip")).allowed).toBe(true);
    expect((await limiter.tryConsume("ip")).allowed).toBe(true);

    const denied = await limiter.tryConsume("ip");
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterSeconds).toBe(1);

    // Outra chave tem o próprio balde.
    expect((await limiter.tryConsume("other")).allowed).toBe(true);

    now = 1_000;
    expect((await limiter.tryConsume("ip")).allowed).toBe(true);
  });

  test("evicts the oldest bucket when the tracked-key cap is reached", async () => {
    // refill 0 + relógio congelado: nenhum balde volta a encher, então o
    // prune não libera nada — só a expulsão do mais antigo mantém o teto.
    const limiter = new TokenBucketLimiter(
      { capacity: 1, refillPerSec: 0 },
      () => 0,
    );

    for (let i = 0; i < 10_000; i += 1) {
      expect((await limiter.tryConsume(`k${i}`)).allowed).toBe(true);
    }

    // Chave nova além do cap expulsa a mais antiga (k0).
    expect((await limiter.tryConsume("overflow")).allowed).toBe(true);
    // k0 foi expulso: volta com o balde cheio mesmo sem refill.
    expect((await limiter.tryConsume("k0")).allowed).toBe(true);
    // Quem ficou rastreado continua sem tokens.
    expect((await limiter.tryConsume("k9999")).allowed).toBe(false);
    expect((await limiter.tryConsume("overflow")).allowed).toBe(false);
  });

  test("clientAddress resolves the forwarded client over the proxy peer", () => {
    const fake = (
      headers: Record<string, string>,
      remoteAddress = "10.0.31.89",
    ) =>
      ({ headers, info: { remoteAddress } }) as unknown as Request;

    // Sem XFF (dev local, testes): vale o peer do socket.
    expect(clientAddress(fake({}))).toBe("10.0.31.89");
    // XFF de uma entrada: acesso direto pelo ALB (o anexo é o cliente).
    expect(clientAddress(fake({ "x-forwarded-for": "203.0.113.7" }))).toBe(
      "203.0.113.7",
    );
    // Caminho web: o ALB anexa o egresso do Vercel por último (pulado) e o
    // Vercel anexa o cliente logo antes dele.
    expect(
      clientAddress(fake({ "x-forwarded-for": "203.0.113.7, 10.0.0.9" })),
    ).toBe("203.0.113.7");
    // Entrada forjada à esquerda do segmento confiável é ignorada: só vale
    // o anexo do Vercel, não a alegação que chegou antes dele.
    expect(
      clientAddress(
        fake({ "x-forwarded-for": "198.51.100.1, 203.0.113.7, 10.0.0.9" }),
      ),
    ).toBe("203.0.113.7");
    // Entradas vazias são ignoradas; XFF só com espaços cai no peer.
    expect(
      clientAddress(fake({ "x-forwarded-for": " , 203.0.113.8" })),
    ).toBe("203.0.113.8");
    expect(clientAddress(fake({ "x-forwarded-for": "  " }))).toBe("10.0.31.89");
  });
});
