# MiniStore Owner Support Bot documentation

This documentation is for the separate Telegram support service in this repository. It does not describe or modify the main MiniStore application.

## Guides

| Guide                                              | Scope                                                                           |
| -------------------------------------------------- | ------------------------------------------------------------------------------- |
| [Architecture and data flows](architecture.md)     | Runtime components, responsibilities, and the request/reply lifecycle.          |
| [User manual](user_manual.md)                      | How requesters start a conversation, send messages, and receive support.        |
| [Owner and admin manual](owner_admin_manual.md)    | Setup, staff onboarding, ticket handling, moderation, and routine checks.       |
| [Configuration](configuration.md)                  | Environment variables, accepted values, and secure local setup.                 |
| [Ticket and staff workflow](ticket-workflow.md)    | Requester intake, assignment, staff commands, statuses, and moderation.         |
| [Database initialization and changes](database.md) | `owner_support` tables, automatic startup setup, and schema evolution.          |
| [Runtime reliability](reliability.md)              | Telegram transports, durable queues, retries, health, and shutdown.             |
| [Operations and privacy](operations.md)            | Production checklist, privacy obligations, retention, and troubleshooting.      |
| [Docker and Render deployment](deployment.md)      | Production image, local Compose, secure environment handling, and Render setup. |
| [Development and tests](development.md)            | Development commands, test organization, and code boundaries.                   |

The root [README](../README.md) is the quick-start and command reference. For authoritative settings and defaults, see [`.env.example`](../.env.example) and `src/config.ts`; the complete persistent schema is defined in [`database/schema.sql`](../database/schema.sql).

## Source layout

| Path                                        | Responsibility                                                                                                     |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `src/main.ts`                               | Validate startup dependencies, construct services, launch workers and one Telegram transport, and stop gracefully. |
| `src/bot.ts`                                | Private-chat handlers, staff commands, requester acknowledgements, and Telegram UI.                                |
| `src/tickets.ts`                            | Transactional ticket, message, assignment, moderation, audit, and outbox operations.                               |
| `src/domain.ts`                             | Shared limits, status types, parsing, and retry timing.                                                            |
| `src/outbox.ts`                             | Send persisted staff notifications and requester replies through Telegram.                                         |
| `src/polling.ts`, `src/update-queue.ts`     | Long-polling transport and durable inbound-update queue.                                                           |
| `src/webhook.ts`                            | Webhook HTTP server, payload checks, secret validation, and health endpoints.                                      |
| `src/retention-worker.ts`                   | Scheduled deletion of expired tickets, moderation events, and unreferenced username profiles.                      |
| `src/db.ts`, `scripts/initialize-schema.ts` | PostgreSQL pool/transactions, schema initialization, and readiness checks.                                         |
| `tests/`                                    | Unit and service-level tests using Vitest.                                                                         |
