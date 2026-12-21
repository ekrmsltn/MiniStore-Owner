# Database initialization and changes

PostgreSQL is the source of truth. Every support-bot table is under the isolated `owner_support` schema; the service does not modify MiniStore's schema or rows. The PostgreSQL database itself must already exist. You may use the same Supabase PostgreSQL database as MiniStore, but use a dedicated Owner-bot database role and keep its access limited to `owner_support`. Before accepting Telegram updates, startup executes the idempotent `database/schema.sql` snapshot in a transaction, checks its schema version, and verifies required table permissions. This follows MiniStore's schema-at-startup setup; there is no numbered migration chain or separate migration credential.

## Tables

| Table                         | Purpose                                                                                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tickets`                     | Requester, workflow state, current assignee, and lifecycle timestamps. A partial unique index allows at most one non-resolved ticket per requester.    |
| `messages`                    | Requester/staff message text. `telegram_update_id` is unique for inbound/outbound command idempotency; child rows are removed with their ticket.       |
| `blocked_requesters`          | Current owner-managed intake blocks. This row remains until unblocked.                                                                                 |
| `ticket_events`               | Claim, handover, queued-reply, and resolution history. Events cascade when their ticket is deleted.                                                    |
| `outbox`                      | Durable private staff notifications and requester replies awaiting Telegram delivery; delivered/expired message bodies are cleared.                    |
| `staff_notification_messages` | Telegram message IDs and button layouts for staff views, allowing claim controls to update without disturbing other ticket buttons.                    |
| `telegram_user_profiles`      | Current Telegram usernames, used alongside numeric IDs in staff-only ticket views and removed after retention when no retained ticket references them. |
| `telegram_updates`            | Durable inbound long-polling updates, lease/retry state, and processing metadata. Processed/expired update JSON is cleared.                            |
| `requester_moderation_events` | Durable `blocked`/`unblocked` actions with actor and time.                                                                                             |
| `schema_migrations`           | Schema version marker and initialization timestamp.                                                                                                    |

Important domain operations—request intake, claim, reply, resolution, handover, and moderation—use PostgreSQL transactions. Database locks/constraints enforce concurrency and uniqueness, rather than relying only on in-process state.

## Schema setup and changes

The bot automatically initializes the support schema from `database/schema.sql` on startup, using `DATABASE_URL`. The script is safe to run on each startup: schema objects are created only if absent, and the operation is transactional. `npm run db:init` runs the same initialization and readiness checks without starting Telegram workers.

For schema changes, update `database/schema.sql` as the complete schema definition and include idempotent DDL needed to bring existing installations forward (for example, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`). Keep the schema version marker and the supported-version check in `src/db.ts` in sync when changing schema versions. Review SQL and back up the database before deploying schema changes.

The same PostgreSQL instance may host both MiniStore and MiniStore-Owner, but keep their schemas and credentials isolated. Do not use MiniStore's runtime credential for this bot.

## Database permissions

The app does not reject database roles based on superuser, role-creation, RLS-bypass, or cross-schema privileges. Any account can be used if PostgreSQL grants it the permissions needed to create and use `owner_support`; local development with a `postgres` account is supported. For a shared or production database, prefer a dedicated non-superuser role limited to `owner_support` and audit inherited memberships and `PUBLIC` grants. A privileged credential may expose every schema it can access if the bot process is compromised; the bot's own queries are scoped to `owner_support`.

Keep all schema changes within `owner_support` unless a separately reviewed requirement explicitly authorizes otherwise. Add regression tests for schema initialization, then run the test suite, build, and format check. Do not run `npm run db:init` against a live database as part of ordinary local validation.

## Data lifecycle

`TICKET_RETENTION_DAYS` defaults to 180. The retention worker deletes only resolved tickets old enough and with no non-terminal undelivered outbox entry; dead-lettered deliveries no longer block cleanup. Dependent ticket messages and ticket events are deleted through foreign-key cascades. Failed queue payloads are cleared after 30 days, while processed/dead-lettered inbound queue metadata is deleted after a further 30 days. It separately removes old requester moderation events and usernames that have aged past retention and are no longer referenced by retained tickets. Open/claimed/waiting tickets remain until resolved, and active blocked-requester rows are not automatically expired. See [Operations and privacy](operations.md) for backup and disclosure considerations.
