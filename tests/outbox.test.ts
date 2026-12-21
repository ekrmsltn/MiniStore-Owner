import type { Bot } from "grammy";
import { describe, expect, it, vi } from "vitest";
import { runOutbox } from "../src/outbox.js";
import type { OutboxItem, TicketService } from "../src/tickets.js";

const outboxItem: OutboxItem = {
  id: "1",
  lease_token: "lease",
  ticket_id: "8",
  recipient_telegram_id: "100",
  kind: "requester_reply",
  body: "We can help with that.",
  reply_to_message_id: null,
  attempts: 1,
};

describe("delivery outbox worker", () => {
  it("sends replies through the bot and marks successful deliveries", async () => {
    const controller = new AbortController();
    const tickets = {
      claimOutboxItem: vi.fn().mockResolvedValue(outboxItem),
      markOutboxDelivered: vi.fn(async () => controller.abort()),
      retryOutbox: vi.fn(),
    } as unknown as TicketService;
    const sendMessage = vi.fn().mockResolvedValue({});
    const bot = { api: { sendMessage } } as unknown as Bot;

    await runOutbox(bot, tickets, controller.signal);

    expect(sendMessage).toHaveBeenCalledWith(
      "100",
      "Support:\n\nWe can help with that.",
    );
    expect(tickets.markOutboxDelivered).toHaveBeenCalledWith(outboxItem);
    expect(tickets.retryOutbox).not.toHaveBeenCalled();
  });

  it("delivers a targeted reply as a Telegram reply to the requester message", async () => {
    const controller = new AbortController();
    const targetedItem = { ...outboxItem, reply_to_message_id: "44" };
    const tickets = {
      claimOutboxItem: vi.fn().mockResolvedValue(targetedItem),
      markOutboxDelivered: vi.fn(async () => controller.abort()),
      retryOutbox: vi.fn(),
    } as unknown as TicketService;
    const sendMessage = vi.fn().mockResolvedValue({});
    const bot = { api: { sendMessage } } as unknown as Bot;

    await runOutbox(bot, tickets, controller.signal);

    expect(sendMessage).toHaveBeenCalledWith(
      "100",
      "Support:\n\nWe can help with that.",
      {
        reply_parameters: {
          message_id: 44,
          allow_sending_without_reply: true,
        },
      },
    );
    expect(tickets.markOutboxDelivered).toHaveBeenCalledWith(targetedItem);
  });

  it("records sent staff notification message references", async () => {
    const controller = new AbortController();
    const notification = {
      ...outboxItem,
      kind: "staff_notification" as const,
    };
    const recordStaffNotificationMessage = vi.fn();
    const tickets = {
      claimOutboxItem: vi.fn().mockResolvedValue(notification),
      recordStaffNotificationMessage,
      markOutboxDelivered: vi.fn(async () => controller.abort()),
      retryOutbox: vi.fn(),
    } as unknown as TicketService;
    const sendMessage = vi.fn().mockResolvedValue({ message_id: 45 });
    const bot = { api: { sendMessage } } as unknown as Bot;

    await runOutbox(bot, tickets, controller.signal);

    expect(recordStaffNotificationMessage).toHaveBeenCalledWith(
      "8",
      "100",
      "45",
      [[{ text: "Claim ticket", callback_data: "claim:8" }]],
    );
    expect(tickets.markOutboxDelivered).toHaveBeenCalledWith(notification);
  });

  it("records failed Telegram sends for retry instead of losing the delivery", async () => {
    const controller = new AbortController();
    const tickets = {
      claimOutboxItem: vi.fn().mockResolvedValue(outboxItem),
      markOutboxDelivered: vi.fn(),
      retryOutbox: vi.fn(async () => controller.abort()),
    } as unknown as TicketService;
    const sendMessage = vi.fn().mockRejectedValue(new Error("network error"));
    const bot = { api: { sendMessage } } as unknown as Bot;

    await runOutbox(bot, tickets, controller.signal);

    expect(tickets.retryOutbox).toHaveBeenCalledWith(
      outboxItem,
      "Error",
      expect.any(Number),
    );
    expect(tickets.markOutboxDelivered).not.toHaveBeenCalled();
  });
});
