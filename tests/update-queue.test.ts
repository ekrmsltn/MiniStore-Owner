import type { Pool } from "pg";
import type { Update } from "grammy/types";
import { describe, expect, it, vi } from "vitest";
import { InboundUpdateQueue } from "../src/update-queue.js";

describe("durable Telegram update queue", () => {
  it("persists received updates in a transaction before they can be acknowledged", async () => {
    const update = { update_id: 41, message: { text: "hello" } } as Update;
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 1 });
    const client = { query, release: vi.fn() };
    const queue = new InboundUpdateQueue({
      connect: vi.fn().mockResolvedValue(client),
    } as unknown as Pool);

    await queue.enqueue([update]);

    expect(query.mock.calls[0]?.[0]).toBe("BEGIN");
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes("DELETE FROM owner_support.telegram_updates"),
      ),
    ).toBe(true);
    const insert = query.mock.calls.find(([sql]) =>
      sql.includes("INSERT INTO owner_support.telegram_updates"),
    );
    expect(insert?.[1]).toEqual(["41", JSON.stringify(update)]);
    expect(query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
    expect(client.release).toHaveBeenCalledOnce();
  });

  it("leases jobs and clears the raw payload on completion or schedules a retry", async () => {
    const update = { update_id: 42, message: { text: "hello" } } as Update;
    const query = vi
      .fn()
      .mockResolvedValueOnce({
        rows: [
          {
            update_id: "42",
            update_data: update,
            attempts: 2,
            lease_token: "lease-token",
          },
        ],
      })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] });
    const queue = new InboundUpdateQueue({ query } as unknown as Pool);

    const job = await queue.claim();
    expect(job).toEqual({
      updateId: "42",
      update: update,
      attempts: 2,
      leaseToken: "lease-token",
    });
    await queue.complete(job!);
    expect(query.mock.calls[1]?.[0]).toContain("update_data = NULL");
    await queue.retry(job!, "DatabaseError", 5_000);
    expect(query.mock.calls[2]?.[0]).toContain("available_at = now() +");
    expect(query.mock.calls[2]?.[1]).toEqual([
      "42",
      "lease-token",
      5_000,
      "DatabaseError",
    ]);
  });

  it("discards stale inbound payloads and expires old queue metadata", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rowCount: 3, rows: [] })
      .mockResolvedValueOnce({ rowCount: 2, rows: [] });
    const queue = new InboundUpdateQueue({ query } as unknown as Pool);

    await expect(queue.expireOldUpdates()).resolves.toEqual({
      deadLettered: 3,
      deleted: 2,
    });
    expect(query.mock.calls[0]?.[0]).toContain("update_data = NULL");
    expect(query.mock.calls[0]?.[0]).toContain("dead_lettered_at = now()");
    expect(query.mock.calls[0]?.[1]).toEqual([30]);
    expect(query.mock.calls[1]?.[0]).toContain(
      "DELETE FROM owner_support.telegram_updates",
    );
    expect(query.mock.calls[1]?.[1]).toEqual([30]);
  });
});
