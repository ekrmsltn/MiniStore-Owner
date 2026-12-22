import { InlineKeyboard, type Bot } from "grammy";
import { retryDelayMs } from "./domain.js";
import logger from "./logger.js";
import type { TicketService } from "./tickets.js";

function safeErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "error_code" in error) {
    return `telegram_${String(error.error_code)}`;
  }
  return error instanceof Error ? error.name : "delivery_error";
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(finish, ms);
    function finish(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    signal.addEventListener("abort", finish, { once: true });
  });
}

export async function runOutbox(
  bot: Bot,
  tickets: TicketService,
  signal: AbortSignal,
): Promise<void> {
  while (!signal.aborted) {
    let item;
    try {
      item = await tickets.claimOutboxItem();
    } catch (error) {
      logger.error(
        { errorCode: safeErrorCode(error) },
        "Outbox polling failed",
      );
      await wait(5_000, signal);
      continue;
    }

    if (!item) {
      await wait(1_000, signal);
      continue;
    }

    try {
      if (item.kind === "staff_notification") {
        const keyboard = new InlineKeyboard().text(
          "Claim ticket",
          `claim:${item.ticket_id}`,
        );
        const sentMessage = await bot.api.sendMessage(
          item.recipient_telegram_id,
          item.body,
          {
            reply_markup: keyboard,
          },
        );
        await tickets.recordStaffNotificationMessage(
          item.ticket_id,
          item.recipient_telegram_id,
          sentMessage.message_id.toString(),
          keyboard.inline_keyboard,
        );
      } else {
        if (item.reply_to_message_id) {
          await bot.api.sendMessage(
            item.recipient_telegram_id,
            `Support:\n\n${item.body}`,
            {
              reply_parameters: {
                message_id: Number(item.reply_to_message_id),
                allow_sending_without_reply: true,
              },
            },
          );
        } else {
          await bot.api.sendMessage(
            item.recipient_telegram_id,
            `Support:\n\n${item.body}`,
          );
        }
      }
      await tickets.markOutboxDelivered(item);
    } catch (error) {
      const errorCode = safeErrorCode(error);
      try {
        await tickets.retryOutbox(item, errorCode, retryDelayMs(item.attempts));
      } catch (retryError) {
        logger.error(
          { outboxId: item.id, errorCode: safeErrorCode(retryError) },
          "Outbox retry could not be recorded",
        );
      }
      logger.error(
        {
          outboxId: item.id,
          ticketId: item.ticket_id,
          attempt: item.attempts,
          errorCode,
        },
        "Outbox delivery failed; it will be retried",
      );
    }
  }
}
