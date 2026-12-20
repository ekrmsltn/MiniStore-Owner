CREATE TABLE IF NOT EXISTS owner_support.telegram_updates (
  update_id bigint PRIMARY KEY,
  update_data jsonb,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_expires_at timestamptz,
  lease_token uuid,
  processed_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (processed_at IS NULL AND update_data IS NOT NULL)
    OR (processed_at IS NOT NULL AND update_data IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS telegram_updates_ready
  ON owner_support.telegram_updates (available_at, update_id)
  WHERE processed_at IS NULL;

CREATE TABLE IF NOT EXISTS owner_support.requester_moderation_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  requester_telegram_id bigint NOT NULL,
  actor_telegram_id bigint NOT NULL,
  action text NOT NULL CHECK (action IN ('blocked', 'unblocked')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS requester_moderation_events_order
  ON owner_support.requester_moderation_events
    (requester_telegram_id, created_at DESC, id DESC);