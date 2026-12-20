import { Bot } from "grammy";
import type { Update } from "grammy/types";
import { describe, expect, it, vi } from "vitest";
import type { Config } from "../src/config.js";
import { createSupportBot } from "../src/bot.js";
import type { TicketService } from "../src/tickets.js";

describe("requester messages", () => {
  it("keeps welcome and message confirmations short and nontechnical", async () => {
    const config = {
      botToken: "123:test-token",
      databaseUrl: "postgres://localhost/support",
      databaseSsl: true,
      ownerId: "999",
      staffIds: ["999"],
      port: 3000,
      requesterRateLimit: 5,
      requesterRateWindowSeconds: 300,
      ticketRetentionDays: 180,
    } satisfies Config;
    const addRequesterMessage = vi.fn().mockResolvedValue({
      result: "saved",
      ticketId: "12",
      status: "open",
      duplicate: false,
    });
    const bot = createSupportBot(config, {
      addRequesterMessage,
    } as unknown as TicketService);
    bot.botInfo = {
      id: 999,
      is_bot: true,
      first_name: "Support",
      username: "support_bot",
    } as Bot["botInfo"];
    const replies: string[] = [];
    bot.api.config.use(async (previous, method, payload, signal) => {
      if (method === "sendMessage") {
        replies.push((payload as { text: string }).text);
        return {
          ok: true,
          result: {
            message_id: 1,
            date: 1,
            chat: { id: 123, type: "private", first_name: "Requester" },
          },
        } as never;
      }
      return previous(method, payload, signal);
    });

    const startUpdate = {
      update_id: 6,
      message: {
        message_id: 4,
        date: 1,
        chat: { id: 123, type: "private", first_name: "Requester" },
        from: { id: 123, is_bot: false, first_name: "Requester" },
        text: "/start",
        entities: [{ offset: 0, length: 6, type: "bot_command" }],
      },
    } as Update;
    const update = {
      update_id: 7,
      message: {
        message_id: 5,
        date: 1,
        chat: { id: 123, type: "private", first_name: "Requester" },
        from: { id: 123, is_bot: false, first_name: "Requester" },
        text: "I need help with my account.",
      },
    } as Update;
    await bot.handleUpdate(startUpdate);
    await bot.handleUpdate(update);

    expect(addRequesterMessage).toHaveBeenCalledOnce();
    expect(replies).toEqual([
      "Hi! Send us a message and our support team will reply here. Please don't include passwords or payment details.",
      "Thanks! Your message is with our support team. We'll reply here.",
    ]);
  });
});

describe("targeted staff replies", () => {
  it("shows message IDs in /open and accepts /replyto", async () => {
    const config = {
      botToken: "123:test-token",
      databaseUrl: "postgres://localhost/support",
      databaseSsl: true,
      ownerId: "999",
      staffIds: ["999"],
      port: 3000,
      requesterRateLimit: 5,
      requesterRateWindowSeconds: 300,
      ticketRetentionDays: 180,
    } satisfies Config;
    const reply = vi.fn().mockResolvedValue({ result: "queued" });
    const bot = createSupportBot(config, {
      getTicket: vi.fn().mockResolvedValue({
        ticket: {
          id: "12",
          requester_telegram_id: "123",
          status: "claimed",
          assignee_telegram_id: "999",
          created_at: new Date(),
          updated_at: new Date(),
        },
        messages: [
          {
            id: "55",
            ticket_id: "12",
            sender_telegram_id: "123",
            sender_role: "requester",
            body: "I need help with this order.",
            telegram_message_id: "8",
            created_at: new Date(),
          },
        ],
        events: [],
      }),
      reply,
    } as unknown as TicketService);
    bot.botInfo = {
      id: 999,
      is_bot: true,
      first_name: "Support",
      username: "support_bot",
    } as Bot["botInfo"];
    const messages: string[] = [];
    bot.api.config.use(async (previous, method, payload, signal) => {
      if (method === "sendMessage") {
        messages.push((payload as { text: string }).text);
        return {
          ok: true,
          result: {
            message_id: 1,
            date: 1,
            chat: { id: 999, type: "private", first_name: "Staff" },
          },
        } as never;
      }
      return previous(method, payload, signal);
    });

    const commandUpdate = (updateId: number, messageId: number, text: string) =>
      ({
        update_id: updateId,
        message: {
          message_id: messageId,
          date: 1,
          chat: { id: 999, type: "private", first_name: "Staff" },
          from: { id: 999, is_bot: false, first_name: "Staff" },
          text,
          entities: [
            {
              offset: 0,
              length: text.split(" ")[0]?.length ?? 0,
              type: "bot_command",
            },
          ],
        },
      }) as Update;

    await bot.handleUpdate(commandUpdate(1, 1, "/open 12"));
    await bot.handleUpdate(
      commandUpdate(2, 2, "/replyto 12 55 This answers your order question."),
    );

    expect(messages[0]).toContain(
      "Message #55 — Requester: I need help with this order.",
    );
    expect(reply).toHaveBeenCalledWith({
      ticketId: "12",
      staffId: "999",
      updateId: "2",
      body: "This answers your order question.",
      targetMessageId: "55",
    });
    expect(messages[1]).toContain("reply to message #55");
  });
});
