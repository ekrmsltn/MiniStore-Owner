# Database initialization and changes

PostgreSQL is the source of truth. Every support-bot table is under the isolated `owner_support` schema; the service is not intended to modify MiniStore's schema or rows. The PostgreSQL database itself must already exist. You may use the same Supabase PostgreSQL database as MiniStore, but use separate roles and credentials: the bot's runtime role is restricted to the support schema's data, while migrations use a separate operator credential. At startup, the bot only verifies its role and required schema objects; it does not create or alter database objects. Review `database/schema.sql` as the current schema snapshot and `database/migrations/` as the ordered, executable change history.

## Tables

| Table                         | Purpose                                                                                                                                             |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tickets`                     | Requester, workflow state, current assignee, and lifecycle timestamps. A partial unique index allows at most one non-resolved ticket per requester. |
| `messages`                    | Requester/staff message text. `telegram_update_id` is unique for inbound/outbound command idempotency; child rows are removed with their ticket.    |
| `blocked_requesters`          | Current owner-managed intake blocks. This row remains until unblocked.                                                                              |
| `ticket_events`               | Claim, handover, queued-reply, and resolution history. Events cascade when their ticket is deleted.                                                 |
| `outbox`                      | Durable private staff notifications and requester replies awaiting Telegram delivery; delivered/expired message bodies are cleared.                 |
| `telegram_updates`            | Durable inbound long-polling updates, lease/retry state, and processing metadata. Processed/expired update JSON is cleared.                         |
| `requester_moderation_events` | Durable `blocked`/`unblocked` actions with actor and time.                                                                                          |
| `schema_migrations`           | Applied migration version, filename, SHA-256 checksum, and timestamp.                                                                               |

Important domain operations—request intake, claim, reply, resolution, handover, and moderation—use PostgreSQL transactions. Database locks/constraints enforce concurrency and uniqueness, rather than relying only on in-process state.

## Schema setup and changes

Apply the migrations before the first bot start and after each release that adds a schema change. Set `MIGRATION_DATABASE_URL` in a trusted local environment or controlled one-off job, then run `npm run db:migrate`. This credential must be able to create and change objects in `owner_support`; do not configure it on the long-running bot service. The command applies numbered migrations transactionally under an advisory lock, verifies checksums, and closes its database pool when finished. The bot uses only `DATABASE_URL` and refuses to start if the schema or runtime grants are not ready.

For schema changes, add a new sequential file such as `005_short_description.sql`; do not edit migrations that may already have run. Update `database/schema.sql` to match the resulting full schema. The migration runner checks recorded SHA-256 checksums and stops if applied migration files have changed or disappeared. Review SQL and back up the target database before running migrations.

Migration `003_remove_ai.sql` drops legacy AI job/draft tables if present; applying it permanently deletes any data in those tables. AI processing was removed from this service; confirm that old AI data is no longer needed and take a backup before applying this migration. Migration `004_expire_queued_content.sql` adds terminal queue state and allows queued message bodies to be cleared. Migrations run only when the operator explicitly invokes `npm run db:migrate`, and only affect objects inside `owner_support`.

The same PostgreSQL instance may host both MiniStore and MiniStore-Owner, but keep the `owner_support` schema and credentials isolated. Never use MiniStore's runtime credential for this bot or the support migration role as the support bot's runtime credential.

## Database permissions

Use two dedicated non-superuser roles. The migration role owns `owner_support` and has only the DDL privileges needed to apply reviewed migrations. The runtime `DATABASE_URL` role must not own the schema or its objects, have `CREATE` on the database/schema, or be a member of the migration role; grant it only the DML privileges needed by the bot. For example, after the schema exists, run grants as the migration role (replace `support_runtime` with the actual runtime role):

```sql
GRANT USAGE ON SCHEMA owner_support TO support_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA owner_support TO support_runtime;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA owner_support TO support_runtime;

ALTER DEFAULT PRIVILEGES IN SCHEMA owner_support
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO support_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA owner_support
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO support_runtime;
```

The default privileges must be set by the role that will create future tables/sequences. Audit inherited memberships and `PUBLIC` grants as well. Startup rejects superusers, role/database creators, RLS-bypass roles, runtime roles that can create or own database objects, and roles with access to unrelated application schemas. This is defense in depth, not a substitute for verifying effective grants.

## Migration authoring rules

- Add a new sequential file such as `005_short_description.sql`; never rewrite a migration already applied to a database.
- Keep schema changes within `owner_support` unless a separately reviewed requirement explicitly authorizes otherwise.
- Make the migration transactional and consider indexes/constraints and existing data before deployment.
- Update `database/schema.sql` to reflect the resulting full schema snapshot, and add/update tests for migration behavior when appropriate.
- Run the migration tests, build, and format check. No live database migration is part of ordinary local validation.

## Data lifecycle

`TICKET_RETENTION_DAYS` defaults to 180. The retention worker deletes only resolved tickets old enough and with no non-terminal undelivered outbox entry; dead-lettered deliveries no longer block cleanup. Dependent ticket messages and ticket events are deleted through foreign-key cascades. Failed queue payloads are cleared after 30 days, while processed/dead-lettered inbound queue metadata is deleted after a further 30 days. It separately removes old requester moderation events. Open/claimed/waiting tickets remain until resolved, and active blocked-requester rows are not automatically expired. See [Operations and privacy](operations.md) for backup and disclosure considerations.
