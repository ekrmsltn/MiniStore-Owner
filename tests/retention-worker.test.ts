import type { TicketService } from "../src/tickets.js";
import type { InboundUpdateQueue } from "../src/update-queue.js";
import { runTicketRetentionWorker } from "../src/retention-worker.js";
import { describe, expect, it, vi } from "vitest";

describe("ticket retention worker", () => {
  it("logs a dead-letter alert before later cleanup can fail", async () => {
    const controller = new AbortController();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const inboundUpdates = {
      expireOldUpdates: vi
        .fn()
        .mockResolvedValue({ deadLettered: 2, deleted: 0 }),
    } as unknown as InboundUpdateQueue;
    const tickets = {
      expireOldOutboxItems: vi.fn(async () => {
        controller.abort();
        throw new Error("database unavailable");
      }),
    } as unknown as TicketService;

    await runTicketRetentionWorker(
      tickets,
      inboundUpdates,
      180,
      controller.signal,
    );

    expect(warn).toHaveBeenCalledWith(
      "Expired queued support content was discarded",
      {
        deadLetteredUpdates: 2,
        deadLetteredOutboxItems: 0,
        alert: true,
      },
    );
    expect(error).toHaveBeenCalledOnce();
    warn.mockRestore();
    error.mockRestore();
  });

  it("prunes expired unreferenced usernames using ticket retention", async () => {
    const controller = new AbortController();
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const inboundUpdates = {
      expireOldUpdates: vi
        .fn()
        .mockResolvedValue({ deadLettered: 0, deleted: 0 }),
    } as unknown as InboundUpdateQueue;
    const deleteExpiredTelegramUserProfiles = vi.fn(async () => {
      controller.abort();
      return 2;
    });
    const tickets = {
      expireOldOutboxItems: vi.fn().mockResolvedValue(0),
      deleteExpiredResolvedTickets: vi.fn().mockResolvedValue(0),
      deleteExpiredRequesterModerationEvents: vi.fn().mockResolvedValue(0),
      deleteExpiredTelegramUserProfiles,
    } as unknown as TicketService;

    await runTicketRetentionWorker(
      tickets,
      inboundUpdates,
      180,
      controller.signal,
    );

    expect(deleteExpiredTelegramUserProfiles).toHaveBeenCalledWith(180);
    expect(info).toHaveBeenCalledWith("Expired support data was removed", {
      deleted: 0,
      deletedModerationEvents: 0,
      deletedTelegramUserProfiles: 2,
      retentionDays: 180,
    });
    info.mockRestore();
  });
});
