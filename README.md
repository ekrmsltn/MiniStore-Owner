# MiniStore Owner Support Bot

A separate Telegram support bot for private requester-to-staff conversations. PostgreSQL is the source of truth for tickets, assignments, messages, and delivery retries. The bot sends staff notifications privately; a Telegram group or channel is not required.

Requesters can send text messages in a private chat; authorized support staff claim tickets and reply using the bot. Replies are sent as new bot messages, never forwarded from a staff account. Ticket messages are handled by human support staff and are not sent to an AI service.

## Documentation

- [Documentation index](docs/README.md) — guide map and source-code layout.
- [Architecture and data flows](docs/architecture.md) — components and how requests move through the service.
- [Configuration](docs/configuration.md) — environment variables, validation, TLS, and transport settings.
- [Ticket and staff workflow](docs/ticket-workflow.md) — states, commands, permissions, and requester intake.
- [Database initialization and changes](docs/database.md) — isolated schema, runtime/migration roles, and schema updates.
- [Runtime reliability](docs/reliability.md) — polling, webhook, outbox, retries, health checks, and shutdown.
- [Operations and privacy](docs/operations.md) — deployment checklist, retention, privacy, and monitoring.
- [Docker and Render deployment](docs/deployment.md) — container builds, `.env` handling, migrations, and Render polling/webhook setup.
- [Development and tests](docs/development.md) — local commands, test coverage, and contribution notes.

## Configure

1. Use a dedicated Telegram bot token, separate from the MiniStore file-management bot.
2. Copy `.env.example` to `.env` and set `BOT_TOKEN`, `DATABASE_URL`, and `OWNER_ID`. Add comma-separated staff Telegram IDs to `SUPPORTER_IDS`; the owner is included automatically. Every staff member must open the bot and send `/start` before Telegram will allow private notifications. Keep `.env` and certificate files out of Git.
3. Use separate non-superuser PostgreSQL roles: `DATABASE_URL` is the runtime role with DML access only in `owner_support`; `MIGRATION_DATABASE_URL` is an operator credential used only by the one-off migration command. You may use the same Supabase PostgreSQL database as MiniStore, but keep the schema and credentials isolated. Set `DATABASE_SSL=true`. If Node does not trust the Supabase CA, set `NODE_EXTRA_CA_CERTS` to the local certificate **file path** before Node starts; keep the certificate outside this directory. The npm scripts load `.env` before Node starts.
4. Review [Database initialization and changes](docs/database.md), provision the database roles/grants, and confirm both URLs point to the intended PostgreSQL database. Apply migrations with `npm run db:migrate` before starting the bot; supply `MIGRATION_DATABASE_URL` only to that one-off command through a trusted environment, not the runtime `.env` or service. Normal startup only verifies the schema.
5. Install and start locally:

   ```bash
   npm ci
   npm run db:migrate
   npm run dev
   ```

   Without `WEBHOOK_URL`, the bot uses Telegram long polling. For a hosted service, configure `WEBHOOK_URL=https://your-host/telegram/webhook`, a random `WEBHOOK_SECRET` of at least 32 characters (for example, generate 32 random bytes with `openssl rand -hex 32`), and `PORT`; the endpoint validates Telegram's secret-token header and only returns success after update handling finishes. In webhook mode, `/live` reports process liveness while `/health` returns success only when PostgreSQL and background workers are ready.

Docker is an optional deployment path; local Node development above is unchanged. For Compose, apply migrations separately, then provide only runtime values in `.env` and use `docker compose up --build`. For Render, apply migrations from a trusted one-off environment before deploying the root `Dockerfile` as a Background Worker for polling or a Web Service for webhook mode; do not put `MIGRATION_DATABASE_URL` in the Render service. See [Docker and Render deployment](docs/deployment.md) for migration, secret handling, and remote Docker hosts.

## Staff commands

- `/inbox [page]` — list active tickets (20 per page).
- `/open <id>` — inspect recent messages and staff activity.
- `/claim <id>` or the **Claim ticket** button — atomically assign an unclaimed ticket to you.
- `/handover <id> <staff_telegram_id>` — transfer an active ticket; only its assignee or owner can do this.
- `/reply <id> <message>` — queue a requester-facing reply; only the assigned supporter can do this.
- `/resolve <id>` — resolve a ticket assigned to you.

The first request opens a ticket. Further requester messages attach to that active ticket and notify its assignee, or all configured staff if it is unclaimed. A resolved ticket is not silently reopened; the requester's next message creates a new ticket. Staff availability is represented by assignment and response state, not Telegram online presence. The current assignee or owner can use `/handover <id> <staff_telegram_id>` to transfer an active ticket; the target must be configured staff. Only the owner can `/block` or `/unblock` a requester.

`/inbox` lists active tickets and their assignment/status; `/open <id>` shows recent messages and staff activity. Staff review the conversation and write their own replies using `/reply`.

## Reliability and privacy

- Ticket/message/outbox writes are transactional, inbound Telegram update IDs are unique, and claiming is a conditional database update. Telegram delivery failures stay in the outbox and retry with exponential backoff capped at one hour.
- Polling updates are durably stored before Telegram's offset advances; a failed update is deferred with capped backoff so it cannot block later updates. Failures are written to structured logs, with `alert: true` after five attempts; after 30 days, unprocessed update content is discarded and an alert is logged. Configure hosting alerts for those records so persistent failures are reviewed.
- Run only one active polling/webhook consumer for this Telegram bot token. Configure staff accounts to `/start` the bot first, or their notifications will remain queued and retry.
- Requester intake is limited by `REQUESTER_RATE_LIMIT` messages in a rolling `REQUESTER_RATE_WINDOW_SECONDS` window per Telegram account (defaults: 5 messages per 300 seconds). The owner can block/unblock individual requester IDs with `/block` and `/unblock` in a private chat.
- `TICKET_RETENTION_DAYS` defaults to 180. The retention worker permanently deletes only resolved tickets older than that period, including their messages and ticket audit events through foreign-key cascades; it also deletes requester moderation events older than that period. An active blocked-requester record remains until the owner unblocks that account. Failed queued content is discarded after 30 days; a dead-lettered delivery no longer blocks ticket cleanup. Open/claimed/waiting tickets remain until resolved. Choose a retention period that matches your privacy/legal requirements before launch; backups may retain deleted records according to the database provider's backup policy.
- Telegram does not provide an idempotency key for `sendMessage`; if the process crashes after Telegram accepts a message but before the database marks it delivered, a retry can produce a duplicate. The outbox is durable and at-least-once, not exactly-once.
- The database stores requester Telegram IDs and message text. Authorized staff can read those records. The bot discloses storage and retention on `/start`, `/help`, and normal text-message acknowledgements, including when a requester writes without first using a command. Ticket text is not sent to an AI service.
- Only private text messages are supported in this first slice. Group/channel messages are ignored. Do not use this as a place to send passwords, payment-card details, or other secrets.

## Checks

```bash
npm test
npm run build
npm run format:check
npm run security:audit
```

## Production setup checklist

- In your hosting provider, create one always-on service for this bot and configure the required environment variables from `.env.example` as secrets/settings. For Render Docker deployment, use a Background Worker for polling or a Web Service for webhook mode; see [Docker and Render deployment](docs/deployment.md). For webhook mode, use a public HTTPS URL ending in `/telegram/webhook` and set a random `WEBHOOK_SECRET` of at least 32 characters; for polling mode, leave `WEBHOOK_URL` empty. Do not run polling and webhook consumers simultaneously for the same bot token.
- Use separate non-superuser runtime and migration roles. `DATABASE_URL` is restricted to required data access in `owner_support`; `MIGRATION_DATABASE_URL` is used only by the one-off migration command and must not be set on the running service. The PostgreSQL database itself must already exist. Apply reviewed schema changes and back up the target before deployment; startup verifies readiness but does not apply migrations. The bot never changes MiniStore's tables. If the CA is not in Node's trust store, mount the certificate as a secret file and set `NODE_EXTRA_CA_CERTS` to its absolute path before Node starts.
- Run `npm run db:migrate` before initial startup and after schema changes. Keep only one active bot process per token.
- Start the bot, verify `/live` and ready `/health` responses when using webhook mode, send `/start` from every staff account, then test a request, claim, handover, staff reply, resolution, and rate limit using test accounts. Confirm the outbox retries when a staff member has not started the bot.
- Set a retention period and review your database/backup retention policy before accepting real requester data. Remove any obsolete `AI_*` settings from hosted environment configuration. Never use live credentials in tests or commit `.env`/secret files.
