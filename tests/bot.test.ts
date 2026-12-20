import { Bot } from "grammy";
import type { Update } from "grammy/types";
import { describe, expect, it, vi } from "vitest";
import type { Config } from "../src/config.js";
import { createSupportBot } from "../src/bot.js";
import type { TicketService } from "../src/tickets.js";

describe("requester privacy notice", () => {
  it("discloses AI processing and retention on an ordinary first text message", async () => {
    const config = {
      botToken: "123:test-token",
      databaseUrl: "postgres://localhost/support",
      databaseSsl: true,
      ownerId: "999",
      staffIds: ["999"],
      ai: {
        baseUrl: "https://ai.example/v1",
        apiKey: "test-key",
        model: "test-model",
      },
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
    await bot.handleUpdate(update);

    expect(addRequesterMessage).toHaveBeenCalledOnce();
    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain("external AI provider");
    expect(replies[0]).toContain(
      "Unresolved tickets are retained until resolved",
    );
    expect(replies[0]).toContain(
      "resolved tickets are normally deleted after 180 days",
    );
    expect(replies[0]).toContain(
      "Requester moderation events are deleted after 180 days",
    );
    expect(replies[0]).toContain(
      "an active block record remains until removed",
    );
    expect(replies[0]).toContain("pending delivery may delay deletion");
    expect(replies[0]).toContain("Backups may retain deleted records longer");
    expect(replies[0]).toContain("AI never replies automatically");
  });
});
