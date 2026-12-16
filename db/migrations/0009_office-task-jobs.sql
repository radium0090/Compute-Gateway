-- No plaintext inputs or outputs. An explicitly saved task stores ciphertext
-- sealed to this tenant, task, and purpose. Ordinary chat never writes here.
CREATE TABLE office_task_jobs (
  tenant_id uuid NOT NULL REFERENCES office_trials(tenant_id) ON DELETE CASCADE,
  id uuid NOT NULL,
  kind text NOT NULL CHECK (kind = 'leader_text'),
  payload bytea CHECK (octet_length(payload) BETWEEN 29 AND 12000),
  result bytea CHECK (octet_length(result) BETWEEN 29 AND 24000),
  notify boolean NOT NULL DEFAULT false,
  notice_chat_id bigint CHECK (notice_chat_id > 0),
  notice text NOT NULL DEFAULT 'off'
    CHECK (notice IN ('off', 'pending', 'attempted', 'delivered', 'not_confirmed')),
  status text NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 2),
  lease_id uuid,
  lease_until timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, id) REFERENCES office_trial_operations (tenant_id, operation_id) ON DELETE CASCADE,
  CONSTRAINT office_task_lease_state CHECK (
    (status = 'running' AND lease_id IS NOT NULL AND lease_until IS NOT NULL AND attempts > 0)
    OR (status <> 'running' AND lease_id IS NULL AND lease_until IS NULL)
  ),
  CONSTRAINT office_task_content_state CHECK (
    ((status IN ('queued', 'running')) = (payload IS NOT NULL))
    AND ((status = 'completed') = (result IS NOT NULL))
  ),
  CONSTRAINT office_task_notice_state CHECK (
    notify = (notice_chat_id IS NOT NULL)
    AND (notice = 'off' OR (notify AND status IN ('completed', 'failed')))
  )
);

CREATE INDEX office_task_runnable_idx ON office_task_jobs (tenant_id, created_at, id)
  WHERE status IN ('queued', 'running');
CREATE INDEX office_task_expiry_idx ON office_task_jobs (expires_at);
CREATE INDEX office_task_notice_idx ON office_task_jobs (tenant_id, updated_at, id)
  WHERE notice = 'pending';
