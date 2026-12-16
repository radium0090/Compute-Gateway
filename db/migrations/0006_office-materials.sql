CREATE TABLE office_materials (
  tenant_id uuid NOT NULL REFERENCES office_trials(tenant_id) ON DELETE CASCADE,
  id uuid NOT NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  project text NOT NULL CHECK (char_length(project) <= 100),
  content text NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 2097152),
  bytes integer GENERATED ALWAYS AS (octet_length(content)) STORED,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
