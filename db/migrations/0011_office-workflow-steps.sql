-- The parent task (0009) owns acceptance, quota, expiry and cancellation.
-- Output is ciphertext sealed to tenant, job and step. Never store raw logs here.
ALTER TABLE office_task_jobs
  DROP CONSTRAINT office_task_jobs_kind_check,
  ADD CONSTRAINT office_task_jobs_kind_check CHECK (kind IN ('leader_text','leader_workflow'));

CREATE TABLE office_workflow_steps (
  tenant_id uuid NOT NULL,
  job_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position BETWEEN 0 AND 5),
  role text NOT NULL CHECK (role IN ('leader','researcher','writer','reviewer','engineer')),
  action text NOT NULL CHECK (action IN ('respond','search_public','search_knowledge','draft','review','code')),
  dependencies smallint[] NOT NULL CHECK (cardinality(dependencies) <= 5),
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','working','completed','failed')),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 2),
  run_lease_id uuid,
  result bytea CHECK (octet_length(result) BETWEEN 29 AND 12029),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, job_id, position),
  FOREIGN KEY (tenant_id, job_id) REFERENCES office_task_jobs(tenant_id, id) ON DELETE CASCADE,
  CHECK ((status = 'working') = (run_lease_id IS NOT NULL)),
  CHECK ((status = 'completed') = (result IS NOT NULL)),
  CHECK ((status = 'waiting') = (attempts = 0)),
  CHECK (0 <= ALL (dependencies) AND position > ALL (dependencies)),
  CHECK (
    (role = 'leader' AND action = 'respond')
    OR (role = 'researcher' AND action IN ('search_public','search_knowledge'))
    OR (role = 'writer' AND action = 'draft')
    OR (role = 'reviewer' AND action = 'review')
    OR (role = 'engineer' AND action = 'code')
  )
);
