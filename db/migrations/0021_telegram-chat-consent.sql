-- Each explicit consent is tied to this exact personal binding, never just a tenant.
ALTER TABLE office_trial_telegram_bindings
  ADD COLUMN conversation_id uuid,
  ADD COLUMN conversation_since timestamptz,
  ADD CONSTRAINT telegram_consent_pair CHECK
    ((conversation_id IS NULL) = (conversation_since IS NULL));
