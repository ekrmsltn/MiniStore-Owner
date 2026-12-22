import type { TicketService } from "./tickets.js";
import type { InboundUpdateQueue } from "./update-queue.js";
import logger from "./logger.js";

function wait(ms: number, signal: AbortSignal): Promise<void> {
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

export async function runTicketRetentionWorker(
  tickets: TicketService,
  inboundUpdates: InboundUpdateQueue,
  retentionDays: number,
  signal: AbortSignal,
  intervalMs = 60 * 60 * 1000,
): Promise<void> {
  while (!signal.aborted) {
    try {
      const expiredUpdates = await inboundUpdates.expireOldUpdates();
      if (expiredUpdates.deadLettered > 0) {
        logger.warn(
          {
            deadLetteredUpdates: expiredUpdates.deadLettered,
            deadLetteredOutboxItems: 0,
            alert: true,
          },
          "Expired queued support content was discarded",
        );
      }
      const expiredOutboxItems = await tickets.expireOldOutboxItems();
      if (expiredOutboxItems > 0) {
        logger.warn(
          {
            deadLetteredUpdates: 0,
            deadLetteredOutboxItems: expiredOutboxItems,
            alert: true,
          },
          "Expired queued support content was discarded",
        );
      }
      const deleted = await tickets.deleteExpiredResolvedTickets(retentionDays);
      const deletedModerationEvents =
        await tickets.deleteExpiredRequesterModerationEvents(retentionDays);
      const deletedTelegramUserProfiles =
        await tickets.deleteExpiredTelegramUserProfiles(retentionDays);
      if (
        deleted > 0 ||
        deletedModerationEvents > 0 ||
        deletedTelegramUserProfiles > 0
      ) {
        logger.info(
          {
            deleted,
            deletedModerationEvents,
            deletedTelegramUserProfiles,
            retentionDays,
          },
          "Expired support data was removed",
        );
      }
    } catch (error) {
      logger.error(
        { errorName: errorName(error) },
        "Ticket-retention cleanup failed",
      );
      await wait(5 * 60 * 1000, signal);
      continue;
    }
    await wait(intervalMs, signal);
  }
}
