-- Existing tenant-only chats remain valid for task notices, not personal mail.
ALTER TABLE office_trial_telegram_bindings
  ADD COLUMN confirmed_by uuid REFERENCES customer_users(id) ON DELETE SET NULL;

CREATE TABLE office_mail_watches (
  tenant_id uuid PRIMARY KEY REFERENCES office_trial_telegram_bindings(tenant_id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  FOREIGN KEY (tenant_id,user_id) REFERENCES office_gmail_grants(tenant_id,user_id) ON DELETE CASCADE,
  id uuid UNIQUE NOT NULL,
  chat_id bigint NOT NULL CHECK (chat_id>0),
  attempt text NOT NULL CHECK(length(attempt)=64),
  payload bytea NOT NULL CHECK(octet_length(payload) BETWEEN 30 AND 2048),
  cadence text NOT NULL CHECK(cadence IN ('daily','weekly')),
  next_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  run_id uuid,
  checked_at timestamptz,
  fingerprint text CHECK(length(fingerprint)=64),
  outcome text NOT NULL DEFAULT 'scheduled' CHECK(outcome IN
    ('scheduled','empty','unchanged','sent','unconfirmed','failed','stopped','exhausted'))
);
