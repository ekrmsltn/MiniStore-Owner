# Operations and privacy

This is a private support service that stores requester identifiers, Telegram usernames, and message text. Decide who may access the database and bot token, configure database and backup retention deliberately, and provide requester disclosures suitable for your organization before accepting real support conversations. Ticket text is not sent to an AI service.

## Production setup checklist

1. Create a dedicated, always-on service for this repository and a dedicated Telegram bot token. For Render, use a Docker Background Worker for polling or a Docker Web Service for webhook mode; see [Docker and Render deployment](deployment.md).
2. Set required secrets/settings from [Configuration](configuration.md). Never commit `.env` or certificates.
3. For shared or production databases, prefer a dedicated non-superuser database role in `DATABASE_URL` that owns `owner_support` and cannot access MiniStore's schema. The application does not enforce role restrictions, so privileged credentials are accepted but increase the impact of a compromised bot. Enable TLS verification; production startup rejects `DATABASE_SSL=false`. Mount any required CA as a secret file and configure `NODE_EXTRA_CA_CERTS` before Node starts.
4. Confirm the PostgreSQL database already exists and `DATABASE_URL` points to the intended target. The bot initializes the support schema from `database/schema.sql` automatically at startup, before Telegram processing begins. Review schema changes and back up before deploying them; `npm run db:init` is an optional manual setup/check command using the same `DATABASE_URL`.
5. Choose one transport. Polling requires no public webhook endpoint. Webhook mode requires HTTPS, a random secret of at least 32 characters, and the `/telegram/webhook` path. The app caps body size, request duration, connection count, and concurrent updates; configure host/proxy request-rate limits too. Never run both modes simultaneously for one token.
6. Ask every staff member to open the bot and send `/start`; Telegram will not let the bot initiate a private conversation otherwise.
7. Verify webhook `/live` and `/health` when applicable. Test requester intake, claim, handover, human reply, resolution, rate limiting, a blocked requester, and Telegram delivery failures using test accounts.
8. Configure log monitoring, especially polling records with `alert: true`, queue/retry errors, expired queue content alerts, and worker failures. Logs are structured, and configured credentials, credential-shaped values, Telegram IDs, and handles are redacted; request bodies and headers are not logged. Set `LOG_LEVEL` to adjust verbosity. Failed inbound/outbound queue content is discarded after 30 days; investigate these alerts because the expired item is no longer retried.
9. Select and document a ticket retention period and review database/backup retention policies before handling real user data. The PostgreSQL database itself must be provisioned first; schema initialization is restricted to the isolated `owner_support` schema.
10. Review dependency and container image security updates regularly.

## Data and access

- PostgreSQL contains Telegram IDs and usernames, ticket states, message bodies, staff assignments, delivery metadata, and moderation records. Authorized database users and configured staff may have access to ticket content.
- No AI provider is configured or called by the application; ticket text is not sent to an AI service. Requester-facing `/start`, `/help`, and message acknowledgements are intentionally brief and do not provide a full storage or retention notice; provide any additional disclosure required by your organization or applicable rules before accepting real support messages.
- The default ticket retention is 180 days. Only resolved tickets old enough and without non-terminal pending outbox deliveries are removed; open/claimed/waiting tickets remain. Unreferenced usernames are removed after the same retention period. Queue payloads are cleared after 30 days, and dead-lettered deliveries no longer block resolved-ticket cleanup. Old moderation events are removed, but a current block row remains until the owner unblocks the requester.
- Backups may preserve records after application-level deletion under the database provider's backup policy. Define backup expiration separately.
- Avoid passwords, payment-card details, access tokens, and other secrets in messages.

## Monitoring and common failure cases

| Symptom                                    | Likely explanation / action                                                                                                                                                                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Staff notification remains pending         | The staff user may not have sent `/start`, Telegram may reject delivery, or Telegram/network is unavailable. Check outbox retry logs and verify the staff chat.                                                                             |
| Polling update repeatedly fails            | Inspect structured logs and the `alert: true` marker at five or more attempts. Fix the underlying handler/dependency issue; later updates are isolated from the failed one. After 30 days the payload is discarded and will not be handled. |
| Webhook `/health` returns 503              | Check database connectivity and that both background workers are still running. `/live` only indicates process liveness.                                                                                                                    |
| A requester receives a duplicate reply     | Outbox delivery is at-least-once; Telegram may have accepted the send before the process lost its acknowledgement.                                                                                                                          |
| Database connection fails TLS verification | Ensure `DATABASE_SSL=true`, verify certificate chain/hostname, and configure a trusted CA via `NODE_EXTRA_CA_CERTS` if necessary. Do not disable validation to mask a certificate problem.                                                  |
