-- A recurring instruction needs its own consent and expiry. Each occurrence
-- enters the ordinary encrypted seven-day queue only when it is due.
CREATE TABLE office_recurrences (
  tenant_id uuid NOT NULL REFERENCES office_trials(tenant_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES customer_users(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  cadence text NOT NULL CHECK (cadence IN ('daily','weekly')),
  first_at timestamptz NOT NULL,
  next_at timestamptz NOT NULL,
  total smallint NOT NULL CHECK (total BETWEEN 2 AND 28 AND (cadence='daily' OR total <= 4)),
  remaining smallint NOT NULL CHECK (remaining BETWEEN 0 AND total),
  payload bytea CHECK (octet_length(payload) BETWEEN 30 AND 12000),
  status text NOT NULL CHECK (status IN ('active','finished','stopped','cancelled')),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id,id),
  CHECK ((status='active') = (payload IS NOT NULL)),
  CHECK (next_at >= first_at AND next_at < expires_at)
);
CREATE INDEX office_recurrences_due ON office_recurrences (tenant_id,next_at) WHERE status='active';
CREATE INDEX office_recurrences_purge ON office_recurrences (expires_at);
