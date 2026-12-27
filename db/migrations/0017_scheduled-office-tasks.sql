-- Keep future jobs out of the old worker's queued/running lease query during
-- a rolling upgrade or application rollback. Existing rows stay immediate.
ALTER TABLE office_task_jobs
  ADD COLUMN scheduled_at timestamptz,
  DROP CONSTRAINT office_task_jobs_status_check,
  DROP CONSTRAINT office_task_content_state,
  ADD CONSTRAINT office_task_jobs_status_check CHECK
    (status IN ('scheduled','queued','running','completed','failed','cancelled')),
  ADD CONSTRAINT office_task_content_state CHECK (
    ((status IN ('scheduled','queued','running')) = (payload IS NOT NULL))
    AND ((status = 'completed') = (result IS NOT NULL))
  ),
  ADD CONSTRAINT office_task_schedule_check CHECK (
    (status <> 'scheduled' OR (scheduled_at IS NOT NULL AND attempts = 0))
    AND (scheduled_at IS NULL OR
      (scheduled_at > created_at AND scheduled_at <= created_at + interval '24 hours'
       AND scheduled_at < expires_at AND status <> 'queued'))
  );

CREATE INDEX office_task_scheduled_idx ON office_task_jobs (tenant_id, scheduled_at)
  WHERE status = 'scheduled';
