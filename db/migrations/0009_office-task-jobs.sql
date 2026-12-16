-- Durable metadata only. Do not use this table to store prompts, attachments,
-- connector events, provider replies or drafts.
CREATE TABLE office_task_jobs (
  tenant_id uuid NOT NULL REFERENCES office_trials(tenant_id) ON DELETE CASCADE,
  id uuid NOT NULL,
  fixture text NOT NULL CHECK (fixture IN ('ja-delivery', 'zh-quote')),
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
  )
);

CREATE INDEX office_task_runnable_idx ON office_task_jobs (tenant_id, created_at, id)
  WHERE status IN ('queued', 'running');
CREATE INDEX office_task_expiry_idx ON office_task_jobs (expires_at);
