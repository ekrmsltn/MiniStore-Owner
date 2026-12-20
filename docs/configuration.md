# Configuration

Copy [`.env.example`](../.env.example) to `.env` and set the required values. The `dev`, `start`, and `db:migrate` npm scripts load `.env` before starting Node. Run `npm run db:migrate` with the separate migration credential before starting the bot or deploying a schema change; normal bot startup only verifies the schema. Docker Compose passes runtime values to the container; `.env` is excluded from the image. Render does not read a repository `.env` file automatically: configure the runtime values in the Dashboard. Keep `.env`, migration credentials, and CA certificate files out of Git. See [Docker and Render deployment](deployment.md) for commands and details.

## Environment variables

| Variable                        | Required                 | Default | Description and validation                                                                                                                       |
| ------------------------------- | ------------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `BOT_TOKEN`                     | Yes                      | —       | Telegram bot token for this support service. Use a dedicated bot token, not the MiniStore file-management bot token.                             |
| `DATABASE_URL`                  | Yes                      | —       | Runtime PostgreSQL URL. Use a dedicated role with DML access only to `owner_support`; it must not own or create schema objects.                  |
| `MIGRATION_DATABASE_URL`        | For migrations           | —       | Separate DDL-capable URL used only by the one-off `npm run db:migrate` command; never configure it on the bot service.                           |
| `DATABASE_SSL`                  | No                       | `true`  | Must be `true` or `false`; production startup rejects `false`. `true` enables TLS certificate verification.                                      |
| `OWNER_ID`                      | Yes                      | —       | Positive Telegram user ID; included automatically in the staff list.                                                                             |
| `SUPPORTER_IDS`                 | No                       | Empty   | Comma-separated positive Telegram user IDs. The owner is added even if repeated here.                                                            |
| `WEBHOOK_URL`                   | No                       | Empty   | When set, must be an HTTPS URL with the exact path `/telegram/webhook`, and no URL credentials, query, or fragment. Empty selects long polling.  |
| `WEBHOOK_SECRET`                | For webhook              | —       | Required when `WEBHOOK_URL` is set; 32–256 characters using letters, digits, `_`, or `-`. Generate a random secret, e.g. `openssl rand -hex 32`. |
| `PORT`                          | No                       | `3000`  | HTTP listener port, integer from 1 through 65535. Used by webhook mode.                                                                          |
| `REQUESTER_RATE_LIMIT`          | No                       | `5`     | Maximum accepted requester messages in the configured rolling window; integer from 1 through 100.                                                |
| `REQUESTER_RATE_WINDOW_SECONDS` | No                       | `300`   | Rolling rate-limit window in seconds; integer from 1 through 86400.                                                                              |
| `TICKET_RETENTION_DAYS`         | No                       | `180`   | Retention age for resolved tickets and requester moderation events; integer from 1 through 3650. Other eligibility rules still apply.            |
| `NODE_EXTRA_CA_CERTS`           | Optional runtime setting | —       | Node.js runtime setting for a local/custom CA certificate file. Set it before Node starts; do not commit the certificate.                        |

The parser rejects malformed IDs, invalid webhook URLs/secrets, and out-of-range numeric values. The application does not read AI-provider settings; remove obsolete `AI_*` variables from old `.env` files and hosted service settings.

## TLS and database access

Set `DATABASE_SSL=true` for Supabase and all production deployments; production startup rejects `DATABASE_SSL=false`. Node must trust the database certificate chain. If the required CA is not in Node's trust store, mount the certificate as a local secret file and set `NODE_EXTRA_CA_CERTS` to its absolute path before running Node. This variable affects the Node runtime; it is not a `loadConfig()` application setting.

The bot's `DATABASE_URL` is a runtime-only connection. It must not be a superuser, schema/table owner, member of the migration role, or have `CREATE` privileges; grant only required DML access within `owner_support`. `MIGRATION_DATABASE_URL` is a separate operator connection for applying reviewed changes with `npm run db:migrate`, and must not be present on the running bot service. The same Supabase PostgreSQL instance can host both products while their schemas and credentials remain isolated. See [Database initialization and changes](database.md) for grants and setup.

For `db:migrate`, supply `MIGRATION_DATABASE_URL` from a secret manager or temporary shell environment, then remove it after the command. TLS-related URL parameters are stripped before the PostgreSQL driver sees the URL; `DATABASE_SSL` controls TLS, and verified certificates are required whenever it is true. In production, `DATABASE_SSL=false` is rejected.

Ticket messages are processed by human support staff and are not sent to an AI service.

## Selecting a Telegram transport

- **Local polling:** leave `WEBHOOK_URL` empty. The app deletes a configured Telegram webhook without dropping pending updates, then starts long polling.
- **Webhook:** set `WEBHOOK_URL` to the public HTTPS address ending in `/telegram/webhook` and set `WEBHOOK_SECRET`. The app registers the webhook with Telegram and listens on `PORT`.

Do not run polling and webhook consumers simultaneously for the same bot token. Staff must start a private chat with the bot using `/start` before Telegram can deliver private notifications to them.
