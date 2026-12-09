-- Paper-trading persistence (#225): owner-scoped strategies with immutable
-- versions, pinned runs, and a restart-safe virtual ledger. Enums are CHECKs,
-- not Postgres ENUMs: adding a value stays a normal migration.
CREATE TABLE paper_strategies (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  enabled     BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_id, name)
);

-- Versions are append-only by convention: edits insert a new version_no, never
-- UPDATE. Runs pin strategy_version_id so history stays reproducible.
CREATE TABLE paper_strategy_versions (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  strategy_id           UUID NOT NULL REFERENCES paper_strategies(id) ON DELETE CASCADE,
  version_no            INTEGER NOT NULL CHECK (version_no >= 1),
  definition            JSONB NOT NULL,
  indicator_set_version TEXT NOT NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (strategy_id, version_no)
);

CREATE TABLE paper_runs (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  strategy_version_id UUID NOT NULL REFERENCES paper_strategy_versions(id) ON DELETE CASCADE,
  kind                TEXT NOT NULL CHECK (kind IN ('backtest', 'live')),
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'paused', 'completed', 'stopped', 'failed', 'cancelled')),
  interval            TEXT NOT NULL CHECK (interval IN ('1h', '1d')),
  date_from           TIMESTAMPTZ,
  date_to             TIMESTAMPTZ,
  starting_balance    NUMERIC NOT NULL CHECK (starting_balance > 0),
  fee_bps             NUMERIC NOT NULL CHECK (fee_bps >= 0),
  slippage_bps        NUMERIC NOT NULL CHECK (slippage_bps >= 0),
  data_source         TEXT NOT NULL DEFAULT 'kraken',
  universe            JSONB NOT NULL,
  idempotency_key     TEXT,
  failure_reason      TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at          TIMESTAMPTZ,
  finished_at         TIMESTAMPTZ,
  UNIQUE (owner_id, idempotency_key),
  CHECK ((status IN ('completed', 'stopped', 'failed', 'cancelled')) = (finished_at IS NOT NULL)),
  CHECK ((kind = 'backtest') = (date_from IS NOT NULL AND date_to IS NOT NULL)),
  CHECK (date_from IS NULL OR date_to IS NULL OR date_from <= date_to)
);

CREATE INDEX paper_runs_owner_idx ON paper_runs (owner_id, created_at DESC);
CREATE INDEX paper_runs_active_idx ON paper_runs (created_at) WHERE status IN ('running', 'paused');

CREATE TABLE paper_portfolios (
  run_id              UUID PRIMARY KEY REFERENCES paper_runs(id) ON DELETE CASCADE,
  cash                NUMERIC NOT NULL CHECK (cash >= 0),
  last_market_data_at TIMESTAMPTZ,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE paper_holdings (
  run_id   UUID NOT NULL REFERENCES paper_runs(id) ON DELETE CASCADE,
  asset    TEXT NOT NULL,
  quantity NUMERIC NOT NULL CHECK (quantity >= 0),
  PRIMARY KEY (run_id, asset)
);

CREATE TABLE paper_orders (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id          UUID NOT NULL REFERENCES paper_runs(id) ON DELETE CASCADE,
  side            TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  type            TEXT NOT NULL CHECK (type IN ('market', 'limit')),
  asset           TEXT NOT NULL,
  quantity        NUMERIC NOT NULL CHECK (quantity > 0),
  limit_price     NUMERIC CHECK (limit_price IS NULL OR limit_price > 0),
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'open', 'filled', 'cancelled', 'rejected')),
  idempotency_key TEXT NOT NULL,
  decided_candle  TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (run_id, idempotency_key),
  CHECK ((type = 'limit') = (limit_price IS NOT NULL))
);

CREATE INDEX paper_orders_run_idx ON paper_orders (run_id, created_at);

-- One integral fill per order in the MVP: no partial fills.
CREATE TABLE paper_fills (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id  UUID NOT NULL UNIQUE REFERENCES paper_orders(id) ON DELETE CASCADE,
  asset     TEXT NOT NULL,
  quantity  NUMERIC NOT NULL CHECK (quantity > 0),
  price     NUMERIC NOT NULL CHECK (price > 0),
  fee       NUMERIC NOT NULL CHECK (fee >= 0),
  candle_ts TIMESTAMPTZ NOT NULL,
  filled_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE paper_checkpoints (
  run_id     UUID NOT NULL REFERENCES paper_runs(id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL CHECK (seq >= 0),
  state      JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, seq)
);

CREATE TABLE paper_run_metrics (
  run_id        UUID PRIMARY KEY REFERENCES paper_runs(id) ON DELETE CASCADE,
  equity_curve  JSONB NOT NULL,
  net_return    NUMERIC NOT NULL,
  max_drawdown  NUMERIC NOT NULL CHECK (max_drawdown >= 0),
  win_rate      NUMERIC NOT NULL CHECK (win_rate >= 0 AND win_rate <= 1),
  trade_count   INTEGER NOT NULL CHECK (trade_count >= 0),
  fees_total    NUMERIC NOT NULL CHECK (fees_total >= 0),
  computed_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
