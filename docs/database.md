# Database and migrations

PostgreSQL is the source of truth. Every application table is under the isolated `owner_support` schema; the service is not intended to modify the main MiniStore schema or rows. Review `database/schema.sql` as the current schema snapshot and `database/migrations/` as the ordered, executable change history.

## Tables

| Table                         | Purpose                                                                                                                                             |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tickets`                     | Requester, workflow state, current assignee, and lifecycle timestamps. A partial unique index allows at most one non-resolved ticket per requester. |
| `messages`                    | Requester/staff message text. `telegram_update_id` is unique for inbound/outbound command idempotency; child rows are removed with their ticket.    |
| `blocked_requesters`          | Current owner-managed intake blocks. This row remains until unblocked.                                                                              |
| `ticket_events`               | Claim, handover, queued-reply, and resolution history. Events cascade when their ticket is deleted.                                                 |
| `ai_jobs`                     | Leased asynchronous triage work, attempts, retry time, and completion/error data.                                                                   |
| `ai_drafts`                   | The current internal AI result for a ticket and the requester message it summarizes.                                                                |
| `outbox`                      | Durable private staff notifications and requester replies awaiting Telegram delivery.                                                               |
| `telegram_updates`            | Durable inbound long-polling updates, lease/retry state, and processing metadata. Processed update JSON is cleared.                                 |
| `requester_moderation_events` | Durable `blocked`/`unblocked` actions with actor and time.                                                                                          |
| `schema_migrations`           | Applied migration version, filename, SHA-256 checksum, and timestamp.                                                                               |

Important domain operations—request intake, claim, reply, resolution, handover, and moderation—use PostgreSQL transactions. Database locks/constraints enforce concurrency and uniqueness, rather than relying only on in-process state.

## Applying migrations

1. Verify the target `DATABASE_URL`, TLS configuration, and backup plan. Never run this against the live database without explicit authorization.
2. Review all ordered SQL files in `database/migrations/` and confirm that the target is the intended PostgreSQL database.
3. Configure all required application settings from `.env.example`. `scripts/migrate.ts` calls `loadConfig()`, which also requires AI provider credentials.
4. Run `npm run db:migrate`.
5. Confirm the command reports the latest applied version and that the application starts successfully.

The migration runner sorts and validates filenames of the form `NNN_name.sql`, requires consecutive versions starting at `001`, takes a PostgreSQL advisory lock, applies each migration transactionally, and records its SHA-256 checksum. If an already-applied migration is missing, renamed, or edited, the runner fails rather than silently accepting changed history.

## Migration authoring rules

- Add a new sequential file such as `003_short_description.sql`; never rewrite a migration already applied to a database.
- Keep schema changes within `owner_support` unless a separately reviewed requirement explicitly authorizes otherwise.
- Make the migration transactional and consider indexes/constraints and existing data before deployment.
- Update `database/schema.sql` to reflect the resulting full schema snapshot, and add/update tests for migration behavior when appropriate.
- Run the migration tests, build, and format check. No live database migration is part of ordinary local validation.

## Data lifecycle

`TICKET_RETENTION_DAYS` defaults to 180. The retention worker deletes only resolved tickets old enough and with no undelivered outbox entry; dependent ticket messages, AI data, and ticket events are deleted through foreign-key cascades. It separately removes old requester moderation events. Active blocked-requester rows are not automatically expired. See [Operations and privacy](operations.md) for backup and disclosure considerations.
