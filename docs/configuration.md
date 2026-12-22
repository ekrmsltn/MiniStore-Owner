# Configuration

Copy [`.env.example`](../.env.example) to `.env` and set the required values. The `dev`, `start`, and optional `db:init` npm scripts load `.env` before starting Node. The bot initializes the schema from `database/schema.sql` at startup using `DATABASE_URL`; `db:init` runs the same setup without launching the bot. Docker Compose passes runtime values to the container; `.env` is excluded from the image. Render does not read a repository `.env` file automatically: configure the required values in the Dashboard. Keep `.env` and CA certificate files out of Git. See [Docker and Render deployment](deployment.md) for details.

## Environment variables

| Variable                        | Required                 | Default | Description and validation                                                                                                                                                               |
| ------------------------------- | ------------------------ | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BOT_TOKEN`                     | Yes                      | —       | Telegram bot token for this support service. Use a dedicated bot token, not the MiniStore file-management bot token.                                                                     |
| `DATABASE_URL`                  | Yes                      | —       | PostgreSQL URL for runtime and schema initialization. The database user needs permission to create/use `owner_support`; a dedicated role is recommended for shared/production databases. |
| `DATABASE_SSL`                  | No                       | `true`  | Must be `true` or `false`; production startup rejects `false`. `true` enables TLS certificate verification.                                                                              |
| `OWNER_ID`                      | Yes                      | —       | Positive Telegram user ID; included automatically in the staff list.                                                                                                                     |
| `SUPPORTER_IDS`                 | No                       | Empty   | Comma-separated positive Telegram user IDs. The owner is added even if repeated here.                                                                                                    |
| `WEBHOOK_URL`                   | No                       | Empty   | When set, must be an HTTPS URL with the exact path `/telegram/webhook`, and no URL credentials, query, or fragment. Empty selects long polling.                                          |
| `WEBHOOK_SECRET`                | For webhook              | —       | Required when `WEBHOOK_URL` is set; 32–256 characters using letters, digits, `_`, or `-`. Generate a random secret, e.g. `openssl rand -hex 32`.                                         |
| `PORT`                          | No                       | `3000`  | HTTP listener port, integer from 1 through 65535. Used by webhook mode.                                                                                                                  |
| `LOG_LEVEL`                     | No                       | `info`  | Pino log threshold: `trace`, `debug`, `info`, `warn`, `error`, `fatal`, or `silent`.                                                                                                     |
| `REQUESTER_RATE_LIMIT`          | No                       | `5`     | Maximum accepted requester messages in the configured rolling window; integer from 1 through 100.                                                                                        |
| `REQUESTER_RATE_WINDOW_SECONDS` | No                       | `300`   | Rolling rate-limit window in seconds; integer from 1 through 86400.                                                                                                                      |
| `TICKET_RETENTION_DAYS`         | No                       | `180`   | Retention age for resolved tickets, moderation events, and unreferenced usernames; integer from 1 through 3650. Other eligibility rules still apply.                                     |
| `NODE_EXTRA_CA_CERTS`           | Optional runtime setting | —       | Node.js runtime setting for a local/custom CA certificate file. Set it before Node starts; do not commit the certificate.                                                                |

The parser rejects malformed IDs, invalid webhook URLs/secrets, and out-of-range numeric values. The application does not read AI-provider settings; remove obsolete `AI_*` variables from old `.env` files and hosted service settings.

## TLS and database access

Set `DATABASE_SSL=true` for Supabase and all production deployments; production startup rejects `DATABASE_SSL=false`. Node must trust the database certificate chain. If the required CA is not in Node's trust store, mount the certificate as a local secret file and set `NODE_EXTRA_CA_CERTS` to its absolute path before running Node. This variable affects the Node runtime; it is not a `loadConfig()` application setting.

The bot's `DATABASE_URL` is used for runtime queries and automatic startup initialization from `database/schema.sql`. The application does not reject superusers or roles with access to other schemas; PostgreSQL still enforces the privileges granted to the credential. A local `postgres` role can therefore be used, but on a shared or production database prefer a dedicated role that can access only `owner_support`. See [Database initialization and changes](database.md) for setup details.

TLS-related URL parameters are stripped before the PostgreSQL driver sees the URL; `DATABASE_SSL` controls TLS, and verified certificates are required whenever it is true. In production, `DATABASE_SSL=false` is rejected.

Ticket messages are processed by human support staff and are not sent to an AI service.

## Selecting a Telegram transport

- **Local polling:** leave `WEBHOOK_URL` empty. The app deletes a configured Telegram webhook without dropping pending updates, then starts long polling.
- **Webhook:** set `WEBHOOK_URL` to the public HTTPS address ending in `/telegram/webhook` and set `WEBHOOK_SECRET`. The app registers the webhook with Telegram and listens on `PORT`.

Do not run polling and webhook consumers simultaneously for the same bot token. Staff must start a private chat with the bot using `/start` before Telegram can deliver private notifications to them.
