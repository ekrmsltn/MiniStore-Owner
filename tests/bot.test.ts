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
    const sentPayloads: Record<string, unknown>[] = [];
    bot.api.config.use(async (previous, method, payload, signal) => {
      if (method === "sendMessage") {
        const sentPayload = payload as Record<string, unknown>;
        sentPayloads.push(sentPayload);
        replies.push(sentPayload.text as string);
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
        from: {
          id: 123,
          is_bot: false,
          first_name: "Requester",
          username: "requester",
        },
        text: "I need help with my account.",
      },
    } as Update;
    await bot.handleUpdate(startUpdate);
    await bot.handleUpdate(update);

    expect(addRequesterMessage).toHaveBeenCalledOnce();
    expect(addRequesterMessage).toHaveBeenCalledWith(
      expect.objectContaining({ requesterUsername: "requester" }),
    );
    expect(replies).toEqual([
      "Hi! Send us a message and our support team will reply here. Please don't include passwords or payment details.",
      "Thanks! Your message is with our support team. We'll reply here.",
    ]);
    expect(
      (
        sentPayloads[0]?.reply_markup as {
          inline_keyboard: { text: string; callback_data: string }[][];
        }
      ).inline_keyboard,
    ).toEqual([
      [
        { text: "💬 Contact support", callback_data: "start:contact" },
        { text: "ℹ️ Help", callback_data: "start:help" },
      ],
    ]);
  });
});

describe("role-specific start menus", () => {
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

  function callbackUpdate(
    updateId: number,
    userId: number,
    data: string,
    username?: string,
  ): Update {
    return {
      update_id: updateId,
      callback_query: {
        id: `callback-${updateId}`,
        from: {
          id: userId,
          is_bot: false,
          first_name: "User",
          username,
        },
        chat_instance: "private-chat",
        data,
        message: {
          message_id: updateId,
          date: 1,
          chat: { id: userId, type: "private", first_name: "User" },
          from: { id: 999, is_bot: true, first_name: "Support" },
          text: "Start menu",
        },
      },
    } as Update;
  }

  it("routes requester contact and help buttons to short guidance", async () => {
    const bot = createSupportBot(config, {} as TicketService);
    bot.botInfo = {
      id: 999,
      is_bot: true,
      first_name: "Support",
      username: "support_bot",
    } as Bot["botInfo"];
    const sentTexts: string[] = [];
    bot.api.config.use(async (previous, method, payload, signal) => {
      if (method === "answerCallbackQuery") {
        return { ok: true, result: true } as never;
      }
      if (method === "sendMessage") {
        sentTexts.push((payload as { text: string }).text);
        return {
          ok: true,
          result: {
            message_id: 1,
            date: 1,
            chat: { id: 123, type: "private", first_name: "User" },
          },
        } as never;
      }
      return previous(method, payload, signal);
    });

    await bot.handleUpdate(callbackUpdate(1, 123, "start:contact"));
    await bot.handleUpdate(callbackUpdate(2, 123, "start:help"));

    expect(sentTexts).toEqual([
      "Send your message here and our support team will reply.",
      "Send us a message and our support team will reply here. Please don't include passwords or payment details.",
    ]);
  });

  it("shows staff inbox and commands buttons and routes both actions", async () => {
    const recordTelegramUsername = vi.fn().mockResolvedValue(undefined);
    const listInbox = vi.fn().mockResolvedValue([
      {
        id: "12",
        requester_telegram_id: "123",
        requester_username: "requester",
        status: "open",
        assignee_telegram_id: null,
        updated_at: new Date(),
      },
    ]);
    const bot = createSupportBot(config, {
      listInbox,
      recordTelegramUsername,
      replaceStaffTicketButtons: vi.fn().mockResolvedValue(undefined),
    } as unknown as TicketService);
    bot.botInfo = {
      id: 999,
      is_bot: true,
      first_name: "Support",
      username: "support_bot",
    } as Bot["botInfo"];
    const sentPayloads: Record<string, unknown>[] = [];
    bot.api.config.use(async (previous, method, payload, signal) => {
      if (method === "answerCallbackQuery") {
        return { ok: true, result: true } as never;
      }
      if (method === "sendMessage") {
        sentPayloads.push(payload as Record<string, unknown>);
        return {
          ok: true,
          result: {
            message_id: 1,
            date: 1,
            chat: { id: 999, type: "private", first_name: "User" },
          },
        } as never;
      }
      return previous(method, payload, signal);
    });

    await bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        date: 1,
        chat: { id: 999, type: "private", first_name: "Staff" },
        from: { id: 999, is_bot: false, first_name: "Staff" },
        text: "/start",
        entities: [{ offset: 0, length: 6, type: "bot_command" }],
      },
    } as Update);
    await bot.handleUpdate(callbackUpdate(2, 999, "start:commands", "casey"));
    await bot.handleUpdate(callbackUpdate(3, 999, "start:inbox", "casey"));

    expect(
      (
        sentPayloads[0]?.reply_markup as {
          inline_keyboard: { text: string; callback_data: string }[][];
        }
      ).inline_keyboard,
    ).toEqual([
      [
        { text: "📥 Open inbox", callback_data: "start:inbox" },
        { text: "❓ Commands", callback_data: "start:commands" },
      ],
    ]);
    expect(sentPayloads[1]?.text).toContain("/inbox [page]");
    expect(sentPayloads[1]?.text).toContain(
      "/replyto 12 55 I can help with that.",
    );
    expect(listInbox).toHaveBeenCalledWith(20, 0);
    expect(sentPayloads[2]?.text).toContain("#12");
    expect(sentPayloads[2]?.text).toContain("requester @requester (ID: 123)");
    expect(recordTelegramUsername).toHaveBeenCalledWith("999", "casey");
    expect(
      (
        sentPayloads[2]?.reply_markup as {
          inline_keyboard: { text: string; callback_data: string }[][];
        }
      ).inline_keyboard,
    ).toEqual([
      [
        { text: "Open #12", callback_data: "ticket:open:12:1" },
        { text: "Claim", callback_data: "ticket:claim:12:1" },
      ],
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
            sender_username: "requester",
            sender_role: "requester",
            body: "I need help with this order.",
            telegram_message_id: "8",
            created_at: new Date(),
          },
        ],
        events: [],
      }),
      replaceStaffTicketButtons: vi.fn().mockResolvedValue(undefined),
      reply,
    } as unknown as TicketService);
    bot.botInfo = {
      id: 999,
      is_bot: true,
      first_name: "Support",
      username: "support_bot",
    } as Bot["botInfo"];
    const messages: string[] = [];
    const sentPayloads: Record<string, unknown>[] = [];
    bot.api.config.use(async (previous, method, payload, signal) => {
      if (method === "sendMessage") {
        const sentPayload = payload as Record<string, unknown>;
        sentPayloads.push(sentPayload);
        messages.push(sentPayload.text as string);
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
      "Message #55 — Requester: @requester (ID: 123) — I need help with this order.",
    );
    expect(
      (
        sentPayloads[0]?.reply_markup as {
          inline_keyboard: { text: string; callback_data: string }[][];
        }
      ).inline_keyboard,
    ).toContainEqual([
      { text: "↩️ Reply to #55", callback_data: "ticket:reply:12:55" },
    ]);
    expect(reply).toHaveBeenCalledWith({
      ticketId: "12",
      staffId: "999",
      updateId: "2",
      body: "This answers your order question.",
      targetMessageId: "55",
    });
    expect(messages[1]).toContain("reply to message #55");
  });

  it("shows the ticket, message, and exact reply command when a message button is tapped", async () => {
    const config = {
      botToken: "123:test-token",
      databaseUrl: "postgres://localhost/support",
      databaseSsl: true,
      ownerId: "999",
      staffIds: ["999", "998"],
      port: 3000,
      requesterRateLimit: 5,
      requesterRateWindowSeconds: 300,
      ticketRetentionDays: 180,
    } satisfies Config;
    const getTicket = vi.fn().mockResolvedValue({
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
          sender_username: "requester",
          sender_role: "requester",
          body: "I need help with this order.",
          telegram_message_id: "8",
          created_at: new Date(),
        },
      ],
      events: [],
    });
    const bot = createSupportBot(config, {
      getTicket,
      replaceStaffTicketButtons: vi.fn().mockResolvedValue(undefined),
    } as unknown as TicketService);
    bot.botInfo = {
      id: 999,
      is_bot: true,
      first_name: "Support",
      username: "support_bot",
    } as Bot["botInfo"];
    const sentTexts: string[] = [];
    const callbackAnswers: Record<string, unknown>[] = [];
    bot.api.config.use(async (previous, method, payload, signal) => {
      if (method === "answerCallbackQuery") {
        callbackAnswers.push(payload as Record<string, unknown>);
        return { ok: true, result: true } as never;
      }
      if (method === "sendMessage") {
        sentTexts.push((payload as { text: string }).text);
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

    const replyButtonUpdate = (updateId: number, userId: number) =>
      ({
        update_id: updateId,
        callback_query: {
          id: `reply-callback-${updateId}`,
          from: { id: userId, is_bot: false, first_name: "Staff" },
          chat_instance: "private-chat",
          data: "ticket:reply:12:55",
          message: {
            message_id: 10,
            date: 1,
            chat: { id: userId, type: "private", first_name: "Staff" },
            from: { id: 999, is_bot: true, first_name: "Support" },
            text: "Ticket #12",
          },
        },
      }) as Update;

    await bot.handleUpdate(replyButtonUpdate(3, 999));

    expect(getTicket).toHaveBeenCalledWith("12");
    expect(sentTexts[0]).toContain("Ticket ID: #12");
    expect(sentTexts[0]).toContain("Message ID: #55");
    expect(sentTexts[0]).toContain("Requester: @requester (ID: 123)");
    expect(sentTexts[0]).toContain("I need help with this order.");
    expect(sentTexts[0]).toContain("/replyto 12 55 Your reply here");

    await bot.handleUpdate(replyButtonUpdate(4, 998));

    expect(getTicket).toHaveBeenCalledTimes(2);
    expect(sentTexts).toHaveLength(1);
    expect(callbackAnswers[1]?.text).toBe(
      "Only the assigned supporter can reply to this ticket.",
    );
  });
});

describe("visual ticket controls", () => {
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

  const ticketDetails = {
    ticket: {
      id: "12",
      requester_telegram_id: "123",
      requester_username: "requester",
      status: "claimed" as const,
      assignee_telegram_id: "999",
      assignee_username: "casey",
      created_at: new Date(),
      updated_at: new Date(),
    },
    messages: [],
    events: [],
  };

  it("shows open and claim buttons for an unclaimed inbox ticket", async () => {
    const bot = createSupportBot(config, {
      listInbox: vi.fn().mockResolvedValue([
        {
          id: "12",
          requester_telegram_id: "123",
          status: "open",
          assignee_telegram_id: null,
          updated_at: new Date(),
        },
      ]),
      replaceStaffTicketButtons: vi.fn().mockResolvedValue(undefined),
    } as unknown as TicketService);
    bot.botInfo = {
      id: 999,
      is_bot: true,
      first_name: "Support",
      username: "support_bot",
    } as Bot["botInfo"];
    let sentPayload: Record<string, unknown> | undefined;
    bot.api.config.use(async (previous, method, payload, signal) => {
      if (method === "sendMessage") {
        sentPayload = payload as Record<string, unknown>;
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

    await bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        date: 1,
        chat: { id: 999, type: "private", first_name: "Staff" },
        from: { id: 999, is_bot: false, first_name: "Staff" },
        text: "/inbox",
        entities: [{ offset: 0, length: 6, type: "bot_command" }],
      },
    } as Update);

    const markup = sentPayload?.reply_markup as {
      inline_keyboard: { text: string; callback_data: string }[][];
    };
    expect(markup.inline_keyboard).toEqual([
      [
        { text: "Open #12", callback_data: "ticket:open:12:1" },
        { text: "Claim", callback_data: "ticket:claim:12:1" },
      ],
    ]);
  });

  it("opens a ticket with assignee-only resolve and inbox buttons", async () => {
    const getTicket = vi.fn().mockResolvedValue(ticketDetails);
    const bot = createSupportBot(config, {
      getTicket,
      replaceStaffTicketButtons: vi.fn().mockResolvedValue(undefined),
    } as unknown as TicketService);
    bot.botInfo = {
      id: 999,
      is_bot: true,
      first_name: "Support",
      username: "support_bot",
    } as Bot["botInfo"];
    let editedPayload: Record<string, unknown> | undefined;
    bot.api.config.use(async (previous, method, payload, signal) => {
      if (method === "answerCallbackQuery") {
        return { ok: true, result: true } as never;
      }
      if (method === "editMessageText") {
        editedPayload = payload as Record<string, unknown>;
        return {
          ok: true,
          result: {
            message_id: 10,
            date: 1,
            chat: { id: 999, type: "private", first_name: "Staff" },
            text: "Ticket #12",
          },
        } as never;
      }
      return previous(method, payload, signal);
    });

    await bot.handleUpdate({
      update_id: 2,
      callback_query: {
        id: "callback-1",
        from: { id: 999, is_bot: false, first_name: "Staff" },
        chat_instance: "private-chat",
        data: "ticket:open:12:1",
        message: {
          message_id: 10,
          date: 1,
          chat: { id: 999, type: "private", first_name: "Staff" },
          from: { id: 999, is_bot: true, first_name: "Support" },
          text: "Inbox",
        },
      },
    } as Update);

    expect(getTicket).toHaveBeenCalledWith("12");
    expect(editedPayload?.text).toContain(
      "Ticket #12 — being handled by a supporter",
    );
    expect(editedPayload?.text).toContain("Requester: @requester (ID: 123)");
    expect(editedPayload?.text).toContain("Assignee: @casey (ID: 999)");
    const markup = editedPayload?.reply_markup as {
      inline_keyboard: { text: string; callback_data: string }[][];
    };
    expect(markup.inline_keyboard).toEqual([
      [{ text: "Resolve ticket", callback_data: "ticket:resolve:12:1" }],
      [{ text: "← Back to inbox", callback_data: "ticket:inbox:1" }],
    ]);
  });

  it("routes claim and resolve buttons through ticket authorization", async () => {
    const resolve = vi.fn().mockResolvedValue({ result: "resolved" });
    const getTicket = vi
      .fn()
      .mockResolvedValueOnce(ticketDetails)
      .mockResolvedValueOnce({
        ...ticketDetails,
        ticket: { ...ticketDetails.ticket, status: "resolved" },
      });
    const claim = vi.fn().mockResolvedValue({ result: "claimed" });
    const bot = createSupportBot(config, {
      claim,
      getStaffNotificationMessages: vi.fn().mockResolvedValue([]),
      getTicket,
      replaceStaffTicketButtons: vi.fn().mockResolvedValue(undefined),
      resolve,
    } as unknown as TicketService);
    bot.botInfo = {
      id: 999,
      is_bot: true,
      first_name: "Support",
      username: "support_bot",
    } as Bot["botInfo"];
    const edits: Record<string, unknown>[] = [];
    bot.api.config.use(async (previous, method, payload, signal) => {
      if (method === "answerCallbackQuery") {
        return { ok: true, result: true } as never;
      }
      if (method === "editMessageText") {
        edits.push(payload as Record<string, unknown>);
        return {
          ok: true,
          result: {
            message_id: 10,
            date: 1,
            chat: { id: 999, type: "private", first_name: "Staff" },
            text: "Ticket #12",
          },
        } as never;
      }
      return previous(method, payload, signal);
    });

    const callbackUpdate = (updateId: number, data: string) =>
      ({
        update_id: updateId,
        callback_query: {
          id: `callback-${updateId}`,
          from: { id: 999, is_bot: false, first_name: "Staff" },
          chat_instance: "private-chat",
          data,
          message: {
            message_id: 10,
            date: 1,
            chat: { id: 999, type: "private", first_name: "Staff" },
            from: { id: 999, is_bot: true, first_name: "Support" },
            text: "Ticket #12",
          },
        },
      }) as Update;

    await bot.handleUpdate(callbackUpdate(3, "ticket:claim:12:1"));
    await bot.handleUpdate(callbackUpdate(4, "ticket:resolve:12:1"));

    expect(claim).toHaveBeenCalledWith("12", "999");
    expect(resolve).toHaveBeenCalledWith("12", "999");
    expect(edits).toHaveLength(2);
    expect(edits[1]?.text).toContain("Ticket #12 — resolved");
    const markup = edits[1]?.reply_markup as {
      inline_keyboard: { text: string; callback_data: string }[][];
    };
    expect(markup.inline_keyboard).toEqual([
      [{ text: "← Back to inbox", callback_data: "ticket:inbox:1" }],
    ]);
  });

  it("updates every staff notification button with the claimer username and ID", async () => {
    const claim = vi.fn().mockResolvedValue({ result: "claimed" });
    const notificationMessages = [
      {
        recipient_telegram_id: "999",
        telegram_message_id: "101",
        inline_keyboard: [
          [{ text: "Claim ticket", callback_data: "claim:12" }],
        ],
      },
      {
        recipient_telegram_id: "998",
        telegram_message_id: "202",
        inline_keyboard: [
          [
            { text: "Open #12", callback_data: "ticket:open:12:1" },
            { text: "Claim", callback_data: "ticket:claim:12:1" },
          ],
          [{ text: "Open #13", callback_data: "ticket:open:13:1" }],
        ],
      },
    ];
    const getStaffNotificationMessages = vi
      .fn()
      .mockResolvedValue(notificationMessages);
    const bot = createSupportBot(config, {
      claim,
      getStaffNotificationMessages,
      updateStaffTicketButtonMarkup: vi.fn(),
    } as unknown as TicketService);
    bot.botInfo = {
      id: 999,
      is_bot: true,
      first_name: "Support",
      username: "support_bot",
    } as Bot["botInfo"];
    const editedMarkups: Record<string, unknown>[] = [];
    bot.api.config.use(async (previous, method, payload, signal) => {
      if (method === "answerCallbackQuery") {
        return { ok: true, result: true } as never;
      }
      if (method === "editMessageReplyMarkup") {
        editedMarkups.push(payload as Record<string, unknown>);
        return { ok: true, result: true } as never;
      }
      if (method === "sendMessage") {
        return {
          ok: true,
          result: {
            message_id: 303,
            date: 1,
            chat: { id: 999, type: "private", first_name: "Staff" },
          },
        } as never;
      }
      return previous(method, payload, signal);
    });

    await bot.handleUpdate({
      update_id: 5,
      callback_query: {
        id: "claim-callback",
        from: {
          id: 999,
          is_bot: false,
          first_name: "Casey",
          username: "casey",
        },
        chat_instance: "private-chat",
        data: "claim:12",
        message: {
          message_id: 101,
          date: 1,
          chat: { id: 999, type: "private", first_name: "Casey" },
          from: { id: 999, is_bot: true, first_name: "Support" },
          text: "New ticket",
        },
      },
    } as Update);

    expect(getStaffNotificationMessages).toHaveBeenCalledWith("12");
    expect(editedMarkups).toHaveLength(2);
    expect(editedMarkups[0]?.chat_id).toBe("999");
    expect(editedMarkups[0]?.message_id).toBe(101);
    expect(
      (
        editedMarkups[0]?.reply_markup as {
          inline_keyboard: { text: string; callback_data: string }[][];
        }
      ).inline_keyboard,
    ).toEqual([
      [{ text: "✅ @casey (ID: 999)", callback_data: "claim:status:12" }],
    ]);
    expect(editedMarkups[1]?.chat_id).toBe("998");
    expect(editedMarkups[1]?.message_id).toBe(202);
    expect(
      (
        editedMarkups[1]?.reply_markup as {
          inline_keyboard: { text: string; callback_data: string }[][];
        }
      ).inline_keyboard,
    ).toEqual([
      [
        { text: "Open #12", callback_data: "ticket:open:12:1" },
        { text: "✅ @casey (ID: 999)", callback_data: "claim:status:12" },
      ],
      [{ text: "Open #13", callback_data: "ticket:open:13:1" }],
    ]);
  });

  it("updates staff notification buttons when a ticket is claimed by command", async () => {
    const getStaffNotificationMessages = vi.fn().mockResolvedValue([
      {
        recipient_telegram_id: "998",
        telegram_message_id: "202",
        inline_keyboard: [
          [{ text: "Claim ticket", callback_data: "claim:12" }],
        ],
      },
    ]);
    const bot = createSupportBot(config, {
      claim: vi.fn().mockResolvedValue({ result: "claimed" }),
      getStaffNotificationMessages,
      updateStaffTicketButtonMarkup: vi.fn(),
    } as unknown as TicketService);
    bot.botInfo = {
      id: 999,
      is_bot: true,
      first_name: "Support",
      username: "support_bot",
    } as Bot["botInfo"];
    const edits: Record<string, unknown>[] = [];
    bot.api.config.use(async (previous, method, payload, signal) => {
      if (method === "editMessageReplyMarkup") {
        edits.push(payload as Record<string, unknown>);
        return { ok: true, result: true } as never;
      }
      if (method === "sendMessage") {
        return {
          ok: true,
          result: {
            message_id: 303,
            date: 1,
            chat: { id: 999, type: "private", first_name: "Casey" },
          },
        } as never;
      }
      return previous(method, payload, signal);
    });

    await bot.handleUpdate({
      update_id: 6,
      message: {
        message_id: 80,
        date: 1,
        chat: { id: 999, type: "private", first_name: "Casey" },
        from: {
          id: 999,
          is_bot: false,
          first_name: "Casey",
          username: "casey",
        },
        text: "/claim 12",
        entities: [{ offset: 0, length: 6, type: "bot_command" }],
      },
    } as Update);

    expect(getStaffNotificationMessages).toHaveBeenCalledWith("12");
    expect(edits).toHaveLength(1);
    expect(edits[0]?.reply_markup).toMatchObject({
      inline_keyboard: [
        [{ text: "✅ @casey (ID: 999)", callback_data: "claim:status:12" }],
      ],
    });
  });
});
