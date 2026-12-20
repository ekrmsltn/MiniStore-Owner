import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { TicketService } from "../src/tickets.js";

describe("ticket service input and inbox queries", () => {
  it("uses the requested page offset and clamps inbox query values", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const tickets = new TicketService({ query } as unknown as Pool);

    await tickets.listInbox(100, 12.9);

    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("LIMIT $1 OFFSET $2"),
      [50, 12],
    );
  });

  it("rejects empty or oversized requester messages before opening a transaction", async () => {
    const connect = vi.fn();
    const tickets = new TicketService({ connect } as unknown as Pool);

    await expect(
      tickets.addRequesterMessage({
        requesterId: "100",
        updateId: "1",
        body: "   ",
        staffIds: ["200"],
      }),
    ).rejects.toThrow(RangeError);
    await expect(
      tickets.addRequesterMessage({
        requesterId: "100",
        updateId: "2",
        body: "x".repeat(3001),
        staffIds: ["200"],
      }),
    ).rejects.toThrow(RangeError);
    expect(connect).not.toHaveBeenCalled();
  });

  it("rejects empty or oversized staff replies before opening a transaction", async () => {
    const connect = vi.fn();
    const tickets = new TicketService({ connect } as unknown as Pool);

    await expect(
      tickets.reply({
        ticketId: "1",
        staffId: "200",
        updateId: "3",
        body: " ",
      }),
    ).rejects.toThrow(RangeError);
    await expect(
      tickets.reply({
        ticketId: "1",
        staffId: "200",
        updateId: "4",
        body: "x".repeat(3501),
      }),
    ).rejects.toThrow(RangeError);
    expect(connect).not.toHaveBeenCalled();
  });

  it("queues AI triage in the same transaction as a new requester message", async () => {
    const query = vi.fn(async (statement: string) => {
      if (statement.includes("SELECT ticket_id FROM owner_support.messages")) {
        return { rows: [] };
      }
      if (statement.includes("SELECT EXISTS (")) {
        return { rows: [{ blocked: false, recent_count: 0 }] };
      }
      if (statement.includes("SELECT id, requester_telegram_id, status")) {
        return {
          rows: [
            {
              id: "9",
              requester_telegram_id: "100",
              status: "open",
              assignee_telegram_id: null,
              created_at: new Date(),
              updated_at: new Date(),
            },
          ],
        };
      }
      if (statement.includes("INSERT INTO owner_support.messages")) {
        return { rows: [{ id: "55" }] };
      }
      return { rows: [] };
    });
    const client = { query, release: vi.fn() };
    const tickets = new TicketService({
      connect: vi.fn().mockResolvedValue(client),
    } as unknown as Pool);

    await tickets.addRequesterMessage({
      requesterId: "100",
      updateId: "500",
      body: "I need help signing in.",
      staffIds: ["200"],
      scheduleAi: true,
    });

    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO owner_support.ai_jobs"),
      ["9", "55"],
    );
    expect(query.mock.calls[0]?.[0]).toBe("BEGIN");
    expect(query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
  });

  it.each([
    { blocked: true, recentCount: 0, expected: "blocked" },
    { blocked: false, recentCount: 5, expected: "rate_limited" },
  ] as const)(
    "rejects requester intake when $expected before creating a ticket",
    async ({ blocked, recentCount, expected }) => {
      const query = vi.fn(async (statement: string) => {
        if (statement.includes("SELECT EXISTS (")) {
          return {
            rows: [{ blocked, recent_count: recentCount }],
          };
        }
        return { rows: [] };
      });
      const tickets = new TicketService({
        connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
      } as unknown as Pool);

      const result = await tickets.addRequesterMessage({
        requesterId: "100",
        updateId: "501",
        body: "A support request",
        staffIds: ["200"],
        rateLimit: { maxMessages: 5, windowSeconds: 300 },
      });

      expect(result).toEqual({ result: expected });
      expect(
        query.mock.calls.some(([statement]) =>
          statement.includes("INSERT INTO owner_support.tickets"),
        ),
      ).toBe(false);
      expect(query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
    },
  );

  it("hands a ticket over atomically and queues a notice for its new assignee", async () => {
    const query = vi.fn(async (statement: string) => {
      if (
        statement.includes(
          "FROM owner_support.tickets WHERE id = $1 FOR UPDATE",
        )
      ) {
        return {
          rows: [
            {
              id: "9",
              requester_telegram_id: "100",
              status: "claimed",
              assignee_telegram_id: "200",
              created_at: new Date(),
              updated_at: new Date(),
            },
          ],
        };
      }
      return { rows: [] };
    });
    const tickets = new TicketService({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as unknown as Pool);

    await expect(
      tickets.handover({
        ticketId: "9",
        staffId: "200",
        targetStaffId: "300",
        ownerId: "100",
        staffIds: ["100", "200", "300"],
      }),
    ).resolves.toEqual({ result: "handed_over" });

    expect(
      query.mock.calls.some(
        ([statement]) =>
          statement.includes("INSERT INTO owner_support.ticket_events") &&
          statement.includes("'handed_over'"),
      ),
    ).toBe(true);
    expect(
      query.mock.calls.some(
        ([statement, values]) =>
          statement.includes("INSERT INTO owner_support.outbox") &&
          (values as string[]).includes("300"),
      ),
    ).toBe(true);
    expect(query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
  });

  it("rejects handover by a non-assignee and non-owner without changing assignment", async () => {
    const query = vi.fn(async (statement: string) => {
      if (
        statement.includes(
          "FROM owner_support.tickets WHERE id = $1 FOR UPDATE",
        )
      ) {
        return {
          rows: [
            {
              id: "9",
              requester_telegram_id: "100",
              status: "claimed",
              assignee_telegram_id: "200",
              created_at: new Date(),
              updated_at: new Date(),
            },
          ],
        };
      }
      return { rows: [] };
    });
    const tickets = new TicketService({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as unknown as Pool);

    await expect(
      tickets.handover({
        ticketId: "9",
        staffId: "300",
        targetStaffId: "400",
        ownerId: "100",
        staffIds: ["100", "200", "300", "400"],
      }),
    ).resolves.toEqual({ result: "not_authorized" });
    expect(
      query.mock.calls.some(([statement]) =>
        statement.includes("UPDATE owner_support.tickets"),
      ),
    ).toBe(false);
  });

  it("serializes requester blocking with incoming messages", async () => {
    const query = vi.fn(async (_statement: string, _values?: unknown[]) => ({
      rowCount: 1,
      rows: [],
    }));
    const tickets = new TicketService({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as unknown as Pool);

    await expect(
      tickets.setRequesterBlocked("100", "200", "200", true),
    ).resolves.toBe(true);

    expect(query.mock.calls[0]?.[0]).toBe("BEGIN");
    expect(query.mock.calls[1]).toEqual([
      "SELECT pg_advisory_xact_lock($1::bigint)",
      ["100"],
    ]);
    expect(query.mock.calls[2]?.[0]).toContain(
      "INSERT INTO owner_support.blocked_requesters",
    );
    expect(
      query.mock.calls.some(
        ([statement]) =>
          statement.includes("requester_moderation_events") &&
          statement.includes("'blocked'"),
      ),
    ).toBe(true);

    await expect(
      tickets.setRequesterBlocked("100", "200", "200", false),
    ).resolves.toBe(true);
    expect(
      query.mock.calls.some(
        ([statement]) =>
          statement.includes("requester_moderation_events") &&
          statement.includes("'unblocked'"),
      ),
    ).toBe(true);
    expect(query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
  });

  it("rejects requester moderation by anyone except the configured owner", async () => {
    const connect = vi.fn();
    const tickets = new TicketService({ connect } as unknown as Pool);

    await expect(
      tickets.setRequesterBlocked("100", "300", "200", true),
    ).rejects.toThrow(/configured owner/);
    expect(connect).not.toHaveBeenCalled();
  });

  it("deletes only expired resolved tickets without pending outbox deliveries", async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 2, rows: [] });
    const tickets = new TicketService({ query } as unknown as Pool);

    await expect(tickets.deleteExpiredResolvedTickets(180)).resolves.toBe(2);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("ticket.status = 'resolved'"),
      [180],
    );
    expect(query.mock.calls[0]?.[0]).toContain("pending.delivered_at IS NULL");
  });

  it("expires requester moderation history using the configured retention period", async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 3, rows: [] });
    const tickets = new TicketService({ query } as unknown as Pool);

    await expect(
      tickets.deleteExpiredRequesterModerationEvents(180),
    ).resolves.toBe(3);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining(
        "DELETE FROM owner_support.requester_moderation_events",
      ),
      [180],
    );
    await expect(
      tickets.deleteExpiredRequesterModerationEvents(0),
    ).rejects.toThrow(RangeError);
  });

  it("does not persist a provider result after a newer requester message arrives", async () => {
    const query = vi.fn(async (statement: string) => {
      if (statement.includes("SELECT id FROM owner_support.ai_jobs")) {
        return { rows: [{ id: "1" }] };
      }
      if (statement.includes("SELECT status FROM owner_support.tickets")) {
        return { rows: [{ status: "claimed" }] };
      }
      if (statement.includes("SELECT id FROM owner_support.messages")) {
        return { rows: [{ id: "26" }] };
      }
      return { rows: [] };
    });
    const tickets = new TicketService({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as unknown as Pool);

    const saved = await tickets.saveAiDraft(
      {
        id: "1",
        ticket_id: "8",
        source_message_id: "25",
        lease_token: "lease",
        attempts: 1,
      },
      {
        category: "technical",
        priority: "normal",
        summary: "Old request.",
        draft: "Old suggestion.",
      },
    );

    expect(saved).toBe(false);
    expect(
      query.mock.calls.some(([statement]) =>
        statement.includes("INSERT INTO owner_support.ai_drafts"),
      ),
    ).toBe(false);
  });
});
