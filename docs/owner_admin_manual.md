# Owner and admin manual

This guide covers setup and day-to-day operation of the private support bot. Here, **owner** means the Telegram account configured by `OWNER_ID`; **support staff** means the owner plus the accounts in `SUPPORTER_IDS`.

## 1. Prepare and configure

1. Create or choose a Telegram bot token for this support service. Do not reuse the MiniStore file-management bot token.
2. Provision a PostgreSQL database first. The bot cannot create the database server or database itself. At startup it creates and checks its tables in the isolated `owner_support` schema.
3. Copy [`.env.example`](../.env.example) to `.env` and set:
   - `BOT_TOKEN` — this bot's token.
   - `DATABASE_URL` — a PostgreSQL connection URL for the existing database.
   - `OWNER_ID` — the owner's numeric Telegram user ID.
   - `SUPPORTER_IDS` — optional comma-separated numeric Telegram IDs for other staff.
4. Keep `DATABASE_SSL=true` for production and remote databases. For a shared database, use a database account limited to `owner_support`; the application accepts privileged accounts, but they increase the impact of a compromised service.
5. Choose one transport. Leave `WEBHOOK_URL` empty for polling. For webhook mode, configure a public HTTPS URL ending in `/telegram/webhook` and a random `WEBHOOK_SECRET` of at least 32 characters. Do not run both transports or multiple bot instances for the same token.
6. Start the bot using the deployment method in [Docker and Render deployment](deployment.md), or locally with `npm ci` followed by `npm run dev`. The first startup initializes the support schema before it starts processing updates.

Configuration and defaults are listed in [Configuration](configuration.md); database behavior is explained in [Database initialization and changes](database.md).

## 2. Onboard support staff

- Add each staff member's Telegram ID to `SUPPORTER_IDS`; the configured owner is included automatically.
- Ask every staff member, including the owner, to open the bot and send `/start` in a private chat. The start menu has **Open inbox** and **Commands** buttons; Telegram requires staff to start the bot before it can privately notify them.
- Staff commands work only for configured staff in private chats. If a staff member cannot receive notifications, first confirm they sent `/start`, then check service logs and the delivery queue.

## 3. Handle tickets

Use `/help` in the bot to see commands available to your account.

| Command                                       | Use                                                                                                         |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `/inbox [page]`                               | List active tickets, 20 per page, oldest first; use **Open**, **Claim**, and page-navigation buttons.       |
| `/open <id>`                                  | View a ticket's recent messages, status, assignee, and staff activity, with eligible ticket action buttons. |
| `/claim <id>`                                 | Claim an unassigned ticket from the command, inbox, or notification button.                                 |
| `/reply <id> <message>`                       | Send a reply to the requester through the bot. Only the current assignee can reply.                         |
| `/replyto <ticket_id> <message_id> <message>` | Reply to a requester message shown by `/open`; only the current assignee can reply.                         |
| `/handover <id> <staff_telegram_id>`          | Transfer an active ticket to another configured staff member. The current assignee or owner can do this.    |
| `/resolve <id>`                               | Resolve a ticket assigned to you.                                                                           |

An unclaimed ticket notifies all configured staff. The first successful claim assigns it to one person; new requester messages then notify only that assignee. A requester can keep adding messages to the active ticket. Resolving it closes that ticket; the requester's next message creates a new ticket. Assignment reflects who is responsible for the ticket, not whether someone is online in Telegram.

In the staff inbox, ticket view, notifications, and staff activity, known Telegram usernames appear as `@username (ID: 123)`; if no username is available, the numeric ID is shown. Usernames are refreshed when someone interacts with the bot and are not shown in requester-facing replies.

`/open <id>` shows the ticket ID and labels each recent message with its message ID. On a claimed ticket, tap **`Reply to #<message_id>`** beside a requester message to see its context and the exact command to send. For example, `/replyto 12 55 I can help with that.` targets message `#55` in ticket `#12`. Use `/reply <id> <message>` for a general reply. Only requester messages in the same ticket can be targeted; older messages that lack a Telegram message reference can still be answered with `/reply`. Only the current assignee can use the reply buttons or send the reply. Do not ask staff to forward messages from personal accounts. Stale claim buttons cannot take a ticket away from its current assignee, and resolve buttons are shown only to the current assignee.

After a staff member claims a ticket, its **Claim** buttons in tracked inbox, ticket, and notification messages change to show the claimer's Telegram username (or first name if no username is set) and numeric Telegram ID. Other ticket buttons on the same inbox message remain available. Messages created before this feature was enabled are not tracked and their buttons will not update.

## 4. Owner-only moderation

Only the configured owner can block or unblock a requester. Use the requester's numeric Telegram ID:

```text
/block <requester_telegram_id>
/unblock <requester_telegram_id>
```

Blocking prevents new messages from that account being accepted. It does not block configured staff, and it does not automatically delete existing tickets. Unblocking restores the ability to submit new messages. These actions are recorded as moderation events; an active block remains until removed.

## 5. Privacy, retention, and routine checks

- Ticket messages, Telegram IDs, and usernames are stored in PostgreSQL and can be read by authorized staff and database users. Ticket text is not sent to an AI service.
- The bot's short automatic replies do not contain a full privacy or retention notice. Before accepting real requests, provide requesters any additional disclosure required by your organization or applicable rules.
- `TICKET_RETENTION_DAYS` defaults to 180 days for resolved tickets, moderation events, and unreferenced usernames. Unresolved tickets remain until resolved; active block records remain until unblocked. Backups have their own retention policy.
- Set a suitable retention policy, protect the bot token and database credentials, and use a dedicated database role on shared or production databases. Never commit `.env` or CA certificate files.
- Check the service is running and monitor its logs for database errors, delivery retries, worker failures, or `alert: true` queue records. Failed queue content is eventually discarded, so investigate repeated failures promptly.

See [Operations and privacy](operations.md) for deployment checks and troubleshooting, and [Runtime reliability](reliability.md) for queue and transport behavior.
