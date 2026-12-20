# MiniStore Owner Support Bot

A separate Telegram support bot for private requester-to-staff conversations. PostgreSQL is the source of truth for tickets, assignments, messages, and delivery retries. The bot sends staff notifications privately; a Telegram group or channel is not required.

Requesters can send text messages in a private chat; authorized support staff claim tickets and reply using the bot. Replies are sent as new bot messages, never forwarded from a staff account. AI triage categorizes and summarizes tickets and prepares a private reply suggestion for staff. **AI never sends a requester-facing message**; a staff member must review/edit a draft and send it through `/reply`.

## Documentation

- [Documentation index](docs/README.md) — guide map and source-code layout.
- [Architecture and data flows](docs/architecture.md) — components and how requests move through the service.
- [Configuration](docs/configuration.md) — environment variables, validation, TLS, and transport settings.
- [Ticket and staff workflow](docs/ticket-workflow.md) — states, commands, permissions, and requester intake.
- [AI processing](docs/ai-processing.md) — provider calls, internal drafts, retries, and data sent externally.
- [Database and migrations](docs/database.md) — isolated schema, table roles, and safe migration procedure.
- [Runtime reliability](docs/reliability.md) — polling, webhook, outbox, retries, health checks, and shutdown.
- [Operations and privacy](docs/operations.md) — deployment checklist, retention, privacy, and monitoring.
- [Docker and Render deployment](docs/deployment.md) — container builds, `.env` handling, migrations, and Render polling/webhook setup.
- [Development and tests](docs/development.md) — local commands, test coverage, and contribution notes.

## Configure

1. Use a dedicated Telegram bot token, separate from the MiniStore file-management bot.
2. Copy `.env.example` to `.env` and set `BOT_TOKEN`, `DATABASE_URL`, and `OWNER_ID`. Add comma-separated staff Telegram IDs to `SUPPORTER_IDS`; the owner is included automatically. Every staff member must open the bot and send `/start` before Telegram will allow private notifications. Keep `.env`, provider keys, and certificate files out of Git.
3. Use the existing Supabase PostgreSQL database URL, but keep this app's tables in its isolated `owner_support` schema. Set `DATABASE_SSL=true`. If Node does not trust the Supabase CA, set `NODE_EXTRA_CA_CERTS` to the local certificate **file path** before Node starts; keep the certificate outside this directory. The npm scripts load `.env` before Node starts.
4. Review the SQL in `database/schema.sql` and the ordered files in `database/migrations/`, then apply schema changes with `npm run db:migrate`. The migration runner records versions and checksums, applies each migration transactionally, and only changes objects in `owner_support`; it does not change MiniStore tables or existing rows.
5. Set the required `AI_API_KEY` and `AI_MODEL`; `AI_BASE_URL` defaults to OpenAI's compatible `/v1` endpoint and can be set for another compatible provider. Optionally set `AI_KNOWLEDGE_BASE_FILE` to an absolute path to approved support guidance (maximum 32 KiB). Review provider retention terms because recent requester text and the approved guidance are sent to it. The bot refuses to start without a valid AI provider configuration, but continues accepting and queuing tickets during provider outages while drafts retry.
6. Install and start locally:

   ```bash
   npm ci
   npm run dev
   ```

   Without `WEBHOOK_URL`, the bot uses Telegram long polling. For a hosted service, configure `WEBHOOK_URL=https://your-host/telegram/webhook`, a strong random `WEBHOOK_SECRET`, and `PORT`; the endpoint validates Telegram's secret-token header and only returns success after update handling finishes. In webhook mode, `/live` reports process liveness while `/health` returns success only when PostgreSQL and background workers are ready.

Docker is an optional deployment path; local Node development above is unchanged. For Compose, copy `.env.example` to `.env` and use `docker compose up --build`. For Render, deploy the root `Dockerfile` as a Background Worker for polling or a Web Service for webhook mode, then import the local `.env` values into the Render Dashboard. See [Docker and Render deployment](docs/deployment.md) for migrations, secret handling, and remote Docker hosts.

## Staff commands

- `/inbox [page]` — list active tickets (20 per page).
- `/open <id>` — inspect recent messages and, when ready, staff-only AI triage/draft.
- `/claim <id>` or the **Claim ticket** button — atomically assign an unclaimed ticket to you.
- `/handover <id> <staff_telegram_id>` — transfer an active ticket; only its assignee or owner can do this.
- `/reply <id> <message>` — queue a requester-facing reply; only the assigned supporter can do this.
- `/resolve <id>` — resolve a ticket assigned to you.

The first request opens a ticket. Further requester messages attach to that active ticket and notify its assignee, or all configured staff if it is unclaimed. A resolved ticket is not silently reopened; the requester's next message creates a new ticket. Staff availability is represented by assignment and response state, not Telegram online presence. The current assignee or owner can use `/handover <id> <staff_telegram_id>` to transfer an active ticket; the target must be configured staff. Only the owner can `/block` or `/unblock` a requester.

`/inbox` shows the current category/priority after processing and `/open <id>` shows the staff-only summary and draft. AI output is a hint, not an urgency guarantee, authorization decision, or verified answer. The worker retries provider failures; while a draft is unavailable or stale, the human ticket flow continues normally. New requester messages supersede older AI jobs and drafts.

## Reliability and privacy

- Ticket/message/outbox writes are transactional, inbound Telegram update IDs are unique, and claiming is a conditional database update. Telegram delivery failures stay in the outbox and retry with exponential backoff capped at one hour.
- Polling updates are durably stored before Telegram's offset advances; a failed update is deferred with capped backoff so it cannot block later updates. Failures are written to structured logs, with `alert: true` after five attempts; configure hosting alerts for that field so persistent poison updates are reviewed.
- Run only one active polling/webhook consumer for this Telegram bot token. Configure staff accounts to `/start` the bot first, or their notifications will remain queued and retry.
- Requester intake is limited by `REQUESTER_RATE_LIMIT` messages in a rolling `REQUESTER_RATE_WINDOW_SECONDS` window per Telegram account (defaults: 5 messages per 300 seconds). The owner can block/unblock individual requester IDs with `/block` and `/unblock` in a private chat.
- `TICKET_RETENTION_DAYS` defaults to 180. A daily worker permanently deletes only resolved tickets older than that period, including their messages, AI drafts/jobs, and ticket audit events through foreign-key cascades; it also deletes requester moderation events older than that period. An active blocked-requester record remains until the owner unblocks that account. The worker retains tickets with any undelivered outbox item, and never deletes open/claimed/waiting tickets. Choose a retention period that matches your privacy/legal requirements before launch; backups may retain deleted records according to Supabase's backup policy.
- Telegram does not provide an idempotency key for `sendMessage`; if the process crashes after Telegram accepts a message but before the database marks it delivered, a retry can produce a duplicate. The outbox is durable and at-least-once, not exactly-once.
- The database stores requester Telegram IDs and message text. Authorized staff can read those records. The bot discloses storage, retention, and external AI processing on `/start`, `/help`, and normal text-message acknowledgements, including when a requester writes without first using a command.
- The configured AI provider receives recent ticket message text and, if configured, approved knowledge-base contents to generate internal triage/drafts. Review the provider's retention terms and disclose this processing as required. Drafts are stored in the isolated support schema and only shown in private staff commands; they are never automatically sent to requesters. If the provider is unavailable, the bot keeps accepting tickets and retries AI jobs.
- Only private text messages are supported in this first slice. Group/channel messages are ignored. Do not use this as a place to send passwords, payment-card details, or other secrets.

## Checks

```bash
npm test
npm run build
npm run format:check
```

## Production setup checklist

- In your hosting provider, create one always-on service for this bot and configure the required environment variables from `.env.example` as secrets/settings. For Render Docker deployment, use a Background Worker for polling or a Web Service for webhook mode; see [Docker and Render deployment](docs/deployment.md). For webhook mode, use a public HTTPS URL ending in `/telegram/webhook` and set a strong `WEBHOOK_SECRET`; for polling mode, leave `WEBHOOK_URL` empty. Do not run polling and webhook consumers simultaneously for the same bot token.
- Keep `DATABASE_URL` restricted to the required Supabase database access and use TLS verification (`DATABASE_SSL=true`). If the CA is not in Node's trust store, mount the certificate as a secret file and set `NODE_EXTRA_CA_CERTS` to its absolute path before Node starts.
- Review `database/schema.sql`, then run `npm run db:migrate` once for the Owner bot. This creates/updates only objects in `owner_support`; it does not migrate or modify MiniStore's tables. Back up the database before production migrations.
- Start the bot, verify `/live` and ready `/health` responses when using webhook mode, send `/start` from every staff account, then test a request, claim, handover, staff reply, resolution, rate limit, and AI-provider failure using test accounts. Confirm the outbox retries when a staff member has not started the bot.
- Set a retention period and review the provider's data-retention policy before accepting real requester data. Never use live credentials in tests or commit `.env`/secret files.
