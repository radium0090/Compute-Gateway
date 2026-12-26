-- Separate from access policy and the trial admission ledger. No real money.
CREATE TABLE office_credit_entries (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  delta integer NOT NULL CHECK (abs(delta) BETWEEN 1 AND 100000),
  balance integer NOT NULL CHECK (balance BETWEEN 0 AND 1000000),
  reason text NOT NULL CHECK (reason IN ('grant','correction')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX office_credit_entries_tenant ON office_credit_entries (tenant_id, created_at DESC);

-- Text placements only. No script, tracking pixels, per-user identifiers or external assets.
CREATE TABLE office_sponsors (
  id uuid PRIMARY KEY,
  advertiser varchar(60) NOT NULL,
  headline varchar(90) NOT NULL,
  destination varchar(512) NOT NULL,
  locale text NOT NULL CHECK (locale IN ('ja','zh','en')),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Record mail state, not message content; an ambiguous delivery is never auto-retried.
CREATE TABLE inquiry_replies (
  id uuid PRIMARY KEY,
  inquiry_id uuid NOT NULL REFERENCES business_inquiries(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('pending','accepted','failed','unknown')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX inquiry_reply_pending ON inquiry_replies(inquiry_id) WHERE status IN ('pending','unknown');
