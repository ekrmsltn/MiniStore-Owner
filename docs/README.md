# MiniStore Owner Support Bot documentation

This documentation is for the separate Telegram support service in this repository. It does not describe or modify the main MiniStore application.

## Guides

| Guide                                           | Scope                                                                                       |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [Architecture and data flows](architecture.md)  | Runtime components, responsibilities, and the request/reply lifecycle.                      |
| [Configuration](configuration.md)               | Environment variables, accepted values, and secure local setup.                             |
| [Ticket and staff workflow](ticket-workflow.md) | Requester intake, assignment, staff commands, statuses, and moderation.                     |
| [AI processing](ai-processing.md)               | Triage and draft generation, provider requirements, and data handling.                      |
| [Database and migrations](database.md)          | `owner_support` tables, migration files, and migration process.                             |
| [Runtime reliability](reliability.md)           | Telegram transports, durable queues, retries, health, and shutdown.                         |
| [Operations and privacy](operations.md)         | Production checklist, privacy obligations, retention, and troubleshooting.                  |
| [Docker and Render deployment](deployment.md)   | Production image, local Compose, secure environment handling, migrations, and Render setup. |
| [Development and tests](development.md)         | Development commands, test organization, and code boundaries.                               |

The root [README](../README.md) is the quick-start and command reference. For authoritative settings and defaults, see [`.env.example`](../.env.example) and `src/config.ts`; for persistent data structures, see [`database/schema.sql`](../database/schema.sql) and the ordered files in [`database/migrations/`](../database/migrations/).

## Source layout

| Path                                                   | Responsibility                                                                                                     |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `src/main.ts`                                          | Validate startup dependencies, construct services, launch workers and one Telegram transport, and stop gracefully. |
| `src/bot.ts`                                           | Private-chat handlers, staff commands, requester acknowledgements, and Telegram UI.                                |
| `src/tickets.ts`                                       | Transactional ticket, message, assignment, moderation, AI-job, audit, and outbox operations.                       |
| `src/domain.ts`                                        | Shared limits, status types, parsing, and retry timing.                                                            |
| `src/ai.ts`, `src/ai-worker.ts`                        | AI provider adapter and asynchronous triage/draft worker.                                                          |
| `src/outbox.ts`                                        | Send persisted staff notifications and requester replies through Telegram.                                         |
| `src/polling.ts`, `src/update-queue.ts`                | Long-polling transport and durable inbound-update queue.                                                           |
| `src/webhook.ts`                                       | Webhook HTTP server, payload checks, secret validation, and health endpoints.                                      |
| `src/retention-worker.ts`                              | Scheduled deletion of expired resolved-ticket and moderation-event data.                                           |
| `src/db.ts`, `src/migrations.ts`, `scripts/migrate.ts` | PostgreSQL pool/transactions, schema readiness, and ordered migrations.                                            |
| `tests/`                                               | Unit and service-level tests using Vitest.                                                                         |
