import type { Bot } from "grammy";
import type { Update } from "grammy/types";
import { describe, expect, it, vi } from "vitest";
import { runLongPolling } from "../src/polling.js";
import type { InboundUpdateJob } from "../src/update-queue.js";

describe("long polling durability", () => {
  it("isolates failed updates so later queued updates are still processed", async () => {
    const controller = new AbortController();
    const batch = [
      { update_id: 7 },
      { update_id: 8 },
      { update_id: 9 },
    ] as Update[];
    let queued: InboundUpdateJob[] = [];
    const handled: number[] = [];
    let failedFirstAttempt = false;
    const queue = {
      enqueue: vi.fn(async (updates: Update[]) => {
        queued = updates.map((update) => ({
          updateId: update.update_id.toString(),
          leaseToken: "lease",
          attempts: 0,
          update,
        }));
      }),
      claim: vi.fn(async () => queued.shift() ?? null),
      complete: vi.fn(async () => undefined),
      retry: vi.fn(async (job: InboundUpdateJob) => {
        queued.push({ ...job, attempts: job.attempts + 1 });
      }),
    };
    const bot = {
      api: {
        getUpdates: vi.fn(async () => batch),
      },
      handleUpdate: vi.fn(async (update: Update) => {
        handled.push(update.update_id);
        if (update.update_id === 8 && !failedFirstAttempt) {
          failedFirstAttempt = true;
          throw new Error("temporary database failure");
        }
        if (update.update_id === 8) controller.abort();
      }),
    } as unknown as Bot;

    await runLongPolling(bot, queue, controller.signal, 0);

    expect(queue.enqueue).toHaveBeenCalledWith(batch);
    expect(queue.retry).toHaveBeenCalledWith(
      expect.objectContaining({ updateId: "8" }),
      "Error",
      expect.any(Number),
    );
    expect(handled).toEqual([7, 8, 9, 8]);
    expect(queue.complete).toHaveBeenCalledTimes(3);
  });

  it("does not advance Telegram's offset if persisting the batch fails", async () => {
    const controller = new AbortController();
    const offsets: (number | undefined)[] = [];
    const batch = [{ update_id: 7 }] as Update[];
    let enqueueAttempts = 0;
    const queue = {
      enqueue: vi.fn(async () => {
        enqueueAttempts += 1;
        if (enqueueAttempts === 1) throw new Error("database unavailable");
      }),
      claim: vi.fn(async () => {
        controller.abort();
        return null;
      }),
      complete: vi.fn(async () => undefined),
      retry: vi.fn(async () => undefined),
    };
    const bot = {
      api: {
        getUpdates: vi.fn(async ({ offset }: { offset?: number }) => {
          offsets.push(offset);
          return batch;
        }),
      },
      handleUpdate: vi.fn(),
    } as unknown as Bot;

    await runLongPolling(bot, queue, controller.signal, 0);

    expect(offsets).toEqual([undefined, undefined]);
    expect(queue.enqueue).toHaveBeenCalledTimes(2);
  });
});
