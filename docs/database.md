# Database and migrations

PostgreSQL is the source of truth. Every application table is under the isolated `owner_support` schema; the service is not intended to modify the main MiniStore schema or rows. Review `database/schema.sql` as the current schema snapshot and `database/migrations/` as the ordered, executable change history.

## Tables

| Table                         | Purpose                                                                                                                                             |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tickets`                     | Requester, workflow state, current assignee, and lifecycle timestamps. A partial unique index allows at most one non-resolved ticket per requester. |
| `messages`                    | Requester/staff message text. `telegram_update_id` is unique for inbound/outbound command idempotency; child rows are removed with their ticket.    |
| `blocked_requesters`          | Current owner-managed intake blocks. This row remains until unblocked.                                                                              |
| `ticket_events`               | Claim, handover, queued-reply, and resolution history. Events cascade when their ticket is deleted.                                                 |
| `outbox`                      | Durable private staff notifications and requester replies awaiting Telegram delivery.                                                               |
| `telegram_updates`            | Durable inbound long-polling updates, lease/retry state, and processing metadata. Processed update JSON is cleared.                                 |
| `requester_moderation_events` | Durable `blocked`/`unblocked` actions with actor and time.                                                                                          |
| `schema_migrations`           | Applied migration version, filename, SHA-256 checksum, and timestamp.                                                                               |

Important domain operations—request intake, claim, reply, resolution, handover, and moderation—use PostgreSQL transactions. Database locks/constraints enforce concurrency and uniqueness, rather than relying only on in-process state.

## Applying migrations

1. Verify the target `MIGRATION_DATABASE_URL`, TLS configuration, and backup plan. This must be a separate migration-role credential, not the bot runtime URL. Never run this against the live database without explicit authorization.
2. Review all ordered SQL files in `database/migrations/` and confirm that the target is the intended PostgreSQL database.
3. Securely provide `MIGRATION_DATABASE_URL` only to the one-off migration process. It is intentionally not listed in `.env.example` so it is not copied into the long-running service environment. `DATABASE_SSL=true` is used for the migration connection too.
4. Run `npm run db:migrate` locally or `node dist/scripts/migrate.js` in a one-off container with `MIGRATION_DATABASE_URL` injected. The migration runner does not fall back to `DATABASE_URL`.
5. Confirm the command reports the latest applied version and that the application starts successfully.

Migration `003_remove_ai.sql` drops the former `ai_jobs` and `ai_drafts` tables and permanently deletes their stored job and draft data. The migration is not run automatically; review it and apply it to the intended database with the approved migration credential to remove those old records.

The migration runner sorts and validates filenames of the form `NNN_name.sql`, requires consecutive versions starting at `001`, takes a PostgreSQL advisory lock, applies each migration transactionally, and records its SHA-256 checksum. If an already-applied migration is missing, renamed, or edited, the runner fails rather than silently accepting changed history.

## Runtime and migration roles

The bot process only needs runtime data access. Use separate PostgreSQL roles and credentials: the migration role owns the `owner_support` schema and applies schema changes, while the runtime role must not own the schema or have access to unrelated application schemas. Have a database administrator adapt and apply grants like these for the actual role/database names:

```sql
GRANT USAGE ON SCHEMA owner_support TO owner_support_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE
  owner_support.tickets,
  owner_support.messages,
  owner_support.blocked_requesters,
  owner_support.ticket_events,
  owner_support.outbox,
  owner_support.telegram_updates,
  owner_support.requester_moderation_events
TO owner_support_runtime;
GRANT DELETE ON TABLE
  owner_support.tickets,
  owner_support.blocked_requesters,
  owner_support.telegram_updates,
  owner_support.requester_moderation_events
TO owner_support_runtime;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA owner_support TO owner_support_runtime;
```

Do not grant the runtime role access to `owner_support.schema_migrations`, schema creation, role management, or unrelated schemas. Also audit inherited role memberships and `PUBLIC` privileges; either can silently broaden access beyond these grants. The table list reflects current runtime queries; review permissions whenever a migration adds data structures, then explicitly grant only needed operations. Some managed PostgreSQL providers apply additional role or row-level-security rules, so verify effective privileges using the actual runtime credential before deployment.

## Migration authoring rules

- Add a new sequential file such as `003_short_description.sql`; never rewrite a migration already applied to a database.
- Keep schema changes within `owner_support` unless a separately reviewed requirement explicitly authorizes otherwise.
- Make the migration transactional and consider indexes/constraints and existing data before deployment.
- Update `database/schema.sql` to reflect the resulting full schema snapshot, and add/update tests for migration behavior when appropriate.
- Run the migration tests, build, and format check. No live database migration is part of ordinary local validation.

## Data lifecycle

`TICKET_RETENTION_DAYS` defaults to 180. The retention worker deletes only resolved tickets old enough and with no undelivered outbox entry; dependent ticket messages and ticket events are deleted through foreign-key cascades. It separately removes old requester moderation events. Active blocked-requester rows are not automatically expired. See [Operations and privacy](operations.md) for backup and disclosure considerations.
