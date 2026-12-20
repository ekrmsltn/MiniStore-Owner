# Ticket and staff workflow

The bot supports private requester-to-staff conversations. Requesters send plain text in a private chat; staff use private bot commands. The first implementation does not accept group/channel conversations or non-text support requests.

## Requester intake

- A non-empty message is limited to 3000 characters. Each accepted requester message is subject to the configured rolling rate limit (default: 5 messages per 300 seconds).
- An owner-blocked requester is rejected. Block and rate-limit checks are serialized with a per-requester database advisory lock.
- The Telegram update ID is stored with the message to avoid persisting the same incoming message twice if Telegram redelivers it.
- One active ticket is kept per requester. New messages attach to that ticket; a requester with no active ticket gets a new `open` ticket.
- Notifications are queued for all configured staff while unclaimed and only the assignee after claim. The ticket and message are committed even if staff delivery is currently unavailable.
- A resolved ticket is not reopened by a new requester message; a new ticket is created instead.

Requester acknowledgements and `/start`/`/help` explain that Telegram IDs and messages are stored, the AI provider may process recent request text and approved guidance, records have retention periods, and replies are sent by human staff. Requesters are told not to send secrets.

## Ticket states

| State      | Meaning                                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------------------------- |
| `open`     | Active and unassigned; staff can claim it.                                                                     |
| `claimed`  | Active and assigned to a staff member. A new requester message on an assigned ticket returns it to this state. |
| `waiting`  | A staff reply has been queued and the ticket is waiting for the requester. The assignment remains in place.    |
| `resolved` | Closed by the assigned staff member. Requester follow-up creates a separate ticket.                            |

The state describes workflow, not Telegram online presence. Claiming is an atomic conditional update. Reply/resolve operations lock and recheck the current assignment; old buttons or stale commands cannot bypass those checks.

## Staff commands

Commands are restricted to configured staff and private chats unless indicated otherwise. `/help` shows each staff member their available commands.

| Command                              | Behavior                                                                                                                                                              |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/inbox [page]`                      | Lists active tickets, 20 per page, with oldest work first and current assignment/AI category where available.                                                         |
| `/open <id>`                         | Shows the ticket, up to 20 recent messages, up to 10 recent staff events, and current AI summary/draft if it matches the latest requester message.                    |
| `/claim <id>`                        | Atomically claims an open unassigned ticket. The claim button on a private notification invokes the same database operation.                                          |
| `/handover <id> <staff_telegram_id>` | Transfers an active ticket to another configured staff member. The current assignee or owner may do this; the new assignee is notified.                               |
| `/reply <id> <message>`              | Queues a requester-facing reply (maximum 3500 characters). Only the assigned staff member may send it. The bot sends a new message; staff messages are not forwarded. |
| `/resolve <id>`                      | Resolves a ticket assigned to the caller.                                                                                                                             |
| `/block <requester_telegram_id>`     | Owner-only; blocks future requester intake and writes a moderation audit event. Configured staff cannot be blocked.                                                   |
| `/unblock <requester_telegram_id>`   | Owner-only; removes the active block and writes an audit event if the state changed.                                                                                  |

Staff must first use `/start` with the bot so Telegram allows bot-initiated notifications. If a supporter cannot receive a notification, the outbox retains and retries it.

## AI in the staff workflow

AI-generated category, priority, summary, and reply text are internal suggestions. Review the conversation and draft before sending anything. To respond, staff must use `/reply`; the model has no direct Telegram send capability. New requester messages supersede older AI work, and draft results tied to an older message are not shown as current.
