-- An attempt is a random state digest, never the OAuth code or verifier.
-- A disconnected or superseded attempt cannot commit a delayed callback.
CREATE TABLE office_gmail_grants (
  tenant_id uuid NOT NULL REFERENCES office_trials(tenant_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES customer_users(id) ON DELETE CASCADE,
  attempt text NOT NULL CHECK (length(attempt) = 64),
  pending_until timestamptz NOT NULL,
  sealed bytea CHECK (octet_length(sealed) BETWEEN 30 AND 4125),
  PRIMARY KEY (tenant_id, user_id)
);
