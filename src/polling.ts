import type { Bot } from "grammy";
import type { Update } from "grammy/types";
import { retryDelayMs as calculateRetryDelayMs } from "./domain.js";
import logger from "./logger.js";
import type { InboundUpdateJob } from "./update-queue.js";

export interface PollingUpdateQueue {
  enqueue(updates: Update[]): Promise<void>;
  claim(): Promise<InboundUpdateJob | null>;
  complete(job: InboundUpdateJob): Promise<void>;
  retry(
    job: InboundUpdateJob,
    errorCode: string,
    delayMs: number,
  ): Promise<void>;
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(finish, ms);
    function finish(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    signal.addEventListener("abort", finish, { once: true });
  });
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

export async function runLongPolling(
  bot: Bot,
  queue: PollingUpdateQueue,
  signal: AbortSignal,
  retryDelayMs = 3_000,
): Promise<void> {
  let nextOffset: number | undefined;
  while (!signal.aborted) {
    let updates: Update[];
    try {
      updates = await bot.api.getUpdates({
        ...(nextOffset === undefined ? {} : { offset: nextOffset }),
        timeout: 15,
        allowed_updates: ["message", "callback_query"],
      });
    } catch (error) {
      if (signal.aborted) return;
      logger.error(
        { errorName: errorName(error) },
        "Telegram polling failed; retrying",
      );
      await delay(retryDelayMs, signal);
      continue;
    }

    if (updates.length > 0) {
      try {
        await queue.enqueue(updates);
        nextOffset = Math.max(...updates.map((update) => update.update_id)) + 1;
      } catch (error) {
        if (signal.aborted) return;
        logger.error(
          { errorName: errorName(error) },
          "Telegram updates could not be durably queued; retrying",
        );
        await delay(retryDelayMs, signal);
        continue;
      }
    }

    try {
      let job: InboundUpdateJob | null;
      while (!signal.aborted && (job = await queue.claim())) {
        try {
          await bot.handleUpdate(job.update);
          await queue.complete(job);
        } catch (error) {
          if (signal.aborted) return;
          const errorCode = errorName(error);
          try {
            await queue.retry(
              job,
              errorCode,
              calculateRetryDelayMs(job.attempts),
            );
          } catch (retryError) {
            logger.error(
              {
                updateId: job.updateId,
                errorName: errorName(retryError),
              },
              "Failed Telegram update could not be rescheduled",
            );
            await delay(retryDelayMs, signal);
            break;
          }
          logger.error(
            {
              updateId: job.updateId,
              attempts: job.attempts,
              errorName: errorCode,
              alert: job.attempts >= 5,
            },
            "Telegram update failed; it was isolated for retry",
          );
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      logger.error(
        { errorName: errorName(error) },
        "Telegram update queue failed",
      );
      await delay(retryDelayMs, signal);
    }
  }
}
