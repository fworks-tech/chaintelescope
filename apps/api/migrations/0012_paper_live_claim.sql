-- Live paper runner (#219, ADR-0014): claim exclusivo de worker por lease.
-- Um UPDATE condicional serializa os competidores no Postgres; claim vencido
-- (processo morto) é reclamável de novo sem tocar o checkpoint.
ALTER TABLE paper_runs
  ADD COLUMN claim_owner TEXT,
  ADD COLUMN claim_expires_at TIMESTAMPTZ;
