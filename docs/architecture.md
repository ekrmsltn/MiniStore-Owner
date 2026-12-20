# Architecture and data flows

MiniStore-Owner is an independent grammY/TypeScript process. PostgreSQL in the `owner_support` schema is the durable source of truth for tickets, messages, assignments, audit events, AI work, incoming polling updates, and outgoing deliveries. The service communicates with Telegram privately; it does not require a support group or channel.

## Runtime components

`src/main.ts` validates configuration, creates the PostgreSQL pool, verifies that required schema objects exist, builds the ticket service and bot, starts the background workers, and selects exactly one Telegram transport:

- `src/bot.ts` handles Telegram updates and validates command access before calling the ticket service.
- `src/tickets.ts` performs the domain operations and groups related writes in database transactions.
- `src/outbox.ts` delivers messages that were committed to the database before Telegram calls are attempted.
- `src/ai-worker.ts` claims asynchronous triage jobs and asks `src/ai.ts` to contact the configured provider.
- `src/retention-worker.ts` removes eligible expired records on a daily cycle.
- `src/polling.ts` with `src/update-queue.ts` is used when `WEBHOOK_URL` is empty.
- `src/webhook.ts` is used when `WEBHOOK_URL` is set.

The source modules have focused responsibilities; `docs/README.md` contains a source-path map.

## Requester message flow

1. A requester sends a text message to the bot in a private chat. Group/channel messages are ignored; non-text private messages receive an instruction to use text.
2. The bot validates the message size and calls `TicketService.addRequesterMessage` with the Telegram update ID.
3. In one transaction, the service checks for duplicate updates, serializes requester block/rate-limit checks, creates or locks the requester's active ticket, stores the message, queues AI work, and writes staff notification(s) to the outbox.
4. If the ticket is unclaimed, notifications are queued for configured staff. If already assigned, only the assignee is notified. Persisting the message does not depend on a staff member being online or immediately reachable.
5. The bot acknowledges the requester. The outbox worker later delivers staff notifications with a claim button.

## Staff reply flow

1. An authorized staff member opens the private inbox, inspects a ticket, and claims it.
2. Claim uses a conditional database update so concurrent staff cannot both become assignee.
3. The current assignee composes a reply with `/reply`. The service checks the assignment while holding the ticket row lock, stores the staff message, writes a requester delivery to the outbox, and records the event in a transaction.
4. `src/outbox.ts` sends a new bot message to the requester. It never forwards a staff account's message.
5. Only a staff member explicitly invoking `/reply` sends a requester-facing response; generated AI text is never sent automatically.

## Independent work queues

Incoming polling updates, outgoing Telegram deliveries, and AI jobs use separate persisted records. Failure in the provider or in a delivery attempt does not roll back an already committed requester message. Queue entries use lease tokens/expiry to recover after worker interruption; see [Runtime reliability](reliability.md) for retry behavior and delivery guarantees.

## Startup and shutdown

Startup fails if required configuration or database schema checks fail. AI credentials are required for normal startup even though AI work is asynchronous. Once started, provider failures are retried independently. On `SIGINT`/`SIGTERM`, the process aborts worker waits, closes the webhook server if present, waits for tasks to finish, and closes the database pool.
