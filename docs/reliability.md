# Runtime reliability

The service uses separate durable paths for inbound polling updates and outbound Telegram messages. Each worker uses database state and lease expiry to recover work after interruption. These mechanisms improve durability but do not provide exactly-once Telegram delivery.

## Long polling and inbound update queue

When `WEBHOOK_URL` is empty, the service calls Telegram `getUpdates` and stores each batch in `owner_support.telegram_updates` before advancing the Telegram offset. Update IDs are unique. A database failure while enqueuing a batch leaves the offset unchanged, so Telegram can return that batch again.

The queue claims the next available update with a 90-second lease and `FOR UPDATE SKIP LOCKED`. Successful handlers mark updates processed and clear their JSON payload. A failed handler is rescheduled with exponential backoff capped at one hour, allowing later queued updates to proceed instead of holding the whole stream behind one error. After five attempts, logs include `alert: true`; configure host log alerts and investigate persistent failures. The retention worker runs hourly; after 30 days, an unprocessed update is dead-lettered and its JSON payload is cleared, with `alert: true` logged. Processed/dead-lettered queue metadata older than a further 30 days is deleted.

Business operations also use the Telegram update ID where applicable to limit duplicates when a handler is retried. A crash after a side effect but before update completion may still cause the update handler to run again; command paths that create persistent messages are designed to be idempotent.

## Webhook transport

When `WEBHOOK_URL` is set, the app registers `https://…/telegram/webhook` with Telegram and validates the `X-Telegram-Bot-Api-Secret-Token` header using a timing-safe comparison. The JSON body is limited to 1 MiB and must include a safe integer `update_id`. The request returns success only after `bot.handleUpdate` finishes; a handler error returns a failure response so Telegram may retry it.

Webhook mode handles updates directly rather than placing them in the polling `telegram_updates` queue. Persistent application operations and outbound delivery still use PostgreSQL. Run only one active consumer for a bot token.

## Outbox deliveries

Requester replies and staff notifications are committed to `owner_support.outbox` in the same transaction as the related ticket/message changes. `src/outbox.ts` claims an item, sends it with the bot, then marks it delivered and clears its duplicate message body. Telegram failures are recorded and retried with exponential backoff capped at one hour. If delivery has not succeeded after 30 days, the item is dead-lettered, its body is cleared, and an alert is logged; it will no longer be retried. The source ticket/message remains available according to ticket retention, so operators must monitor these alerts and resolve delivery issues promptly.

Telegram does not provide a `sendMessage` idempotency key. If Telegram accepts a send but the process crashes before `delivered_at` is recorded, a retry can send a duplicate. The guarantee is durable at-least-once delivery, not exactly once. Staff who have not started the bot may cause notifications to remain queued until delivery becomes possible.

## Health and lifecycle

Webhook deployments expose:

- `GET /live` — process liveness; returns HTTP 200 while the handler can serve requests.
- `GET /health` — readiness; returns HTTP 200 only when PostgreSQL answers and the outbox and retention workers are running; otherwise returns HTTP 503.

Readiness does not guarantee that the Telegram API is reachable. Monitor worker error logs and delivery/backlog behavior separately. Polling mode does not start the webhook HTTP server.

On `SIGINT`/`SIGTERM`, the process aborts worker waits, stops accepting webhook requests, waits for tasks, and closes the PostgreSQL pool. Deploy only one polling or webhook consumer for each bot token to avoid competing Telegram consumers.
