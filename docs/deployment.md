# Docker and Render deployment

The Docker image is a portable production build. It contains compiled application code and production dependencies only; `.env`, source-control metadata, tests, and local dependencies are excluded from the build context. The image does not contain credentials. Normal local Node development remains unchanged.

## Docker Compose

1. Copy `.env.example` to `.env` and set the required values. Keep `.env` and any CA/knowledge files out of Git.
2. Build the image and, after reviewing the SQL and confirming the database target, apply migrations once:

   ```bash
   docker compose build
   docker compose run --rm owner-support node dist/scripts/migrate.js
   ```

3. Start the bot and inspect logs:

   ```bash
   docker compose up -d
   docker compose logs -f owner-support
   ```

4. Stop the service with `docker compose down`.

Compose reads `.env` and injects its values into the container at runtime. It does not copy `.env` into the image. Polling is selected when `WEBHOOK_URL` is empty. The Compose file publishes `PORT` for webhook deployments; for polling, the bot does not listen on that port.

## Render

The root `render.yaml` defines a Docker Background Worker for polling and prompts for the required secrets/settings. It uses Render's `starter` plan, has no public port, and leaves `WEBHOOK_URL` empty. Review the Blueprint, then import the local `.env` into the Render Dashboard for any optional settings.

For webhook mode, create a Render Web Service with the Docker runtime and root `Dockerfile` instead of using the polling worker Blueprint. Set `WEBHOOK_URL` to `https://<your-service>.onrender.com/telegram/webhook`, set a strong `WEBHOOK_SECRET`, and use `/health` as the health-check path. The app binds to `PORT`; use the port configured for that Render service rather than blindly importing the local `.env` value. Do not also run a polling consumer for this bot token.

Render does not automatically read a `.env` file from the repository. Copy `.env.example` to `.env` locally, fill in your values, then use Render Dashboard's **Import from .env** option to add them to the service. Alternatively enter them in the Dashboard. Do not commit `.env` or put secret values in Docker build arguments or a Blueprint file. The Blueprint uses `sync: false` for the required credentials, so Render prompts for them during initial setup; add optional configuration such as `SUPPORTER_IDS`, rate limits, and retention in the Render environment settings as needed.

Choose an always-on plan suitable for a continuously running bot. Polling and all durable workers require one continuously running process; do not use a scheduled/cron service. No live database migration is run automatically by the image. Review and back up the target database, then run the migration command once using an environment configured for that database before starting the bot.

## Other Docker hosts

Build and run the same image on any Docker-capable host:

```bash
docker build -t ministore-owner-support .
docker run --rm --env-file .env ministore-owner-support node dist/scripts/migrate.js
docker run -d --name owner-support --restart unless-stopped --env-file .env ministore-owner-support
```

The default container command starts the bot. For webhook mode, publish the configured listener port (for example `-p 3000:3000` when `PORT=3000`) and place it behind a public HTTPS endpoint. For a custom PostgreSQL CA or knowledge-base file, mount the file into the container and set the corresponding environment variable to its path inside the container. `NODE_EXTRA_CA_CERTS` must point to a certificate path visible inside the container, not just a host path.

## Runtime and migration details

- The image runs as the unprivileged `node` user, uses the Node 22 LTS image, and starts the compiled entry point directly; local `npm run start` continues to load `.env` through the existing development tooling.
- The compiled migration command is `node dist/scripts/migrate.js`; migration SQL is included at `dist/database/migrations`. It does not run as part of normal container startup.
- Render environment values and `docker compose`/`docker run --env-file` values reach the application through `process.env`, which is the same configuration interface used by local Node scripts.
- For webhook deployments, the readiness endpoint checks the database and background workers; `/live` is liveness only. Polling deployments do not expose these HTTP endpoints.
