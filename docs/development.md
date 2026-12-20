# Development and tests

The project is a private Node.js ES module written in TypeScript. `tsx` runs the source during development, TypeScript compiles production output, and Vitest runs the test suite. Install dependencies with `npm ci` and keep local credentials in an untracked `.env` file.

## Commands

```bash
npm run dev
npm test
npm run build
npm run format:check
npm run security:audit
npm run db:init
```

`npm run dev`, `npm run start`, and `npm run db:init` load `.env`. Production startup uses compiled output under `dist/` and initializes `database/schema.sql` using `DATABASE_URL` before accepting updates. `npm run db:init` is an optional manual preflight and uses the same database URL. Unit tests should use test configuration and must not use live credentials or a production database.

## Test areas

| Test file                                             | Coverage focus                                                                                      |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `tests/config.test.ts`                                | Required settings, ID parsing, bounds, and webhook validation.                                      |
| `tests/domain.test.ts`                                | Parsing, shared limits, and backoff calculation.                                                    |
| `tests/tickets.test.ts`                               | Ticket service transactions, input limits, ownership, queueing, deduplication, and retention rules. |
| `tests/bot.test.ts`                                   | Telegram command access, staff/requester behavior, and private-chat handling.                       |
| `tests/outbox.test.ts`                                | Persisted message delivery and retry behavior.                                                      |
| `tests/polling.test.ts`, `tests/update-queue.test.ts` | Durable polling behavior, update ordering, and queue leasing/retries.                               |
| `tests/webhook.test.ts`                               | Webhook validation, payload handling, and health endpoints.                                         |
| `tests/db.test.ts`                                    | TLS configuration, role/schema readiness, and transactional schema initialization.                  |

These tests do not replace integration testing against an authorized disposable PostgreSQL instance. Do not run schema initialization against the live Supabase database during local validation.

## Code and documentation changes

Keep database writes and authorization checks in `TicketService`, keep Telegram-facing handlers in `bot.ts`, and follow the existing module boundaries described in [Architecture](architecture.md). When a behavior changes, add/update a focused regression test and update the applicable guide plus the root README if the quick-start or command reference changes. Keep `database/schema.sql` as the complete idempotent schema snapshot and update schema-version checks when changing its version.
