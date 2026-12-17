-- Scope credentials expire no later than the parent execution lease. Only
-- the digest is stored; the random credential is sent privately to the Runner.
CREATE TABLE office_knowledge_grants (
  digest text PRIMARY KEY CHECK (digest ~ '^[a-f0-9]{64}$'),
  tenant_id uuid NOT NULL,
  owner_id uuid NOT NULL REFERENCES customer_users(id) ON DELETE CASCADE,
  job_id uuid NOT NULL,
  position smallint NOT NULL,
  lease_id uuid NOT NULL,
  project text NOT NULL CHECK (char_length(project) BETWEEN 1 AND 100 AND project = btrim(project)),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  read_attempts smallint NOT NULL DEFAULT 0 CHECK (read_attempts BETWEEN 0 AND 4),
  UNIQUE (tenant_id,job_id,position,lease_id),
  FOREIGN KEY (tenant_id,job_id,position) REFERENCES office_workflow_steps(tenant_id,job_id,position) ON DELETE CASCADE
);
