import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createSupportBot } from "./bot.js";
import { loadConfig } from "./config.js";
import { createPool, initializeSchema } from "./db.js";
import logger from "./logger.js";
import { runOutbox } from "./outbox.js";
import { runLongPolling } from "./polling.js";
import { runTicketRetentionWorker } from "./retention-worker.js";
import { TicketService } from "./tickets.js";
import { InboundUpdateQueue } from "./update-queue.js";
import { startWebhookServer } from "./webhook.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config);
  let shuttingDown = false;
  let webhookServer: Awaited<ReturnType<typeof startWebhookServer>> | undefined;
  let outboxAbort: AbortController | undefined;
  let outboxTask: Promise<void> | undefined;
  let retentionTask: Promise<void> | undefined;
  let pollingTask: Promise<void> | undefined;
  let bot: ReturnType<typeof createSupportBot> | undefined;
  const workerReadiness = { outbox: false, retention: false };
  const trackWorker = (
    task: Promise<void>,
    worker: keyof typeof workerReadiness,
  ): Promise<void> => {
    workerReadiness[worker] = true;
    return task.finally(() => {
      workerReadiness[worker] = false;
    });
  };

  try {
    const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
    const schema = await readFile(
      resolve(projectRoot, "database/schema.sql"),
      "utf8",
    );
    await initializeSchema(pool, schema);
    logger.info("Support database schema is ready");
    const tickets = new TicketService(pool);
    const inboundUpdates = new InboundUpdateQueue(pool);
    bot = createSupportBot(config, tickets);
    await bot.init();
    logger.info("Telegram bot initialized");
    outboxAbort = new AbortController();
    outboxTask = trackWorker(
      runOutbox(bot, tickets, outboxAbort.signal),
      "outbox",
    );
    retentionTask = trackWorker(
      runTicketRetentionWorker(
        tickets,
        inboundUpdates,
        config.ticketRetentionDays,
        outboxAbort.signal,
      ),
      "retention",
    );
    if (config.webhookUrl) {
      webhookServer = await startWebhookServer(bot, config, async () => {
        if (
          outboxAbort?.signal.aborted ||
          Object.values(workerReadiness).some((running) => !running)
        ) {
          return false;
        }
        try {
          await pool.query("SELECT 1");
          return true;
        } catch {
          return false;
        }
      });
      logger.info({ mode: "webhook" }, "Support bot started");
    } else {
      await bot.api.deleteWebhook({ drop_pending_updates: false });
      pollingTask = runLongPolling(bot, inboundUpdates, outboxAbort.signal);
      void pollingTask.catch((error: unknown) => {
        logger.error(
          {
            errorName: error instanceof Error ? error.name : "UnknownError",
            err: error,
          },
          "Telegram polling stopped unexpectedly",
        );
        process.exitCode = 1;
      });
      logger.info({ mode: "polling" }, "Support bot started");
    }

    const shutdown = (signal: string): void => {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info({ signal }, "Stopping support bot");
      outboxAbort?.abort();
      void (async () => {
        if (webhookServer) {
          await new Promise<void>((resolve) => {
            webhookServer?.close((error) => {
              if (error) {
                logger.error({ err: error }, "Webhook server shutdown failed");
              }
              resolve();
            });
          });
        }
        await Promise.all([outboxTask, retentionTask, pollingTask]);
        await pool.end();
      })().catch((error: unknown) => {
        logger.error({ err: error }, "Support bot shutdown failed");
        process.exitCode = 1;
      });
    };
    process.once("SIGINT", () => shutdown("SIGINT"));
    process.once("SIGTERM", () => shutdown("SIGTERM"));
  } catch (error) {
    outboxAbort?.abort();
    if (webhookServer) {
      await new Promise<void>((resolve) =>
        webhookServer?.close(() => resolve()),
      );
    }
    await Promise.all([outboxTask, retentionTask, pollingTask]);
    await pool.end();
    throw error;
  }
}

void main().catch((error: unknown) => {
  logger.fatal(
    {
      errorName: error instanceof Error ? error.name : "UnknownError",
      err: error,
    },
    "Support bot failed to start",
  );
  process.exitCode = 1;
});
