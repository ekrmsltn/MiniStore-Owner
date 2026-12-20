import { Bot, type Context } from "grammy";
import type { Config } from "./config.js";
import {
  formatTicketStatus,
  isStaff,
  MAX_REPLY_LENGTH,
  MAX_REQUEST_LENGTH,
  parseInboxPage,
  parseReply,
  parseTicketId,
  parseTelegramUserId,
} from "./domain.js";
import type { QueueItem, TicketDetails, TicketService } from "./tickets.js";

const STAFF_HELP =
  "Support commands:\n/inbox [page] — list active tickets\n/open <id> — view messages, activity, and any internal AI triage/draft\n/claim <id> — claim an unassigned ticket\n/handover <id> <staff_telegram_id> — transfer a ticket to another supporter\n/reply <id> <message> — send a requester-facing reply\n/resolve <id> — resolve your assigned ticket\nAI drafts are suggestions only; review/edit them and use /reply to send a human-approved response.";

function staffHelp(config: Config, userId: string): string {
  const ownerCommands =
    userId === config.ownerId
      ? "\nOwner-only moderation:\n/block <requester_telegram_id>\n/unblock <requester_telegram_id>"
      : "";
  return `${STAFF_HELP}${ownerCommands}`;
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
): Promise<string | null> {
  if (!isPrivate(ctx)) return null;
  const userId = ctx.from?.id.toString();
  if (!userId || !isStaff(userId, config.staffIds)) {
    await ctx.reply("That command is available to the support team only.");
    return null;
  }
  return userId;
}

function statusLabel(item: QueueItem): string {
  return formatTicketStatus(item.status);
}

function requesterNotice(retentionDays: number): string {
  const notice = `Your Telegram ID and messages are stored and visible to authorized support staff. Unresolved tickets are retained until resolved; resolved tickets are normally deleted after ${retentionDays} days, though pending delivery may delay deletion. Requester moderation events are deleted after ${retentionDays} days; an active block record remains until removed. Backups may retain deleted records longer.`;
  return `${notice} Recent request text and approved support guidance may be processed by our configured external AI provider to prepare internal summaries and draft replies. A human reviews and sends any reply; AI never replies automatically. Please do not send passwords, payment-card details, or other secrets.`;
}

function formatQueue(items: QueueItem[], page: number): string {
  if (items.length === 0) {
    return page === 1
      ? "There are no active support tickets."
      : `No tickets found on page ${page}.`;
  }
  const lines = items.map((item) => {
    const assigned = item.assignee_telegram_id
      ? `assigned to ${item.assignee_telegram_id}`
      : "unclaimed";
    const triage = item.ai_category
      ? `; AI ${item.ai_category}/${item.ai_priority}`
      : "";
    return `#${item.id} — ${statusLabel(item)}; ${assigned}; requester ${item.requester_telegram_id}${triage}`;
  });
  const nextPage = items.length === 20 ? `\nNext page: /inbox ${page + 1}` : "";
  return `Active tickets (page ${page}; oldest first):\n${lines.join("\n")}${nextPage}`;
}

function formatTicket(details: TicketDetails): string {
  const { ticket, messages } = details;
  const header = [
    `Ticket #${ticket.id} — ${formatTicketStatus(ticket.status)}`,
    `Requester: ${ticket.requester_telegram_id}`,
    `Assignee: ${ticket.assignee_telegram_id ?? "unassigned"}`,
  ].join("\n");
  const content = messages.map((message) => {
    const sender = message.sender_role === "staff" ? "Support" : "Requester";
    const body =
      message.body.length > 500
        ? `${message.body.slice(0, 500)}…`
        : message.body;
    return `${sender}: ${body}`;
  });
  let output = header;
  if (details.aiDraft) {
    const { category, priority, summary, draft } = details.aiDraft;
    output += `\n\nAI triage (internal suggestion; review before replying): ${category} / ${priority}\nSummary: ${summary}\nDraft (not sent):\n${draft}`;
  }
  if (details.events.length > 0) {
    const activity = details.events.map((event) => {
      switch (event.event_type) {
        case "claimed":
          return `Claimed by ${event.actor_telegram_id}`;
        case "handed_over":
          return `Transferred by ${event.actor_telegram_id}: ${event.from_assignee_telegram_id ?? "unassigned"} → ${event.to_assignee_telegram_id ?? "unassigned"}`;
        case "reply_queued":
          return `Reply queued by ${event.actor_telegram_id}`;
        case "resolved":
          return `Resolved by ${event.actor_telegram_id}`;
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
      await ctx.reply(`Support inbox ready.\n\n${staffHelp(config, userId)}`);
      return;
    }
    await ctx.reply(
      `Welcome. Send your support request as a text message and it will be saved in the support queue. ${requesterNotice(config.ticketRetentionDays)}`,
    );
  });

  bot.command("help", async (ctx) => {
    if (!isPrivate(ctx)) return;
    const userId = ctx.from?.id.toString();
    if (!userId) return;
    await ctx.reply(
      isStaff(userId, config.staffIds)
        ? staffHelp(config, userId)
        : `Send a text message to create or update your support request. ${requesterNotice(config.ticketRetentionDays)}`,
    );
  });

  bot.command("inbox", async (ctx) => {
    const staffId = await staffIdOrReply(ctx, config);
    if (!staffId) return;
    const page = parseInboxPage(commandArguments(ctx));
    if (!page) {
      await ctx.reply("Usage: /inbox [page_number]");
      return;
    }
    const items = await tickets.listInbox(20, (page - 1) * 20);
    await ctx.reply(formatQueue(items, page));
  });

  bot.command("open", async (ctx) => {
    if (!(await staffIdOrReply(ctx, config))) return;
    const ticketId = parseTicketId(commandArguments(ctx));
    if (!ticketId) {
      await ctx.reply("Usage: /open <ticket_id>");
      return;
    }
    const details = await tickets.getTicket(ticketId);
    await ctx.reply(
      details ? formatTicket(details) : `Ticket #${ticketId} was not found.`,
    );
  });

  bot.command("claim", async (ctx) => {
    const staffId = await staffIdOrReply(ctx, config);
    if (!staffId) return;
    const ticketId = parseTicketId(commandArguments(ctx));
    if (!ticketId) {
      await ctx.reply("Usage: /claim <ticket_id>");
      return;
    }
    const result = await tickets.claim(ticketId, staffId);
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
    const staffId = await staffIdOrReply(ctx, config);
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
    const response = {
      queued: `Your reply for ticket #${reply.ticketId} is queued for delivery.`,
      duplicate: "This Telegram update was already processed.",
      not_found: `Ticket #${reply.ticketId} was not found.`,
      resolved: `Ticket #${reply.ticketId} is already resolved.`,
      not_assigned: `Only the current assignee can reply to ticket #${reply.ticketId}. Claim it first if it is unassigned.`,
    }[result.result];
    await ctx.reply(response);
  });

  bot.command("resolve", async (ctx) => {
    const staffId = await staffIdOrReply(ctx, config);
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
    const staffId = await staffIdOrReply(ctx, config);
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
    const response = {
      handed_over: `Ticket #${ticketId} was handed over and the supporter was notified.`,
      already_assigned: `Ticket #${ticketId} is already assigned to that supporter.`,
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
      const staffId = await staffIdOrReply(ctx, config);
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
      await ctx.reply(
        changed
          ? `Requester ${targetId} ${blocked ? "blocked" : "unblocked"}.`
          : `Requester ${targetId} was already ${blocked ? "blocked" : "unblocked"}.`,
      );
    });
  }

  bot.on("callback_query:data", async (ctx) => {
    const match = ctx.callbackQuery.data.match(/^claim:(\d{1,19})$/);
    if (!match?.[1]) {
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
        text: "Only support staff can claim tickets.",
      });
      return;
    }
    const ticketId = parseTicketId(match[1]);
    if (!ticketId) {
      await ctx.answerCallbackQuery({ text: "Invalid ticket." });
      return;
    }
    const result = await tickets.claim(ticketId, userId);
    const callbackText = {
      claimed: "Ticket claimed by you.",
      already_mine: "Already assigned to you.",
      claimed_by_other: "Another supporter claimed this ticket.",
      resolved: "This ticket is resolved.",
      not_found: "This ticket no longer exists.",
    }[result.result];
    await ctx.answerCallbackQuery({ text: callbackText });
    await ctx.api.sendMessage(userId, callbackText);
  });

  bot.on("message:text", async (ctx) => {
    if (!isPrivate(ctx)) return;
    const userId = ctx.from.id.toString();
    if (isStaff(userId, config.staffIds)) {
      await ctx.reply(
        `Use /inbox or /help to manage support tickets.\n\n${staffHelp(config, userId)}`,
      );
      return;
    }
    const body = ctx.message.text.trim();
    if (body.startsWith("/")) {
      await ctx.reply(
        `Please send your request as a text message, or use /help. ${requesterNotice(config.ticketRetentionDays)}`,
      );
      return;
    }
    if (!body) {
      await ctx.reply("Please send a non-empty text message.");
      return;
    }
    if (body.length > MAX_REQUEST_LENGTH) {
      await ctx.reply(
        `Please keep each message under ${MAX_REQUEST_LENGTH} characters.`,
      );
      return;
    }

    const result = await tickets.addRequesterMessage({
      requesterId: userId,
      updateId: ctx.update.update_id.toString(),
      body,
      staffIds: config.staffIds,
      scheduleAi: true,
      rateLimit: {
        maxMessages: config.requesterRateLimit,
        windowSeconds: config.requesterRateWindowSeconds,
      },
    });
    if (result.result === "blocked") {
      await ctx.reply(
        "This bot cannot accept new requests from your account. If you think this is a mistake, contact the service owner through an official alternative channel.",
      );
      return;
    }
    if (result.result === "rate_limited") {
      await ctx.reply(
        "You are sending messages too quickly. Please wait a few minutes and try again.",
      );
      return;
    }
    if (result.result !== "saved") return;
    await ctx.reply(
      `${result.duplicate ? "Your message is already saved" : "Your message is saved"} in ticket #${result.ticketId} (${formatTicketStatus(result.status)}). Support replies will arrive in this chat. ${requesterNotice(config.ticketRetentionDays)}`,
    );
  });

  bot.on("message", async (ctx) => {
    if (!isPrivate(ctx)) return;
    const userId = ctx.from.id.toString();
    await ctx.reply(
      isStaff(userId, config.staffIds)
        ? "Use /help to see staff commands."
        : `For now, please send support requests as text messages. Use /help for details. ${requesterNotice(config.ticketRetentionDays)}`,
    );
  });

  return bot;
}
