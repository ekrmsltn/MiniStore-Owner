ALTER TABLE owner_support.telegram_updates
  ADD COLUMN dead_lettered_at timestamptz;

ALTER TABLE owner_support.telegram_updates
  DROP CONSTRAINT IF EXISTS telegram_updates_check;

ALTER TABLE owner_support.telegram_updates
  ADD CONSTRAINT telegram_updates_payload_state_check CHECK (
    (processed_at IS NULL AND dead_lettered_at IS NULL AND update_data IS NOT NULL)
    OR (processed_at IS NOT NULL AND dead_lettered_at IS NULL AND update_data IS NULL)
    OR (processed_at IS NULL AND dead_lettered_at IS NOT NULL AND update_data IS NULL)
  );

ALTER TABLE owner_support.outbox
  ADD COLUMN dead_lettered_at timestamptz;

ALTER TABLE owner_support.outbox
  ALTER COLUMN body DROP NOT NULL;

UPDATE owner_support.outbox
SET body = NULL
WHERE delivered_at IS NOT NULL;

DROP INDEX IF EXISTS owner_support.outbox_ready;

CREATE INDEX outbox_ready
  ON owner_support.outbox (available_at, id)
  WHERE delivered_at IS NULL AND dead_lettered_at IS NULL;

DROP INDEX IF EXISTS owner_support.telegram_updates_ready;

CREATE INDEX telegram_updates_ready
  ON owner_support.telegram_updates (available_at, update_id)
  WHERE processed_at IS NULL AND dead_lettered_at IS NULL;