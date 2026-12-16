-- The default schema must migrate without the optional vector extension.
-- The development adapter casts these bounded arrays only when pgvector is available.
CREATE TABLE office_semantic_sources (
  tenant_id uuid NOT NULL,
  material_id uuid NOT NULL,
  profile text NOT NULL,
  intent uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  indexed_at timestamptz,
  PRIMARY KEY (tenant_id, material_id),
  FOREIGN KEY (tenant_id, material_id)
    REFERENCES office_materials (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE office_semantic_passages (
  tenant_id uuid NOT NULL,
  material_id uuid NOT NULL,
  position integer NOT NULL CHECK (position BETWEEN 0 AND 47),
  source_line integer NOT NULL CHECK (source_line > 0),
  excerpt text NOT NULL CHECK (octet_length(excerpt) BETWEEN 1 AND 6144),
  embedding real[] NOT NULL CHECK (cardinality(embedding) BETWEEN 1 AND 3072),
  PRIMARY KEY (tenant_id, material_id, position),
  FOREIGN KEY (tenant_id, material_id)
    REFERENCES office_semantic_sources (tenant_id, material_id) ON DELETE CASCADE
);
