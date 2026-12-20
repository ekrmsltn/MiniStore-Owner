import { AiTriageProvider, loadKnowledgeBase } from "./ai.js";
import { runAiDraftWorker } from "./ai-worker.js";
import { createSupportBot } from "./bot.js";
import { loadConfig } from "./config.js";
import { assertSchemaReady, createPool } from "./db.js";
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
  let aiTask: Promise<void> | undefined;
  let retentionTask: Promise<void> | undefined;
  let pollingTask: Promise<void> | undefined;
  let bot: ReturnType<typeof createSupportBot> | undefined;
  const workerReadiness = { outbox: false, ai: false, retention: false };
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
    await assertSchemaReady(pool);
    const tickets = new TicketService(pool);
    const inboundUpdates = new InboundUpdateQueue(pool);
    const aiProvider = new AiTriageProvider(
      config.ai,
      await loadKnowledgeBase(config.ai),
    );
    bot = createSupportBot(config, tickets);
    await bot.init();
    outboxAbort = new AbortController();
    outboxTask = trackWorker(
      runOutbox(bot, tickets, outboxAbort.signal),
      "outbox",
    );
    retentionTask = trackWorker(
      runTicketRetentionWorker(
        tickets,
        config.ticketRetentionDays,
        outboxAbort.signal,
      ),
      "retention",
    );
    aiTask = trackWorker(
      runAiDraftWorker(tickets, aiProvider, outboxAbort.signal),
      "ai",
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
      console.info("Support bot started in webhook mode.");
    } else {
      await bot.api.deleteWebhook({ drop_pending_updates: false });
      pollingTask = runLongPolling(bot, inboundUpdates, outboxAbort.signal);
      void pollingTask.catch((error: unknown) => {
        console.error("Telegram polling stopped unexpectedly", {
          errorName: error instanceof Error ? error.name : "UnknownError",
        });
        process.exitCode = 1;
      });
      console.info("Support bot started in long-polling mode.");
    }

    const shutdown = (signal: string): void => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.info("Stopping support bot.", { signal });
      outboxAbort?.abort();
      void (async () => {
        if (webhookServer) {
          await new Promise<void>((resolve) => {
            webhookServer?.close((error) => {
              if (error) console.error("Webhook server shutdown failed");
              resolve();
            });
          });
        }
        await Promise.all([outboxTask, aiTask, retentionTask, pollingTask]);
        await pool.end();
      })().catch(() => {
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
    await Promise.all([outboxTask, aiTask, retentionTask, pollingTask]);
    await pool.end();
    throw error;
  }
}

void main().catch((error: unknown) => {
  console.error("Support bot failed to start", {
    errorName: error instanceof Error ? error.name : "UnknownError",
    message: error instanceof Error ? error.message : "Unknown startup error",
  });
  process.exitCode = 1;
});
