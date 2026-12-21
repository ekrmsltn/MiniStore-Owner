# Ticket and staff workflow

The bot supports private requester-to-staff conversations. Requesters send plain text in a private chat; staff use private bot commands. The first implementation does not accept group/channel conversations or non-text support requests.

## Requester intake

- A non-empty message is limited to 3000 characters. Each accepted requester message is subject to the configured rolling rate limit (default: 5 messages per 300 seconds).
- An owner-blocked requester is rejected. Block and rate-limit checks are serialized with a per-requester database advisory lock.
- The Telegram update ID is stored with the message to avoid persisting the same incoming message twice if Telegram redelivers it.
- One active ticket is kept per requester. New messages attach to that ticket; a requester with no active ticket gets a new `open` ticket.
- Notifications are queued for all configured staff while unclaimed and only the assignee after claim. The ticket and message are committed even if staff delivery is currently unavailable.
- A resolved ticket is not reopened by a new requester message; a new ticket is created instead.

Requester-facing `/start`, `/help`, and message acknowledgements are intentionally brief. They ask requesters not to share passwords or payment details and confirm that support will reply in the same chat; they do not include a full storage or retention notice. See the [user manual](user_manual.md) for requester guidance and [operations and privacy](operations.md) for owner disclosure responsibilities.

## Ticket states

| State      | Meaning                                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------------------------- |
| `open`     | Active and unassigned; staff can claim it.                                                                     |
| `claimed`  | Active and assigned to a staff member. A new requester message on an assigned ticket returns it to this state. |
| `waiting`  | A staff reply has been queued and the ticket is waiting for the requester. The assignment remains in place.    |
| `resolved` | Closed by the assigned staff member. Requester follow-up creates a separate ticket.                            |

The state describes workflow, not Telegram online presence. Claiming is an atomic conditional update. Reply/resolve operations lock and recheck the current assignment; old buttons or stale commands cannot bypass those checks.

Staff inboxes, ticket details, notifications, and activity show a known Telegram username as `@username` alongside the numeric ID. The display falls back to the ID if Telegram has not provided a username; requester-facing replies do not reveal staff usernames.

## Staff commands

Commands are restricted to configured staff and private chats unless indicated otherwise. `/help` shows each staff member their available commands.

| Command                                       | Behavior                                                                                                                                                                          |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/inbox [page]`                               | Lists active tickets, 20 per page, with oldest work first and current assignment/status; inline buttons open or claim tickets and navigate pages.                                 |
| `/open <id>`                                  | Shows the ticket, up to 20 recent messages with their message IDs, and up to 10 recent staff events, with eligible claim/resolve, message-reply, and inbox buttons.               |
| `/claim <id>`                                 | Atomically claims an open unassigned ticket. Claim buttons on tracked staff messages then show the claimer's username (or first name) and Telegram ID.                            |
| `/handover <id> <staff_telegram_id>`          | Transfers an active ticket to another configured staff member. The current assignee or owner may do this; the new assignee is notified.                                           |
| `/reply <id> <message>`                       | Queues a general requester-facing reply (maximum 3500 characters). Only the assigned staff member may send it.                                                                    |
| `/replyto <ticket_id> <message_id> <message>` | Queues a reply linked in Telegram to that requester message; `/open` shows both IDs and each reply button displays the exact command. Only the assigned staff member may send it. |
| `/resolve <id>`                               | Resolves a ticket assigned to the caller.                                                                                                                                         |
| `/block <requester_telegram_id>`              | Owner-only; blocks future requester intake and writes a moderation audit event. Configured staff cannot be blocked.                                                               |
| `/unblock <requester_telegram_id>`            | Owner-only; removes the active block and writes an audit event if the state changed.                                                                                              |

Staff must first use `/start` with the bot so Telegram allows bot-initiated notifications. If a supporter cannot receive a notification, the outbox retains and retries it. Claim-button updates apply to tracked inbox, ticket-view, and notification messages; old messages from before this feature cannot be updated automatically.

`/replyto` accepts only requester messages belonging to the specified ticket. For example, `/replyto 12 55 I can help with that.` replies to message `#55` in ticket `#12`. The bot stores the requester’s Telegram message ID and includes it with the queued reply; if the target is no longer available, Telegram may send the response without the reply link. Existing messages that predate this feature can still be answered with `/reply`.
