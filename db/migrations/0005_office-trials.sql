CREATE TABLE office_trials (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  opened_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > opened_at),
  operation_limit integer NOT NULL CHECK (operation_limit BETWEEN 1 AND 20)
);

CREATE TABLE office_trial_operations (
  tenant_id uuid NOT NULL REFERENCES office_trials(tenant_id) ON DELETE CASCADE,
  operation_id uuid NOT NULL,
  admitted_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, operation_id)
);

CREATE TABLE office_trial_telegram_bindings (
  tenant_id uuid PRIMARY KEY REFERENCES office_trials(tenant_id) ON DELETE CASCADE,
  chat_id bigint NOT NULL UNIQUE CHECK (chat_id > 0),
  linked_at timestamptz NOT NULL
);
