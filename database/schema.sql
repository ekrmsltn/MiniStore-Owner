CREATE SCHEMA IF NOT EXISTS owner_support;

CREATE TABLE IF NOT EXISTS owner_support.telegram_user_profiles (
  telegram_id bigint PRIMARY KEY,
  username text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS owner_support.tickets (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  requester_telegram_id bigint NOT NULL,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'claimed', 'waiting', 'resolved')),
  assignee_telegram_id bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS tickets_one_active_per_requester
  ON owner_support.tickets (requester_telegram_id)
  WHERE status <> 'resolved';

CREATE INDEX IF NOT EXISTS tickets_queue_order
  ON owner_support.tickets (status, updated_at DESC)
  WHERE status <> 'resolved';

CREATE TABLE IF NOT EXISTS owner_support.messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id bigint NOT NULL REFERENCES owner_support.tickets(id) ON DELETE CASCADE,
  sender_telegram_id bigint NOT NULL,
  sender_role text NOT NULL CHECK (sender_role IN ('requester', 'staff')),
  body text NOT NULL CHECK (length(body) > 0),
  telegram_update_id bigint UNIQUE,
  telegram_message_id bigint,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE owner_support.messages
  ADD COLUMN IF NOT EXISTS telegram_message_id bigint;

CREATE INDEX IF NOT EXISTS messages_ticket_order
  ON owner_support.messages (ticket_id, created_at, id);

CREATE INDEX IF NOT EXISTS messages_ticket_update_order
  ON owner_support.messages
    (ticket_id, telegram_update_id DESC NULLS LAST, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS messages_requester_rate_limit
  ON owner_support.messages (sender_telegram_id, created_at)
  WHERE sender_role = 'requester';

CREATE TABLE IF NOT EXISTS owner_support.blocked_requesters (
  requester_telegram_id bigint PRIMARY KEY,
  blocked_by_telegram_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS owner_support.ticket_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id bigint NOT NULL REFERENCES owner_support.tickets(id) ON DELETE CASCADE,
  actor_telegram_id bigint NOT NULL,
  event_type text NOT NULL
    CHECK (event_type IN ('claimed', 'handed_over', 'reply_queued', 'resolved')),
  from_assignee_telegram_id bigint,
  to_assignee_telegram_id bigint,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ticket_events_order
  ON owner_support.ticket_events (ticket_id, created_at, id);

CREATE TABLE IF NOT EXISTS owner_support.outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dedupe_key text NOT NULL UNIQUE,
  ticket_id bigint NOT NULL REFERENCES owner_support.tickets(id) ON DELETE CASCADE,
  recipient_telegram_id bigint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('staff_notification', 'requester_reply')),
  body text,
  reply_to_message_id bigint,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_expires_at timestamptz,
  lease_token uuid,
  delivered_at timestamptz,
  dead_lettered_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE owner_support.outbox
  ADD COLUMN IF NOT EXISTS reply_to_message_id bigint;

CREATE INDEX IF NOT EXISTS outbox_ready
  ON owner_support.outbox (available_at, id)
  WHERE delivered_at IS NULL AND dead_lettered_at IS NULL;

CREATE TABLE IF NOT EXISTS owner_support.staff_notification_messages (
  ticket_id bigint NOT NULL REFERENCES owner_support.tickets(id) ON DELETE CASCADE,
  recipient_telegram_id bigint NOT NULL,
  telegram_message_id bigint NOT NULL,
  inline_keyboard jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ticket_id, recipient_telegram_id, telegram_message_id)
);

ALTER TABLE owner_support.staff_notification_messages
  ADD COLUMN IF NOT EXISTS inline_keyboard jsonb;

UPDATE owner_support.staff_notification_messages
SET inline_keyboard = '[]'::jsonb
WHERE inline_keyboard IS NULL;

ALTER TABLE owner_support.staff_notification_messages
  ALTER COLUMN inline_keyboard SET NOT NULL;

CREATE INDEX IF NOT EXISTS staff_notification_messages_chat_message
  ON owner_support.staff_notification_messages
    (recipient_telegram_id, telegram_message_id);

CREATE TABLE IF NOT EXISTS owner_support.telegram_updates (
  update_id bigint PRIMARY KEY,
  update_data jsonb,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_expires_at timestamptz,
  lease_token uuid,
  processed_at timestamptz,
  dead_lettered_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT telegram_updates_payload_state_check CHECK (
    (processed_at IS NULL AND dead_lettered_at IS NULL AND update_data IS NOT NULL)
    OR (processed_at IS NOT NULL AND dead_lettered_at IS NULL AND update_data IS NULL)
    OR (processed_at IS NULL AND dead_lettered_at IS NOT NULL AND update_data IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS telegram_updates_ready
  ON owner_support.telegram_updates (available_at, update_id)
  WHERE processed_at IS NULL AND dead_lettered_at IS NULL;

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

CREATE TABLE IF NOT EXISTS owner_support.schema_migrations (
  version integer PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO owner_support.schema_migrations (version)
VALUES (3)
ON CONFLICT (version) DO NOTHING;