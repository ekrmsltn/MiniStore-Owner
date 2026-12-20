# Operations and privacy

This is a private support service that stores requester identifiers and message text. Decide who may access the database and bot token, configure database and backup retention deliberately, and provide requester disclosures suitable for your organization before accepting real support conversations. Ticket text is not sent to an AI service.

## Production setup checklist

1. Create a dedicated, always-on service for this repository and a dedicated Telegram bot token. For Render, use a Docker Background Worker for polling or a Docker Web Service for webhook mode; see [Docker and Render deployment](deployment.md).
2. Set required secrets/settings from [Configuration](configuration.md). Never commit `.env` or certificates.
3. Use a runtime database role restricted to required `owner_support` objects and a separate migration role used only for one-off deployments. Enable TLS verification; mount any required CA as a secret file and configure `NODE_EXTRA_CA_CERTS` before Node starts.
4. Review the versioned SQL migrations, back up the target database, and run `npm run db:migrate` only after confirming the database URL. No migration should be run on a live database without explicit approval.
5. Choose one transport. Polling requires no public webhook endpoint. Webhook mode requires HTTPS, a random secret of at least 32 characters, and the `/telegram/webhook` path. The app caps body size, request duration, connection count, and concurrent updates; configure host/proxy request-rate limits too. Never run both modes simultaneously for one token.
6. Ask every staff member to open the bot and send `/start`; Telegram will not let the bot initiate a private conversation otherwise.
7. Verify webhook `/live` and `/health` when applicable. Test requester intake, claim, handover, human reply, resolution, rate limiting, a blocked requester, and Telegram delivery failures using test accounts.
8. Configure log monitoring, especially polling records with `alert: true`, queue/retry errors, and worker failures. Confirm that undelivered messages remain queued.
9. Select and document a retention period and review database/backup retention policies before handling real user data. Apply migration `003_remove_ai.sql` to delete any AI jobs/drafts stored by older versions.
10. Review dependency and container image security updates regularly.

## Data and access

- PostgreSQL contains Telegram IDs, ticket states, message bodies, staff assignments, delivery metadata, and moderation records. Authorized database users and configured staff may have access to ticket content.
- No AI provider is configured or called by the application; ticket text is not sent to an AI service. The bot tells requesters about storage, retention, and human support in `/start`, `/help`, and normal text acknowledgements, including when a message arrives before a command.
- The default retention is 180 days. Only resolved tickets old enough and without pending outbox deliveries are removed; open/claimed/waiting tickets remain. Old moderation events are removed, but a current block row remains until the owner unblocks the requester.
- Backups may preserve records after application-level deletion under the database provider's backup policy. Define backup expiration separately.
- Avoid passwords, payment-card details, access tokens, and other secrets in messages.

## Monitoring and common failure cases

| Symptom                                    | Likely explanation / action                                                                                                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Staff notification remains pending         | The staff user may not have sent `/start`, Telegram may reject delivery, or Telegram/network is unavailable. Check outbox retry logs and verify the staff chat.                            |
| Polling update repeatedly fails            | Inspect structured logs and the `alert: true` marker at five or more attempts. Fix the underlying handler/dependency issue; later updates are isolated from the failed one.                |
| Webhook `/health` returns 503              | Check database connectivity and that both background workers are still running. `/live` only indicates process liveness.                                                                   |
| A requester receives a duplicate reply     | Outbox delivery is at-least-once; Telegram may have accepted the send before the process lost its acknowledgement.                                                                         |
| Database connection fails TLS verification | Ensure `DATABASE_SSL=true`, verify certificate chain/hostname, and configure a trusted CA via `NODE_EXTRA_CA_CERTS` if necessary. Do not disable validation to mask a certificate problem. |
