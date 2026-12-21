import { Bot, InlineKeyboard, type Context } from "grammy";
import type { Config } from "./config.js";
import {
  formatTicketStatus,
  isStaff,
  MAX_REPLY_LENGTH,
  MAX_REQUEST_LENGTH,
  parseInboxPage,
  parseReply,
  parseReplyTo,
  parseTicketId,
  parseTelegramUserId,
} from "./domain.js";
import type { QueueItem, TicketDetails, TicketService } from "./tickets.js";

const STAFF_HELP =
  "Support commands:\n/inbox [page] — list active tickets\n/open <id> — view messages and activity\n/claim <id> — claim an unassigned ticket\n/handover <id> <staff_telegram_id> — transfer a ticket to another supporter\n/reply <id> <message> — send a requester-facing reply\n/replyto <ticket_id> <message_id> <message> — reply to a specific requester message shown by /open\nExample: /replyto 12 55 I can help with that.\n/resolve <id> — resolve your assigned ticket";
const REQUESTER_HELP =
  "Send us a message and our support team will reply here. Please don't include passwords or payment details.";

function staffHelp(config: Config, userId: string): string {
  const ownerCommands =
    userId === config.ownerId
      ? "\nOwner-only moderation:\n/block <requester_telegram_id>\n/unblock <requester_telegram_id>"
      : "";
  return `${STAFF_HELP}${ownerCommands}`;
}

function formatReplyToPrompt(
  ticketId: string,
  message: TicketDetails["messages"][number],
): string {
  return [
    "Reply to this requester message:",
    `Ticket ID: #${ticketId}`,
    `Message ID: #${message.id}`,
    `Requester: ${formatTelegramIdentity(message.sender_telegram_id, message.sender_username)}`,
    `Message: ${message.body}`,
    "",
    "Send this command, replacing the example reply:",
    `/replyto ${ticketId} ${message.id} Your reply here`,
  ].join("\n");
}

function isPrivate(ctx: Context): boolean {
  return ctx.chat?.type === "private";
}

function commandArguments(ctx: Context): string {
  const text = ctx.message?.text ?? "";
  const separator = text.indexOf(" ");
  return separator < 0 ? "" : text.slice(separator + 1).trim();
}

async function staffIdOrReply(
  ctx: Context,
  config: Config,
  tickets: TicketService,
): Promise<string | null> {
  if (!isPrivate(ctx)) return null;
  const userId = ctx.from?.id.toString();
  if (!userId || !isStaff(userId, config.staffIds)) {
    await ctx.reply("That command is available to the support team only.");
    return null;
  }
  await rememberTelegramUsername(tickets, ctx.from!);
  return userId;
}

function formatTelegramIdentity(
  telegramId: string | null,
  username: string | null | undefined,
): string {
  if (!telegramId) return "unassigned";
  const cleanUsername = username?.trim().replace(/^@/, "");
  return cleanUsername
    ? `@${cleanUsername} (ID: ${telegramId})`
    : `ID: ${telegramId}`;
}

async function rememberTelegramUsername(
  tickets: TicketService,
  user: { id: number; username?: string },
): Promise<void> {
  if (typeof tickets.recordTelegramUsername !== "function") return;
  try {
    await tickets.recordTelegramUsername(user.id.toString(), user.username);
  } catch (error) {
    console.error("Telegram username could not be saved", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }
}

async function getTelegramIdentity(
  tickets: TicketService,
  telegramId: string,
): Promise<string> {
  if (typeof tickets.getTelegramUsername !== "function") {
    return formatTelegramIdentity(telegramId, null);
  }
  try {
    return formatTelegramIdentity(
      telegramId,
      await tickets.getTelegramUsername(telegramId),
    );
  } catch (error) {
    console.error("Telegram username could not be loaded", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return formatTelegramIdentity(telegramId, null);
  }
}

function statusLabel(item: QueueItem): string {
  return formatTicketStatus(item.status);
}

function formatQueue(items: QueueItem[], page: number): string {
  if (items.length === 0) {
    return page === 1
      ? "There are no active support tickets."
      : `No tickets found on page ${page}.`;
  }
  const lines = items.map((item) => {
    const assigned = item.assignee_telegram_id
      ? `assigned to ${formatTelegramIdentity(item.assignee_telegram_id, item.assignee_username)}`
      : "unclaimed";
    return `#${item.id} — ${statusLabel(item)}; ${assigned}; requester ${formatTelegramIdentity(item.requester_telegram_id, item.requester_username)}`;
  });
  return `Active tickets (page ${page}; oldest first):\n${lines.join("\n")}\n\nChoose a ticket below:`;
}

function queueKeyboard(items: QueueItem[], page: number): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  items.forEach((item, index) => {
    keyboard.text(`Open #${item.id}`, `ticket:open:${item.id}:${page}`);
    if (item.status === "open" && !item.assignee_telegram_id) {
      keyboard.text("Claim", `ticket:claim:${item.id}:${page}`);
    }
    if (index < items.length - 1) keyboard.row();
  });
  if (items.length > 0 && (page > 1 || items.length === 20)) keyboard.row();
  if (page > 1) keyboard.text("← Previous", `ticket:inbox:${page - 1}`);
  if (items.length === 20) {
    keyboard.text("Next →", `ticket:inbox:${page + 1}`);
  }
  return keyboard;
}

function claimableQueueTicketIds(items: readonly QueueItem[]): string[] {
  return items
    .filter((item) => item.status === "open" && !item.assignee_telegram_id)
    .map((item) => item.id);
}

function claimableTicketId(details: TicketDetails): string[] {
  return details.ticket.status === "open" &&
    !details.ticket.assignee_telegram_id
    ? [details.ticket.id]
    : [];
}

async function replaceTrackedTicketButtons(
  tickets: TicketService,
  recipientId: string,
  telegramMessageId: string,
  ticketIds: readonly string[],
  keyboard: InlineKeyboard,
): Promise<void> {
  try {
    await tickets.replaceStaffTicketButtons(
      recipientId,
      telegramMessageId,
      ticketIds,
      keyboard.inline_keyboard,
    );
  } catch (error) {
    console.error("Staff ticket buttons could not be tracked", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }
}

function ticketKeyboard(
  details: TicketDetails,
  page: number,
  staffId: string,
): InlineKeyboard {
  const { ticket } = details;
  const keyboard = new InlineKeyboard();
  let hasTicketAction = false;
  if (ticket.status === "open" && !ticket.assignee_telegram_id) {
    keyboard.text("Claim ticket", `ticket:claim:${ticket.id}:${page}`);
    hasTicketAction = true;
  }
  if (ticket.status !== "resolved" && ticket.assignee_telegram_id === staffId) {
    keyboard.text("Resolve ticket", `ticket:resolve:${ticket.id}:${page}`);
    hasTicketAction = true;
  }
  if (hasTicketAction) keyboard.row();
  if (ticket.status !== "resolved" && ticket.assignee_telegram_id === staffId) {
    for (const message of details.messages) {
      if (message.sender_role === "requester" && message.telegram_message_id) {
        keyboard
          .text(
            `↩️ Reply to #${message.id}`,
            `ticket:reply:${ticket.id}:${message.id}`,
          )
          .row();
      }
    }
  }
  keyboard.text("← Back to inbox", `ticket:inbox:${page}`);
  return keyboard;
}

function requesterStartKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text("💬 Contact support", "start:contact")
    .text("ℹ️ Help", "start:help");
}

function staffStartKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text("📥 Open inbox", "start:inbox")
    .text("❓ Commands", "start:commands");
}

function claimedButtonText(claimer: NonNullable<Context["from"]>): string {
  const username = claimer.username
    ? `@${claimer.username}`
    : claimer.first_name.slice(0, 32);
  return `✅ ${username} (ID: ${claimer.id})`;
}

function claimedTicketKeyboard(
  inlineKeyboard: unknown,
  ticketId: string,
  claimer: NonNullable<Context["from"]>,
): InlineKeyboard["inline_keyboard"] | null {
  if (!Array.isArray(inlineKeyboard)) return null;
  let changed = false;
  const updatedKeyboard = (
    inlineKeyboard as InlineKeyboard["inline_keyboard"]
  ).map((row) =>
    row.map((button) => {
      const callbackData =
        "callback_data" in button ? button.callback_data : undefined;
      if (
        callbackData !== `claim:${ticketId}` &&
        callbackData !== `claim:status:${ticketId}` &&
        !callbackData?.startsWith(`ticket:claim:${ticketId}:`)
      ) {
        return button;
      }
      changed = true;
      return {
        ...button,
        text: claimedButtonText(claimer),
        callback_data: `claim:status:${ticketId}`,
      } as typeof button;
    }),
  );
  return changed ? updatedKeyboard : null;
}

async function updateClaimNotificationButtons(
  ctx: Context,
  tickets: TicketService,
  ticketId: string,
  includeCurrentNotification: boolean,
): Promise<void> {
  try {
    const notifications = await tickets.getStaffNotificationMessages(ticketId);
    if (includeCurrentNotification && ctx.callbackQuery?.message) {
      const currentRecipientId = ctx.callbackQuery.message.chat.id.toString();
      const currentMessageId = ctx.callbackQuery.message.message_id.toString();
      if (
        !notifications.some(
          (notification) =>
            notification.recipient_telegram_id === currentRecipientId &&
            notification.telegram_message_id === currentMessageId,
        )
      ) {
        notifications.push({
          recipient_telegram_id: currentRecipientId,
          telegram_message_id: currentMessageId,
          inline_keyboard: [
            [{ text: "Claim ticket", callback_data: `claim:${ticketId}` }],
          ],
        });
      }
    }
    const uniqueNotifications = new Map(
      notifications.map((notification) => [
        `${notification.recipient_telegram_id}:${notification.telegram_message_id}`,
        notification,
      ]),
    );
    const updates = await Promise.allSettled(
      [...uniqueNotifications.values()].map(async (notification) => {
        const inlineKeyboard = claimedTicketKeyboard(
          notification.inline_keyboard,
          ticketId,
          ctx.from!,
        );
        if (!inlineKeyboard) return;
        await ctx.api.editMessageReplyMarkup(
          notification.recipient_telegram_id,
          Number(notification.telegram_message_id),
          { reply_markup: { inline_keyboard: inlineKeyboard } },
        );
        await tickets.updateStaffTicketButtonMarkup(
          notification.recipient_telegram_id,
          notification.telegram_message_id,
          inlineKeyboard,
        );
      }),
    );
    const failures = updates.flatMap((update) =>
      update.status === "rejected"
        ? [
            update.reason instanceof Error
              ? update.reason.message.slice(0, 200)
              : "Unknown error",
          ]
        : [],
    );
    if (failures.length > 0) {
      console.error("Some claimed ticket notifications could not be updated", {
        ticketId,
        failures,
      });
    }
  } catch (error) {
    console.error("Claim notification buttons could not be updated", {
      ticketId,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }
}

function formatTicket(details: TicketDetails): string {
  const { ticket, messages } = details;
  const header = [
    `Ticket #${ticket.id} — ${formatTicketStatus(ticket.status)}`,
    `Requester: ${formatTelegramIdentity(ticket.requester_telegram_id, ticket.requester_username)}`,
    `Assignee: ${formatTelegramIdentity(ticket.assignee_telegram_id, ticket.assignee_username)}`,
  ].join("\n");
  const content = messages.map((message) => {
    const sender = message.sender_role === "staff" ? "Support" : "Requester";
    const senderIdentity = formatTelegramIdentity(
      message.sender_telegram_id,
      message.sender_username,
    );
    const body =
      message.body.length > 500
        ? `${message.body.slice(0, 500)}…`
        : message.body;
    return `Message #${message.id} — ${sender}: ${senderIdentity} — ${body}`;
  });
  let output = header;
  if (details.events.length > 0) {
    const activity = details.events.map((event) => {
      switch (event.event_type) {
        case "claimed":
          return `Claimed by ${formatTelegramIdentity(event.actor_telegram_id, event.actor_username)}`;
        case "handed_over":
          return `Transferred by ${formatTelegramIdentity(event.actor_telegram_id, event.actor_username)}: ${formatTelegramIdentity(event.from_assignee_telegram_id, event.from_assignee_username)} → ${formatTelegramIdentity(event.to_assignee_telegram_id, event.to_assignee_username)}`;
        case "reply_queued":
          return `Reply queued by ${formatTelegramIdentity(event.actor_telegram_id, event.actor_username)}`;
        case "resolved":
          return `Resolved by ${formatTelegramIdentity(event.actor_telegram_id, event.actor_username)}`;
      }
    });
    output += `\n\nRecent staff activity:\n${activity.join("\n")}`;
  }
  output += "\n\nRecent messages:";
  for (const line of content) {
    const next = `${output}\n\n${line}`;
    if (next.length > 3900) {
      output += "\n\nOlder or longer messages omitted from this view.";
      break;
    }
    output = next;
  }
  return output;
}

export function createSupportBot(config: Config, tickets: TicketService): Bot {
  const bot = new Bot(config.botToken);

  bot.command("start", async (ctx) => {
    if (!isPrivate(ctx)) return;
    const userId = ctx.from?.id.toString();
    if (!userId) return;
    if (isStaff(userId, config.staffIds)) {
      await rememberTelegramUsername(tickets, ctx.from!);
      await ctx.reply("Support inbox ready.", {
        reply_markup: staffStartKeyboard(),
      });
      return;
    }
    await ctx.reply(`Hi! ${REQUESTER_HELP}`, {
      reply_markup: requesterStartKeyboard(),
    });
  });

  bot.command("help", async (ctx) => {
    if (!isPrivate(ctx)) return;
    const userId = ctx.from?.id.toString();
    if (!userId) return;
    if (isStaff(userId, config.staffIds)) {
      await rememberTelegramUsername(tickets, ctx.from!);
    }
    await ctx.reply(
      isStaff(userId, config.staffIds)
        ? staffHelp(config, userId)
        : REQUESTER_HELP,
    );
  });

  bot.command("inbox", async (ctx) => {
    const staffId = await staffIdOrReply(ctx, config, tickets);
    if (!staffId) return;
    const page = parseInboxPage(commandArguments(ctx));
    if (!page) {
      await ctx.reply("Usage: /inbox [page_number]");
      return;
    }
    const items = await tickets.listInbox(20, (page - 1) * 20);
    const keyboard = queueKeyboard(items, page);
    const message = await ctx.reply(
      formatQueue(items, page),
      items.length > 0 || page > 1 ? { reply_markup: keyboard } : {},
    );
    await replaceTrackedTicketButtons(
      tickets,
      message.chat.id.toString(),
      message.message_id.toString(),
      claimableQueueTicketIds(items),
      keyboard,
    );
  });

  bot.command("open", async (ctx) => {
    if (!(await staffIdOrReply(ctx, config, tickets))) return;
    const ticketId = parseTicketId(commandArguments(ctx));
    if (!ticketId) {
      await ctx.reply("Usage: /open <ticket_id>");
      return;
    }
    const details = await tickets.getTicket(ticketId);
    const keyboard = details
      ? ticketKeyboard(details, 1, ctx.from!.id.toString())
      : new InlineKeyboard();
    const message = await ctx.reply(
      details ? formatTicket(details) : `Ticket #${ticketId} was not found.`,
      details ? { reply_markup: keyboard } : {},
    );
    await replaceTrackedTicketButtons(
      tickets,
      message.chat.id.toString(),
      message.message_id.toString(),
      details ? claimableTicketId(details) : [],
      keyboard,
    );
  });

  bot.command("claim", async (ctx) => {
    const staffId = await staffIdOrReply(ctx, config, tickets);
    if (!staffId) return;
    const ticketId = parseTicketId(commandArguments(ctx));
    if (!ticketId) {
      await ctx.reply("Usage: /claim <ticket_id>");
      return;
    }
    const result = await tickets.claim(ticketId, staffId);
    if (result.result === "claimed" || result.result === "already_mine") {
      await updateClaimNotificationButtons(ctx, tickets, ticketId, false);
    }
    const response = {
      claimed: `You claimed ticket #${ticketId}.`,
      already_mine: `Ticket #${ticketId} is already assigned to you.`,
      claimed_by_other: `Ticket #${ticketId} has already been claimed by another supporter.`,
      resolved: `Ticket #${ticketId} is already resolved.`,
      not_found: `Ticket #${ticketId} was not found.`,
    }[result.result];
    await ctx.reply(response);
  });

  bot.command("reply", async (ctx) => {
    const staffId = await staffIdOrReply(ctx, config, tickets);
    if (!staffId) return;
    const reply = parseReply(commandArguments(ctx));
    if (!reply) {
      await ctx.reply(
        `Usage: /reply <ticket_id> <message> (message limit ${MAX_REPLY_LENGTH} characters)`,
      );
      return;
    }
    const result = await tickets.reply({
      ticketId: reply.ticketId,
      staffId,
      updateId: ctx.update.update_id.toString(),
      body: reply.body,
    });
    const response =
      {
        queued: `Your reply for ticket #${reply.ticketId} is queued for delivery.`,
        duplicate: "This Telegram update was already processed.",
        not_found: `Ticket #${reply.ticketId} was not found.`,
        resolved: `Ticket #${reply.ticketId} is already resolved.`,
        not_assigned: `Only the current assignee can reply to ticket #${reply.ticketId}. Claim it first if it is unassigned.`,
        message_not_found: "The selected message was not found in this ticket.",
        message_unavailable:
          "The selected message cannot be quoted in Telegram.",
      }[result.result] ?? "Unable to queue this reply.";
    await ctx.reply(response);
  });

  bot.command("replyto", async (ctx) => {
    const staffId = await staffIdOrReply(ctx, config, tickets);
    if (!staffId) return;
    const reply = parseReplyTo(commandArguments(ctx));
    if (!reply) {
      await ctx.reply(
        `Usage: /replyto <ticket_id> <message_id> <message>\nExample: /replyto 12 55 I can help with that. Replace 12 with the ticket number and 55 with the requester message number shown by /open. Message limit: ${MAX_REPLY_LENGTH} characters.`,
      );
      return;
    }
    const result = await tickets.reply({
      ticketId: reply.ticketId,
      staffId,
      updateId: ctx.update.update_id.toString(),
      body: reply.body,
      targetMessageId: reply.messageId,
    });
    const response = {
      queued: `Your reply to message #${reply.messageId} in ticket #${reply.ticketId} is queued for delivery.`,
      duplicate: "This Telegram update was already processed.",
      not_found: `Ticket #${reply.ticketId} was not found.`,
      resolved: `Ticket #${reply.ticketId} is already resolved.`,
      not_assigned: `Only the current assignee can reply to ticket #${reply.ticketId}. Claim it first if it is unassigned.`,
      message_not_found: `Message #${reply.messageId} was not found in ticket #${reply.ticketId}.`,
      message_unavailable: `Message #${reply.messageId} cannot be quoted. Use /reply ${reply.ticketId} to send a regular reply.`,
    }[result.result];
    await ctx.reply(response);
  });

  bot.command("resolve", async (ctx) => {
    const staffId = await staffIdOrReply(ctx, config, tickets);
    if (!staffId) return;
    const ticketId = parseTicketId(commandArguments(ctx));
    if (!ticketId) {
      await ctx.reply("Usage: /resolve <ticket_id>");
      return;
    }
    const result = await tickets.resolve(ticketId, staffId);
    const response = {
      resolved: `Ticket #${ticketId} is resolved.`,
      already_resolved: `Ticket #${ticketId} is already resolved.`,
      not_found: `Ticket #${ticketId} was not found.`,
      not_assigned: `Only the current assignee can resolve ticket #${ticketId}.`,
    }[result.result];
    await ctx.reply(response);
  });

  bot.command("handover", async (ctx) => {
    const staffId = await staffIdOrReply(ctx, config, tickets);
    if (!staffId) return;
    const args = commandArguments(ctx).split(/\s+/);
    const [rawTicketId, rawTargetId] = args;
    const ticketId = rawTicketId ? parseTicketId(rawTicketId) : null;
    const targetStaffId = rawTargetId ? parseTelegramUserId(rawTargetId) : null;
    if (!ticketId || !targetStaffId || args.length !== 2) {
      await ctx.reply("Usage: /handover <ticket_id> <staff_telegram_id>");
      return;
    }
    const result = await tickets.handover({
      ticketId,
      staffId,
      targetStaffId,
      ownerId: config.ownerId,
      staffIds: config.staffIds,
    });
    const targetIdentity = await getTelegramIdentity(tickets, targetStaffId);
    const response = {
      handed_over: `Ticket #${ticketId} was handed over to ${targetIdentity}, who was notified.`,
      already_assigned: `Ticket #${ticketId} is already assigned to ${targetIdentity}.`,
      not_found: `Ticket #${ticketId} was not found.`,
      resolved: `Ticket #${ticketId} is already resolved.`,
      not_authorized: `Only the current assignee or owner can hand over ticket #${ticketId}.`,
      not_staff: "The target ID is not in the configured support team.",
      invalid_target: "Choose a different configured staff member.",
    }[result.result];
    await ctx.reply(response);
  });

  for (const [command, blocked] of [
    ["block", true],
    ["unblock", false],
  ] as const) {
    bot.command(command, async (ctx) => {
      const staffId = await staffIdOrReply(ctx, config, tickets);
      if (!staffId) return;
      if (staffId !== config.ownerId) {
        await ctx.reply(
          "Only the configured owner can manage blocked requesters.",
        );
        return;
      }
      const targetId = parseTelegramUserId(commandArguments(ctx));
      if (!targetId) {
        await ctx.reply(`Usage: /${command} <requester_telegram_id>`);
        return;
      }
      if (config.staffIds.includes(targetId)) {
        await ctx.reply("A configured staff account cannot be blocked here.");
        return;
      }
      const changed = await tickets.setRequesterBlocked(
        targetId,
        staffId,
        config.ownerId,
        blocked,
      );
      const requesterIdentity = await getTelegramIdentity(tickets, targetId);
      await ctx.reply(
        changed
          ? `Requester ${requesterIdentity} ${blocked ? "blocked" : "unblocked"}.`
          : `Requester ${requesterIdentity} was already ${blocked ? "blocked" : "unblocked"}.`,
      );
    });
  }

  bot.on("callback_query:data", async (ctx) => {
    const data = ctx.callbackQuery.data;
    const startAction = data.match(/^start:(contact|help|inbox|commands)$/);
    const claimNotification = data.match(/^claim:(\d{1,19})$/);
    const claimedStatusAction = data.match(/^claim:status:([1-9]\d{0,18})$/);
    const replyToAction = data.match(
      /^ticket:reply:([1-9]\d{0,18}):([1-9]\d{0,18})$/,
    );
    const ticketAction = data.match(
      /^ticket:(open|claim|resolve|inbox):([1-9]\d{0,18})(?::([1-9]\d{0,4}))?$/,
    );
    if (startAction) {
      const userId = ctx.from.id.toString();
      const isStaffAccount = isStaff(userId, config.staffIds);
      const action = startAction[1];
      if (
        ctx.callbackQuery.message?.chat.type !== "private" ||
        ((action === "inbox" || action === "commands") && !isStaffAccount) ||
        ((action === "contact" || action === "help") && isStaffAccount)
      ) {
        await ctx.answerCallbackQuery({
          text: "This menu button isn't available for this account.",
        });
        return;
      }
      if (isStaffAccount) await rememberTelegramUsername(tickets, ctx.from);
      await ctx.answerCallbackQuery();
      if (action === "contact") {
        await ctx.reply(
          "Send your message here and our support team will reply.",
        );
      } else if (action === "help") {
        await ctx.reply(REQUESTER_HELP);
      } else if (action === "commands") {
        await ctx.reply(staffHelp(config, userId));
      } else {
        const items = await tickets.listInbox(20, 0);
        const keyboard = queueKeyboard(items, 1);
        const message = await ctx.reply(
          formatQueue(items, 1),
          items.length > 0 ? { reply_markup: keyboard } : {},
        );
        await replaceTrackedTicketButtons(
          tickets,
          message.chat.id.toString(),
          message.message_id.toString(),
          claimableQueueTicketIds(items),
          keyboard,
        );
      }
      return;
    }
    if (
      !claimNotification &&
      !claimedStatusAction &&
      !ticketAction &&
      !replyToAction
    ) {
      await ctx.answerCallbackQuery({
        text: "This button is no longer available.",
      });
      return;
    }
    const userId = ctx.from.id.toString();
    if (
      !isStaff(userId, config.staffIds) ||
      ctx.callbackQuery.message?.chat.type !== "private"
    ) {
      await ctx.answerCallbackQuery({
        text: "Only support staff can use this button.",
      });
      return;
    }
    await rememberTelegramUsername(tickets, ctx.from);
    if (claimedStatusAction) {
      await ctx.answerCallbackQuery({
        text: "This ticket has already been claimed.",
      });
      return;
    }
    if (replyToAction) {
      const ticketId = parseTicketId(replyToAction[1] ?? "");
      const messageId = parseTicketId(replyToAction[2] ?? "");
      if (!ticketId || !messageId) {
        await ctx.answerCallbackQuery({ text: "Invalid reply target." });
        return;
      }
      const details = await tickets.getTicket(ticketId);
      if (!details) {
        await ctx.answerCallbackQuery({
          text: "This ticket no longer exists.",
        });
        return;
      }
      const message = details.messages.find(
        (candidate) => candidate.id === messageId,
      );
      if (
        !message ||
        message.sender_role !== "requester" ||
        !message.telegram_message_id
      ) {
        await ctx.answerCallbackQuery({ text: "This message is unavailable." });
        return;
      }
      if (details.ticket.status === "resolved") {
        await ctx.answerCallbackQuery({ text: "This ticket is resolved." });
        return;
      }
      if (details.ticket.assignee_telegram_id !== userId) {
        await ctx.answerCallbackQuery({
          text: "Only the assigned supporter can reply to this ticket.",
        });
        return;
      }
      await ctx.answerCallbackQuery();
      await ctx.reply(formatReplyToPrompt(ticketId, message));
      return;
    }
    if (ticketAction?.[1] === "inbox") {
      const page = parseInboxPage(ticketAction[2] ?? "");
      if (!page) {
        await ctx.answerCallbackQuery({ text: "Invalid inbox page." });
        return;
      }
      const items = await tickets.listInbox(20, (page - 1) * 20);
      await ctx.answerCallbackQuery();
      const keyboard = queueKeyboard(items, page);
      await ctx.editMessageText(
        formatQueue(items, page),
        items.length > 0 || page > 1 ? { reply_markup: keyboard } : {},
      );
      await replaceTrackedTicketButtons(
        tickets,
        ctx.callbackQuery.message!.chat.id.toString(),
        ctx.callbackQuery.message!.message_id.toString(),
        claimableQueueTicketIds(items),
        keyboard,
      );
      return;
    }

    const ticketId = parseTicketId(
      claimNotification?.[1] ?? ticketAction?.[2] ?? "",
    );
    if (!ticketId) {
      await ctx.answerCallbackQuery({ text: "Invalid ticket." });
      return;
    }
    const page = parseInboxPage(ticketAction?.[3] ?? "1") ?? 1;

    if (ticketAction?.[1] === "open") {
      const details = await tickets.getTicket(ticketId);
      if (!details) {
        await ctx.answerCallbackQuery({
          text: "This ticket no longer exists.",
        });
        return;
      }
      await ctx.answerCallbackQuery();
      const keyboard = ticketKeyboard(details, page, userId);
      await ctx.editMessageText(formatTicket(details), {
        reply_markup: keyboard,
      });
      await replaceTrackedTicketButtons(
        tickets,
        ctx.callbackQuery.message!.chat.id.toString(),
        ctx.callbackQuery.message!.message_id.toString(),
        claimableTicketId(details),
        keyboard,
      );
      return;
    }

    if (ticketAction?.[1] === "resolve") {
      const result = await tickets.resolve(ticketId, userId);
      const callbackText = {
        resolved: "Ticket resolved.",
        already_resolved: "This ticket is already resolved.",
        not_found: "This ticket no longer exists.",
        not_assigned: "Only the assigned supporter can resolve this ticket.",
      }[result.result];
      await ctx.answerCallbackQuery({ text: callbackText });
      if (
        result.result === "resolved" ||
        result.result === "already_resolved"
      ) {
        const details = await tickets.getTicket(ticketId);
        if (details) {
          const keyboard = ticketKeyboard(details, page, userId);
          await ctx.editMessageText(formatTicket(details), {
            reply_markup: keyboard,
          });
          await replaceTrackedTicketButtons(
            tickets,
            ctx.callbackQuery.message!.chat.id.toString(),
            ctx.callbackQuery.message!.message_id.toString(),
            claimableTicketId(details),
            keyboard,
          );
        } else {
          await replaceTrackedTicketButtons(
            tickets,
            ctx.callbackQuery.message!.chat.id.toString(),
            ctx.callbackQuery.message!.message_id.toString(),
            [],
            new InlineKeyboard(),
          );
        }
      }
      return;
    }

    if (claimNotification || ticketAction?.[1] === "claim") {
      const result = await tickets.claim(ticketId, userId);
      const callbackText = {
        claimed: "Ticket claimed by you.",
        already_mine: "Already assigned to you.",
        claimed_by_other: "Another supporter claimed this ticket.",
        resolved: "This ticket is resolved.",
        not_found: "This ticket no longer exists.",
      }[result.result];
      await ctx.answerCallbackQuery({ text: callbackText });
      if (result.result === "claimed" || result.result === "already_mine") {
        await updateClaimNotificationButtons(
          ctx,
          tickets,
          ticketId,
          Boolean(claimNotification),
        );
      }
      if (!claimNotification) {
        if (result.result === "claimed" || result.result === "already_mine") {
          const details = await tickets.getTicket(ticketId);
          if (details) {
            const keyboard = ticketKeyboard(details, page, userId);
            await ctx.editMessageText(formatTicket(details), {
              reply_markup: keyboard,
            });
            await replaceTrackedTicketButtons(
              tickets,
              ctx.callbackQuery.message!.chat.id.toString(),
              ctx.callbackQuery.message!.message_id.toString(),
              claimableTicketId(details),
              keyboard,
            );
          } else {
            await replaceTrackedTicketButtons(
              tickets,
              ctx.callbackQuery.message!.chat.id.toString(),
              ctx.callbackQuery.message!.message_id.toString(),
              [],
              new InlineKeyboard(),
            );
          }
        }
        return;
      }
      await ctx.api.sendMessage(userId, callbackText);
    }
  });

  bot.on("message:text", async (ctx) => {
    if (!isPrivate(ctx)) return;
    const userId = ctx.from.id.toString();
    if (isStaff(userId, config.staffIds)) {
      await rememberTelegramUsername(tickets, ctx.from);
      await ctx.reply(
        `Use /inbox or /help to manage support tickets.\n\n${staffHelp(config, userId)}`,
      );
      return;
    }
    const body = ctx.message.text.trim();
    if (body.startsWith("/")) {
      await ctx.reply("Please send your request as a regular message.");
      return;
    }
    if (!body) {
      await ctx.reply("Please type a message.");
      return;
    }
    if (body.length > MAX_REQUEST_LENGTH) {
      await ctx.reply("Please send a shorter message.");
      return;
    }

    const result = await tickets.addRequesterMessage({
      requesterId: userId,
      requesterUsername: ctx.from.username ?? null,
      updateId: ctx.update.update_id.toString(),
      telegramMessageId: ctx.message.message_id.toString(),
      body,
      staffIds: config.staffIds,
      rateLimit: {
        maxMessages: config.requesterRateLimit,
        windowSeconds: config.requesterRateWindowSeconds,
      },
    });
    if (result.result === "blocked") {
      await ctx.reply(
        "Sorry, we can't accept messages from this account. Please contact support another way.",
      );
      return;
    }
    if (result.result === "rate_limited") {
      await ctx.reply(
        "Please wait a few minutes before sending another message.",
      );
      return;
    }
    if (result.result !== "saved") return;
    await ctx.reply(
      result.duplicate
        ? "We already received your message. We'll reply here."
        : "Thanks! Your message is with our support team. We'll reply here.",
    );
  });

  bot.on("message", async (ctx) => {
    if (!isPrivate(ctx)) return;
    const userId = ctx.from.id.toString();
    if (isStaff(userId, config.staffIds)) {
      await rememberTelegramUsername(tickets, ctx.from);
    }
    await ctx.reply(
      isStaff(userId, config.staffIds)
        ? "Use /help to see staff commands."
        : "Please send your support request as a text message.",
    );
  });

  return bot;
}
