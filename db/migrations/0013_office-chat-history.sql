-- Private, opt-in Console transcripts. Gateway and connector traffic never
-- enter these tables. Store sealed payloads only; no plaintext search index.
CREATE TABLE office_chat_preferences (
  user_id uuid PRIMARY KEY REFERENCES customer_users(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  enabled boolean NOT NULL,
  generation bigint NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, user_id)
);

CREATE TABLE office_chat_turns (
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT (statement_timestamp() + interval '30 days'),
  sealed bytea NOT NULL CHECK (octet_length(sealed) BETWEEN 30 AND 32768),
  PRIMARY KEY (tenant_id, user_id, id),
  FOREIGN KEY (tenant_id, user_id)
    REFERENCES office_chat_preferences (tenant_id, user_id) ON DELETE CASCADE
);

CREATE INDEX office_chat_recent_idx
  ON office_chat_turns (tenant_id, user_id, created_at DESC, id DESC);
CREATE INDEX office_chat_expiry_idx ON office_chat_turns (expires_at);
