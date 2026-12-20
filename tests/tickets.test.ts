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
        telegramMessageId: "1",
        body: "   ",
        staffIds: ["200"],
      }),
    ).rejects.toThrow(RangeError);
    await expect(
      tickets.addRequesterMessage({
        requesterId: "100",
        updateId: "2",
        telegramMessageId: "2",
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

  it("queues a reply linked only to the selected requester message", async () => {
    const calls: { statement: string; values?: unknown[] }[] = [];
    const query = vi.fn(async (statement: string, values?: unknown[]) => {
      calls.push({ statement, values });
      if (statement.includes("SELECT ticket_id FROM owner_support.messages")) {
        return { rows: [] };
      }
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
      if (
        statement.includes(
          "SELECT telegram_message_id FROM owner_support.messages",
        )
      ) {
        return { rows: [{ telegram_message_id: "71" }] };
      }
      if (statement.includes("INSERT INTO owner_support.messages")) {
        return { rows: [{ id: "89" }] };
      }
      return { rows: [] };
    });
    const tickets = new TicketService({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as unknown as Pool);

    await expect(
      tickets.reply({
        ticketId: "9",
        staffId: "200",
        updateId: "501",
        targetMessageId: "77",
        body: "This answers that question.",
      }),
    ).resolves.toEqual({ result: "queued" });

    const targetLookup = calls.find(({ statement }) =>
      statement.includes(
        "SELECT telegram_message_id FROM owner_support.messages",
      ),
    );
    expect(targetLookup?.statement).toContain(
      "id = $1 AND ticket_id = $2 AND sender_role = 'requester'",
    );
    expect(targetLookup?.values).toEqual(["77", "9"]);
    const outboxInsert = calls.find(({ statement }) =>
      statement.includes("INSERT INTO owner_support.outbox"),
    );
    expect(outboxInsert?.statement).toContain("reply_to_message_id");
    expect(outboxInsert?.values).toEqual([
      "reply:89",
      "9",
      "100",
      "This answers that question.",
      "71",
    ]);
  });

  it("rejects a reply target that is not a requester message in that ticket", async () => {
    const query = vi.fn(async (statement: string) => {
      if (statement.includes("SELECT ticket_id FROM owner_support.messages")) {
        return { rows: [] };
      }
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
      if (
        statement.includes(
          "SELECT telegram_message_id FROM owner_support.messages",
        )
      ) {
        return { rows: [] };
      }
      return { rows: [] };
    });
    const tickets = new TicketService({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as unknown as Pool);

    await expect(
      tickets.reply({
        ticketId: "9",
        staffId: "200",
        updateId: "502",
        targetMessageId: "77",
        body: "A reply",
      }),
    ).resolves.toEqual({ result: "message_not_found" });
    expect(
      query.mock.calls.some(([statement]) =>
        statement.includes("INSERT INTO owner_support.outbox"),
      ),
    ).toBe(false);
  });

  it("saves requester messages and queues staff notifications transactionally", async () => {
    const query = vi.fn(async (statement: string, _values?: unknown[]) => {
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
      telegramMessageId: "50",
      body: "I need help signing in.",
      staffIds: ["200"],
    });

    expect(
      query.mock.calls.some(([statement]) =>
        statement.includes("INSERT INTO owner_support.outbox"),
      ),
    ).toBe(true);
    const messageInsert = query.mock.calls.find(([statement]) =>
      statement.includes("INSERT INTO owner_support.messages"),
    );
    expect(messageInsert?.[0]).toContain("telegram_message_id");
    expect(messageInsert?.[1]).toEqual([
      "9",
      "100",
      "I need help signing in.",
      "500",
      "50",
    ]);
    expect(
      query.mock.calls.some(([statement]) =>
        /ai_jobs|ai_drafts/i.test(statement),
      ),
    ).toBe(false);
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
        telegramMessageId: "51",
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

  it("notifies the previous assignee when the owner hands over a ticket", async () => {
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
              requester_telegram_id: "400",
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
        staffId: "100",
        targetStaffId: "300",
        ownerId: "100",
        staffIds: ["100", "200", "300"],
      }),
    ).resolves.toEqual({ result: "handed_over" });

    const notices = query.mock.calls.filter(([statement]) =>
      statement.includes("INSERT INTO owner_support.outbox"),
    );
    expect(notices.map(([, values]) => (values as string[])[2])).toEqual([
      "300",
      "200",
    ]);
    expect((notices[1]?.[1] as string[])[3]).toContain(
      "no longer assigned to you",
    );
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

  it("queues a requester notice in the same transaction when a ticket is resolved", async () => {
    const query = vi.fn(async (statement: string) => {
      if (
        statement.includes(
          "SELECT status, assignee_telegram_id, requester_telegram_id",
        )
      ) {
        return {
          rows: [
            {
              status: "claimed",
              assignee_telegram_id: "200",
              requester_telegram_id: "400",
            },
          ],
        };
      }
      return { rows: [] };
    });
    const tickets = new TicketService({
      connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }),
    } as unknown as Pool);

    await expect(tickets.resolve("9", "200")).resolves.toEqual({
      result: "resolved",
    });

    const notice = query.mock.calls.find(([statement]) =>
      statement.includes("INSERT INTO owner_support.outbox"),
    );
    expect(notice?.[1]).toEqual([
      "resolved:9",
      "9",
      "400",
      expect.stringContaining("marked resolved"),
    ]);
    expect(query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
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
    expect(query.mock.calls[0]?.[0]).toContain(
      "pending.dead_lettered_at IS NULL",
    );
  });

  it("clears stale outbox payloads and marks them terminal", async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 1, rows: [] });
    const tickets = new TicketService({ query } as unknown as Pool);

    await expect(tickets.expireOldOutboxItems()).resolves.toBe(1);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("SET body = NULL, dead_lettered_at = now()"),
      [30],
    );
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

  it("loads recent ticket messages in Telegram update order", async () => {
    const queries: string[] = [];
    const query = vi.fn(async (statement: string) => {
      queries.push(statement);
      if (statement.includes("FROM owner_support.tickets WHERE id = $1")) {
        return {
          rows: [
            {
              id: "9",
              requester_telegram_id: "400",
              status: "open",
              assignee_telegram_id: null,
              created_at: new Date(),
              updated_at: new Date(),
            },
          ],
        };
      }
      if (statement.includes("FROM owner_support.messages")) {
        return {
          rows: [
            {
              id: "10",
              ticket_id: "9",
              sender_telegram_id: "400",
              sender_role: "requester",
              body: "first",
              telegram_message_id: "101",
              created_at: new Date(),
            },
            {
              id: "11",
              ticket_id: "9",
              sender_telegram_id: "400",
              sender_role: "requester",
              body: "second",
              telegram_message_id: "102",
              created_at: new Date(),
            },
          ],
        };
      }
      return { rows: [] };
    });
    const tickets = new TicketService({ query } as unknown as Pool);

    const details = await tickets.getTicket("9");

    expect(details?.messages.map((message) => message.body)).toEqual([
      "first",
      "second",
    ]);
    expect(
      details?.messages.map((message) => message.telegram_message_id),
    ).toEqual(["101", "102"]);
    expect(queries[1]).toContain(
      "ORDER BY recent.telegram_update_id ASC NULLS FIRST",
    );
    expect(queries[1]).toContain("ORDER BY telegram_update_id DESC NULLS LAST");
  });
});
