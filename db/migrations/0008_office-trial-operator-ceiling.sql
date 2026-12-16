-- Permit explicitly granted operator allowances without changing the standard
-- trial grant, renewing existing trials, or rewriting the usage ledger.
ALTER TABLE office_trials
  DROP CONSTRAINT office_trials_operation_limit_check,
  ADD CONSTRAINT office_trials_operation_limit_check
    CHECK (operation_limit BETWEEN 1 AND 999);
