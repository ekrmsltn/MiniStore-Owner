# Configuration

Copy [`.env.example`](../.env.example) to `.env` and set the required values. The `dev`, `start`, and `db:migrate` npm scripts load `.env` before starting Node. Docker Compose passes the same file to the container at runtime; it is excluded from the image. Render does not read a repository `.env` file automatically: import the local file into the Render Dashboard or configure the values there. Keep `.env`, provider credentials, and CA certificate files out of Git. See [Docker and Render deployment](deployment.md) for commands and details.

## Environment variables

| Variable                        | Required                 | Default                     | Description and validation                                                                                                                      |
| ------------------------------- | ------------------------ | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `BOT_TOKEN`                     | Yes                      | —                           | Telegram bot token for this support service. Use a dedicated bot token, not the MiniStore file-management bot token.                            |
| `DATABASE_URL`                  | Yes                      | —                           | PostgreSQL connection URL. Use the existing database only with the app's isolated `owner_support` schema.                                       |
| `DATABASE_SSL`                  | No                       | `true`                      | Must be `true` or `false`. `true` enables TLS certificate verification; do not disable verification in production.                              |
| `OWNER_ID`                      | Yes                      | —                           | Positive Telegram user ID; included automatically in the staff list.                                                                            |
| `SUPPORTER_IDS`                 | No                       | Empty                       | Comma-separated positive Telegram user IDs. The owner is added even if repeated here.                                                           |
| `WEBHOOK_URL`                   | No                       | Empty                       | When set, must be an HTTPS URL with the exact path `/telegram/webhook`, and no URL credentials, query, or fragment. Empty selects long polling. |
| `WEBHOOK_SECRET`                | For webhook              | —                           | Required when `WEBHOOK_URL` is set; 1–256 characters using letters, digits, `_`, or `-`.                                                        |
| `PORT`                          | No                       | `3000`                      | HTTP listener port, integer from 1 through 65535. Used by webhook mode.                                                                         |
| `REQUESTER_RATE_LIMIT`          | No                       | `5`                         | Maximum accepted requester messages in the configured rolling window; integer from 1 through 100.                                               |
| `REQUESTER_RATE_WINDOW_SECONDS` | No                       | `300`                       | Rolling rate-limit window in seconds; integer from 1 through 86400.                                                                             |
| `TICKET_RETENTION_DAYS`         | No                       | `180`                       | Retention age for resolved tickets and requester moderation events; integer from 1 through 3650. Other eligibility rules still apply.           |
| `AI_BASE_URL`                   | No                       | `https://api.openai.com/v1` | Base URL for an OpenAI-compatible chat-completions API. Must use HTTPS, except local development URLs.                                          |
| `AI_API_KEY`                    | Yes                      | —                           | Credential sent as a bearer token to the configured AI provider.                                                                                |
| `AI_MODEL`                      | Yes                      | —                           | Provider model identifier.                                                                                                                      |
| `AI_KNOWLEDGE_BASE_FILE`        | No                       | Empty                       | Absolute path to approved support guidance, no larger than 32 KiB. Its content is sent to the AI provider with ticket context.                  |
| `NODE_EXTRA_CA_CERTS`           | Optional runtime setting | —                           | Node.js runtime setting for a local/custom CA certificate file. Set it before Node starts; do not commit the certificate.                       |

The parser rejects malformed IDs, non-HTTPS public AI endpoints, invalid webhook URLs/secrets, and out-of-range numeric values. Local AI development may use HTTP only for `localhost`, `127.0.0.1`, or IPv6 loopback.

## TLS and database access

Set `DATABASE_SSL=true` for Supabase. Node must trust the database certificate chain. If the required CA is not in Node's trust store, mount the certificate as a local secret file and set `NODE_EXTRA_CA_CERTS` to its absolute path before running Node. This variable affects the Node runtime; it is not a `loadConfig()` application setting.

Use a database credential with access limited to the required database/schema where practical. The app creates and queries objects only under `owner_support`; see [Database and migrations](database.md). Do not point migration commands at production until the SQL has been reviewed and the target database backed up.

## Selecting a Telegram transport

- **Local polling:** leave `WEBHOOK_URL` empty. The app deletes a configured Telegram webhook without dropping pending updates, then starts long polling.
- **Webhook:** set `WEBHOOK_URL` to the public HTTPS address ending in `/telegram/webhook` and set `WEBHOOK_SECRET`. The app registers the webhook with Telegram and listens on `PORT`.

Do not run polling and webhook consumers simultaneously for the same bot token. Staff must start a private chat with the bot using `/start` before Telegram can deliver private notifications to them.
