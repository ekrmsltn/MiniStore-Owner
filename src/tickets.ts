import type { Pool, PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { inTransaction } from "./db.js";
import {
  DEFAULT_REQUESTER_RATE_LIMIT,
  DEFAULT_REQUESTER_RATE_WINDOW_SECONDS,
  DURABLE_QUEUE_RETENTION_DAYS,
  MAX_REPLY_LENGTH,
  MAX_REQUEST_LENGTH,
  type TicketStatus,
} from "./domain.js";

function normalizeTelegramUsername(username?: string | null): string | null {
  return username?.trim().replace(/^@/, "") || null;
}

interface TicketRow {
  id: string;
  requester_telegram_id: string;
  requester_username: string | null;
  status: TicketStatus;
  assignee_telegram_id: string | null;
  assignee_username: string | null;
  created_at: Date;
  updated_at: Date;
}

interface MessageRow {
  id: string;
  ticket_id: string;
  sender_telegram_id: string;
  sender_username: string | null;
  sender_role: "requester" | "staff";
  body: string;
  telegram_message_id: string | null;
  created_at: Date;
}

export interface QueueItem {
  id: string;
  status: TicketStatus;
  assignee_telegram_id: string | null;
  assignee_username: string | null;
  requester_telegram_id: string;
  requester_username: string | null;
  updated_at: Date;
}

export interface TicketDetails {
  ticket: TicketRow;
  messages: MessageRow[];
  events: TicketEventRow[];
}

export interface TicketEventRow {
  actor_telegram_id: string;
  actor_username: string | null;
  event_type: "claimed" | "handed_over" | "reply_queued" | "resolved";
  from_assignee_telegram_id: string | null;
  from_assignee_username: string | null;
  to_assignee_telegram_id: string | null;
  to_assignee_username: string | null;
  created_at: Date;
}

export interface OutboxItem {
  id: string;
  lease_token: string;
  ticket_id: string;
  recipient_telegram_id: string;
  kind: "staff_notification" | "requester_reply";
  body: string;
  reply_to_message_id: string | null;
  attempts: number;
}

export interface StaffNotificationMessage {
  recipient_telegram_id: string;
  telegram_message_id: string;
  inline_keyboard: unknown;
}

export type RequestResult =
  | {
      result: "saved";
      ticketId: string;
      status: TicketStatus;
      duplicate: boolean;
    }
  | { result: "blocked" }
  | { result: "rate_limited" };

export type ClaimResult =
  | { result: "claimed" | "already_mine" }
  | { result: "not_found" | "resolved" | "claimed_by_other" };

export type ReplyResult =
  | { result: "queued" | "duplicate" }
  | {
      result:
        | "not_found"
        | "resolved"
        | "not_assigned"
        | "message_not_found"
        | "message_unavailable";
    };

export type ResolveResult =
  | { result: "resolved" | "already_resolved" }
  | { result: "not_found" | "not_assigned" };

export type HandoverResult =
  | { result: "handed_over" | "already_assigned" }
  | {
      result:
        | "not_found"
        | "resolved"
        | "not_authorized"
        | "not_staff"
        | "invalid_target";
    };

export class TicketService {
  constructor(private readonly pool: Pool) {}

  async recordTelegramUsername(
    telegramId: string,
    username?: string | null,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO owner_support.telegram_user_profiles (telegram_id, username)
       VALUES ($1, $2)
       ON CONFLICT (telegram_id) DO UPDATE
       SET username = EXCLUDED.username, updated_at = now()`,
      [telegramId, normalizeTelegramUsername(username)],
    );
  }

  async getTelegramUsername(telegramId: string): Promise<string | null> {
    const result = await this.pool.query<{ username: string | null }>(
      `SELECT username FROM owner_support.telegram_user_profiles
       WHERE telegram_id = $1`,
      [telegramId],
    );
    return result.rows[0]?.username ?? null;
  }

  async deleteExpiredTelegramUserProfiles(
    retentionDays: number,
  ): Promise<number> {
    if (!Number.isSafeInteger(retentionDays) || retentionDays < 1) {
      throw new RangeError(
        "Telegram username retention must be a positive whole number of days",
      );
    }
    const result = await this.pool.query(
      `DELETE FROM owner_support.telegram_user_profiles AS profile
       WHERE profile.updated_at < now() - ($1 * interval '1 day')
         AND NOT EXISTS (
           SELECT 1 FROM owner_support.tickets AS ticket
           WHERE ticket.requester_telegram_id = profile.telegram_id
              OR ticket.assignee_telegram_id = profile.telegram_id
         )
         AND NOT EXISTS (
           SELECT 1 FROM owner_support.ticket_events AS event
           WHERE event.actor_telegram_id = profile.telegram_id
              OR event.from_assignee_telegram_id = profile.telegram_id
              OR event.to_assignee_telegram_id = profile.telegram_id
         )`,
      [retentionDays],
    );
    return result.rowCount ?? 0;
  }

  private async upsertTelegramUsername(
    client: PoolClient,
    telegramId: string,
    username?: string | null,
  ): Promise<void> {
    await client.query(
      `INSERT INTO owner_support.telegram_user_profiles (telegram_id, username)
       VALUES ($1, $2)
       ON CONFLICT (telegram_id) DO UPDATE
       SET username = EXCLUDED.username, updated_at = now()`,
      [telegramId, normalizeTelegramUsername(username)],
    );
  }

  async addRequesterMessage(input: {
    requesterId: string;
    requesterUsername?: string | null;
    updateId: string;
    telegramMessageId: string;
    body: string;
    staffIds: readonly string[];
    rateLimit?: { maxMessages: number; windowSeconds: number };
  }): Promise<RequestResult> {
    if (!input.body.trim() || input.body.length > MAX_REQUEST_LENGTH) {
      throw new RangeError("Requester message is empty or too long");
    }
    return inTransaction(this.pool, async (client) => {
      const duplicate = await client.query<{ ticket_id: string }>(
        `SELECT ticket_id FROM owner_support.messages WHERE telegram_update_id = $1`,
        [input.updateId],
      );
      if (duplicate.rows[0]) {
        const ticket = await client.query<{ status: TicketStatus }>(
          "SELECT status FROM owner_support.tickets WHERE id = $1",
          [duplicate.rows[0].ticket_id],
        );
        return {
          result: "saved",
          ticketId: duplicate.rows[0].ticket_id,
          status: ticket.rows[0]?.status ?? "resolved",
          duplicate: true,
        };
      }

      await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
        input.requesterId,
      ]);
      const maxMessages =
        input.rateLimit?.maxMessages ?? DEFAULT_REQUESTER_RATE_LIMIT;
      const windowSeconds =
        input.rateLimit?.windowSeconds ?? DEFAULT_REQUESTER_RATE_WINDOW_SECONDS;
      const control = await client.query<{
        blocked: boolean;
        recent_count: string | number;
      }>(
        `SELECT EXISTS (
           SELECT 1 FROM owner_support.blocked_requesters
           WHERE requester_telegram_id = $1
         ) AS blocked,
         (
           SELECT count(*)::integer FROM owner_support.messages
           WHERE sender_telegram_id = $1
             AND sender_role = 'requester'
             AND created_at >= now() - ($2 * interval '1 second')
         ) AS recent_count`,
        [input.requesterId, windowSeconds],
      );
      if (control.rows[0]?.blocked) return { result: "blocked" };
      if (Number(control.rows[0]?.recent_count ?? 0) >= maxMessages) {
        return { result: "rate_limited" };
      }

      await this.upsertTelegramUsername(
        client,
        input.requesterId,
        input.requesterUsername,
      );

      const activeResult = await client.query<TicketRow>(
        `SELECT id, requester_telegram_id, status, assignee_telegram_id, created_at, updated_at
         FROM owner_support.tickets
         WHERE requester_telegram_id = $1 AND status <> 'resolved'
         FOR UPDATE`,
        [input.requesterId],
      );
      let ticket = activeResult.rows[0];
      if (!ticket) {
        const inserted = await client.query<TicketRow>(
          `INSERT INTO owner_support.tickets (requester_telegram_id)
           VALUES ($1)
           RETURNING id, requester_telegram_id, status, assignee_telegram_id, created_at, updated_at`,
          [input.requesterId],
        );
        ticket = inserted.rows[0];
      }
      if (!ticket) throw new Error("Ticket could not be created");

      const message = await client.query<{ id: string }>(
        `INSERT INTO owner_support.messages
           (ticket_id, sender_telegram_id, sender_role, body,
            telegram_update_id, telegram_message_id)
         VALUES ($1, $2, 'requester', $3, $4, $5)
         ON CONFLICT (telegram_update_id) DO NOTHING
         RETURNING id`,
        [
          ticket.id,
          input.requesterId,
          input.body,
          input.updateId,
          input.telegramMessageId,
        ],
      );
      if (!message.rows[0]) {
        const repeated = await client.query<{ ticket_id: string }>(
          "SELECT ticket_id FROM owner_support.messages WHERE telegram_update_id = $1",
          [input.updateId],
        );
        if (!repeated.rows[0])
          throw new Error("Duplicate update could not be resolved");
        return {
          result: "saved",
          ticketId: repeated.rows[0].ticket_id,
          status: ticket.status,
          duplicate: true,
        };
      }

      const status: TicketStatus = ticket.assignee_telegram_id
        ? "claimed"
        : "open";
      await client.query(
        `UPDATE owner_support.tickets
         SET status = $2, updated_at = now()
         WHERE id = $1`,
        [ticket.id, status],
      );

      const recipients = ticket.assignee_telegram_id
        ? [ticket.assignee_telegram_id]
        : [...new Set(input.staffIds)];
      const prefix = ticket.assignee_telegram_id
        ? `Requester added a message to ticket #${ticket.id}.`
        : `New support request in ticket #${ticket.id}.`;
      const requesterUsername = normalizeTelegramUsername(
        input.requesterUsername,
      );
      const requesterIdentity = requesterUsername
        ? `@${requesterUsername} (ID: ${input.requesterId})`
        : input.requesterId;
      const notification = `${prefix}\nRequester: ${requesterIdentity}\n\n${input.body}`;
      for (const recipientId of recipients) {
        await client.query(
          `INSERT INTO owner_support.outbox
             (dedupe_key, ticket_id, recipient_telegram_id, kind, body)
           VALUES ($1, $2, $3, 'staff_notification', $4)
           ON CONFLICT (dedupe_key) DO NOTHING`,
          [
            `request:${input.updateId}:staff:${recipientId}`,
            ticket.id,
            recipientId,
            notification,
          ],
        );
      }

      return { result: "saved", ticketId: ticket.id, status, duplicate: false };
    });
  }

  async claim(ticketId: string, staffId: string): Promise<ClaimResult> {
    return inTransaction(this.pool, async (client) => {
      const updated = await client.query<TicketRow>(
        `UPDATE owner_support.tickets
         SET status = 'claimed', assignee_telegram_id = $2, updated_at = now()
         WHERE id = $1 AND status = 'open' AND assignee_telegram_id IS NULL
         RETURNING id, requester_telegram_id, status, assignee_telegram_id, created_at, updated_at`,
        [ticketId, staffId],
      );
      if (updated.rows[0]) {
        await client.query(
          `INSERT INTO owner_support.ticket_events
             (ticket_id, actor_telegram_id, event_type, to_assignee_telegram_id)
           VALUES ($1, $2, 'claimed', $2)`,
          [ticketId, staffId],
        );
        return { result: "claimed" };
      }

      const current = await client.query<
        Pick<TicketRow, "status" | "assignee_telegram_id">
      >(
        "SELECT status, assignee_telegram_id FROM owner_support.tickets WHERE id = $1 FOR UPDATE",
        [ticketId],
      );
      const ticket = current.rows[0];
      if (!ticket) return { result: "not_found" };
      if (ticket.status === "resolved") return { result: "resolved" };
      if (ticket.assignee_telegram_id === staffId)
        return { result: "already_mine" };
      return { result: "claimed_by_other" };
    });
  }

  async handover(input: {
    ticketId: string;
    staffId: string;
    targetStaffId: string;
    ownerId: string;
    staffIds: readonly string[];
  }): Promise<HandoverResult> {
    if (!input.staffIds.includes(input.targetStaffId)) {
      return { result: "not_staff" };
    }
    if (input.staffId === input.targetStaffId) {
      return { result: "invalid_target" };
    }

    return inTransaction(this.pool, async (client) => {
      const current = await client.query<TicketRow>(
        `SELECT id, requester_telegram_id, status, assignee_telegram_id, created_at, updated_at
         FROM owner_support.tickets WHERE id = $1 FOR UPDATE`,
        [input.ticketId],
      );
      const ticket = current.rows[0];
      if (!ticket) return { result: "not_found" };
      if (ticket.status === "resolved") return { result: "resolved" };
      if (
        input.staffId !== input.ownerId &&
        ticket.assignee_telegram_id !== input.staffId
      ) {
        return { result: "not_authorized" };
      }
      if (ticket.assignee_telegram_id === input.targetStaffId) {
        return { result: "already_assigned" };
      }

      await client.query(
        `UPDATE owner_support.tickets
         SET status = 'claimed', assignee_telegram_id = $2, updated_at = now()
         WHERE id = $1`,
        [ticket.id, input.targetStaffId],
      );
      await client.query(
        `INSERT INTO owner_support.ticket_events
           (ticket_id, actor_telegram_id, event_type,
            from_assignee_telegram_id, to_assignee_telegram_id)
         VALUES ($1, $2, 'handed_over', $3, $4)`,
        [
          ticket.id,
          input.staffId,
          ticket.assignee_telegram_id,
          input.targetStaffId,
        ],
      );
      await client.query(
        `INSERT INTO owner_support.outbox
           (dedupe_key, ticket_id, recipient_telegram_id, kind, body)
         VALUES ($1, $2, $3, 'staff_notification', $4)`,
        [
          `handover:${ticket.id}:${randomUUID()}`,
          ticket.id,
          input.targetStaffId,
          `Ticket #${ticket.id} has been assigned to you. Use /open ${ticket.id} to review it.`,
        ],
      );
      if (
        input.staffId === input.ownerId &&
        ticket.assignee_telegram_id &&
        ticket.assignee_telegram_id !== input.targetStaffId
      ) {
        await client.query(
          `INSERT INTO owner_support.outbox
             (dedupe_key, ticket_id, recipient_telegram_id, kind, body)
           VALUES ($1, $2, $3, 'staff_notification', $4)`,
          [
            `handover-former:${ticket.id}:${randomUUID()}`,
            ticket.id,
            ticket.assignee_telegram_id,
            `Ticket #${ticket.id} was handed over by the owner and is no longer assigned to you.`,
          ],
        );
      }
      return { result: "handed_over" };
    });
  }

  async setRequesterBlocked(
    requesterId: string,
    actorId: string,
    ownerId: string,
    blocked: boolean,
  ): Promise<boolean> {
    if (actorId !== ownerId) {
      throw new Error(
        "Only the configured owner can manage blocked requesters",
      );
    }
    return inTransaction(this.pool, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
        requesterId,
      ]);
      if (blocked) {
        const result = await client.query(
          `INSERT INTO owner_support.blocked_requesters
             (requester_telegram_id, blocked_by_telegram_id)
           VALUES ($1, $2)
           ON CONFLICT (requester_telegram_id) DO NOTHING`,
          [requesterId, actorId],
        );
        const changed = (result.rowCount ?? 0) > 0;
        if (changed) {
          await client.query(
            `INSERT INTO owner_support.requester_moderation_events
               (requester_telegram_id, actor_telegram_id, action)
             VALUES ($1, $2, 'blocked')`,
            [requesterId, actorId],
          );
        }
        return changed;
      }

      const result = await client.query(
        `DELETE FROM owner_support.blocked_requesters
         WHERE requester_telegram_id = $1`,
        [requesterId],
      );
      const changed = (result.rowCount ?? 0) > 0;
      if (changed) {
        await client.query(
          `INSERT INTO owner_support.requester_moderation_events
             (requester_telegram_id, actor_telegram_id, action)
           VALUES ($1, $2, 'unblocked')`,
          [requesterId, actorId],
        );
      }
      return changed;
    });
  }

  async deleteExpiredResolvedTickets(retentionDays: number): Promise<number> {
    if (!Number.isSafeInteger(retentionDays) || retentionDays < 1) {
      throw new RangeError(
        "Ticket retention must be a positive whole number of days",
      );
    }
    const result = await this.pool.query(
      `DELETE FROM owner_support.tickets AS ticket
       WHERE ticket.status = 'resolved'
         AND ticket.resolved_at < now() - ($1 * interval '1 day')
         AND NOT EXISTS (
           SELECT 1 FROM owner_support.outbox AS pending
           WHERE pending.ticket_id = ticket.id
             AND pending.delivered_at IS NULL
             AND pending.dead_lettered_at IS NULL
         )`,
      [retentionDays],
    );
    return result.rowCount ?? 0;
  }

  async deleteExpiredRequesterModerationEvents(
    retentionDays: number,
  ): Promise<number> {
    if (!Number.isSafeInteger(retentionDays) || retentionDays < 1) {
      throw new RangeError(
        "Moderation-event retention must be a positive whole number of days",
      );
    }
    const result = await this.pool.query(
      `DELETE FROM owner_support.requester_moderation_events
       WHERE created_at < now() - ($1 * interval '1 day')`,
      [retentionDays],
    );
    return result.rowCount ?? 0;
  }

  async expireOldOutboxItems(): Promise<number> {
    const result = await this.pool.query(
      `UPDATE owner_support.outbox
       SET body = NULL, dead_lettered_at = now(),
           lease_token = NULL, lease_expires_at = NULL,
           last_error = 'retention_expired'
       WHERE delivered_at IS NULL AND dead_lettered_at IS NULL
         AND created_at < now() - ($1 * interval '1 day')`,
      [DURABLE_QUEUE_RETENTION_DAYS],
    );
    return result.rowCount ?? 0;
  }

  async reply(input: {
    ticketId: string;
    staffId: string;
    updateId: string;
    body: string;
    targetMessageId?: string;
  }): Promise<ReplyResult> {
    if (!input.body.trim() || input.body.length > MAX_REPLY_LENGTH) {
      throw new RangeError("Staff reply is empty or too long");
    }
    return inTransaction(this.pool, async (client) => {
      const duplicate = await client.query<{ ticket_id: string }>(
        "SELECT ticket_id FROM owner_support.messages WHERE telegram_update_id = $1",
        [input.updateId],
      );
      if (duplicate.rows[0]) return { result: "duplicate" };

      const current = await client.query<TicketRow>(
        `SELECT id, requester_telegram_id, status, assignee_telegram_id, created_at, updated_at
         FROM owner_support.tickets WHERE id = $1 FOR UPDATE`,
        [input.ticketId],
      );
      const ticket = current.rows[0];
      if (!ticket) return { result: "not_found" };
      if (ticket.status === "resolved") return { result: "resolved" };
      if (
        ticket.assignee_telegram_id !== input.staffId ||
        (ticket.status !== "claimed" && ticket.status !== "waiting")
      ) {
        return { result: "not_assigned" };
      }

      let replyToTelegramMessageId: string | null = null;
      if (input.targetMessageId) {
        const target = await client.query<{
          telegram_message_id: string | null;
        }>(
          `SELECT telegram_message_id FROM owner_support.messages
           WHERE id = $1 AND ticket_id = $2 AND sender_role = 'requester'`,
          [input.targetMessageId, ticket.id],
        );
        if (!target.rows[0]) return { result: "message_not_found" };
        if (!target.rows[0].telegram_message_id) {
          return { result: "message_unavailable" };
        }
        replyToTelegramMessageId = target.rows[0].telegram_message_id;
      }

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO owner_support.messages
           (ticket_id, sender_telegram_id, sender_role, body, telegram_update_id)
         VALUES ($1, $2, 'staff', $3, $4)
         ON CONFLICT (telegram_update_id) DO NOTHING
         RETURNING id`,
        [ticket.id, input.staffId, input.body, input.updateId],
      );
      const message = inserted.rows[0];
      if (!message) return { result: "duplicate" };

      await client.query(
        `INSERT INTO owner_support.outbox
           (dedupe_key, ticket_id, recipient_telegram_id, kind, body,
            reply_to_message_id)
         VALUES ($1, $2, $3, 'requester_reply', $4, $5)
         ON CONFLICT (dedupe_key) DO NOTHING`,
        [
          `reply:${message.id}`,
          ticket.id,
          ticket.requester_telegram_id,
          input.body,
          replyToTelegramMessageId,
        ],
      );
      await client.query(
        `UPDATE owner_support.tickets
         SET status = 'waiting', updated_at = now()
         WHERE id = $1`,
        [ticket.id],
      );
      await client.query(
        `INSERT INTO owner_support.ticket_events
           (ticket_id, actor_telegram_id, event_type,
            from_assignee_telegram_id, to_assignee_telegram_id)
         VALUES ($1, $2, 'reply_queued', $2, $2)`,
        [ticket.id, input.staffId],
      );
      return { result: "queued" };
    });
  }

  async resolve(ticketId: string, staffId: string): Promise<ResolveResult> {
    return inTransaction(this.pool, async (client) => {
      const current = await client.query<
        Pick<
          TicketRow,
          "status" | "assignee_telegram_id" | "requester_telegram_id"
        >
      >(
        "SELECT status, assignee_telegram_id, requester_telegram_id FROM owner_support.tickets WHERE id = $1 FOR UPDATE",
        [ticketId],
      );
      const ticket = current.rows[0];
      if (!ticket) return { result: "not_found" };
      if (ticket.status === "resolved") return { result: "already_resolved" };
      if (ticket.assignee_telegram_id !== staffId)
        return { result: "not_assigned" };

      await client.query(
        `UPDATE owner_support.tickets
         SET status = 'resolved', resolved_at = now(), updated_at = now()
         WHERE id = $1`,
        [ticketId],
      );
      await client.query(
        `INSERT INTO owner_support.ticket_events
           (ticket_id, actor_telegram_id, event_type, from_assignee_telegram_id)
        VALUES ($1, $2, 'resolved', $2)`,
        [ticketId, staffId],
      );
      await client.query(
        `INSERT INTO owner_support.outbox
           (dedupe_key, ticket_id, recipient_telegram_id, kind, body)
         VALUES ($1, $2, $3, 'requester_reply', $4)
         ON CONFLICT (dedupe_key) DO NOTHING`,
        [
          `resolved:${ticketId}`,
          ticketId,
          ticket.requester_telegram_id,
          "Your support request has been marked resolved. If you still need help, send a new message to start another ticket.",
        ],
      );
      return { result: "resolved" };
    });
  }

  async listInbox(limit = 20, offset = 0): Promise<QueueItem[]> {
    const result = await this.pool.query<QueueItem>(
      `SELECT ticket.id, ticket.status, ticket.assignee_telegram_id,
              assignee.username AS assignee_username,
              ticket.requester_telegram_id,
              requester.username AS requester_username, ticket.updated_at
       FROM owner_support.tickets AS ticket
       LEFT JOIN owner_support.telegram_user_profiles AS requester
         ON requester.telegram_id = ticket.requester_telegram_id
       LEFT JOIN owner_support.telegram_user_profiles AS assignee
         ON assignee.telegram_id = ticket.assignee_telegram_id
       WHERE ticket.status <> 'resolved'
       ORDER BY CASE ticket.status WHEN 'open' THEN 0 ELSE 1 END, ticket.updated_at ASC
       LIMIT $1 OFFSET $2`,
      [
        Math.max(1, Math.min(limit, 50)),
        Math.max(0, Math.min(Math.floor(offset), 2_000_000)),
      ],
    );
    return result.rows;
  }

  async getTicket(ticketId: string): Promise<TicketDetails | null> {
    const ticketResult = await this.pool.query<TicketRow>(
      `SELECT ticket.id, ticket.requester_telegram_id,
              requester.username AS requester_username, ticket.status,
              ticket.assignee_telegram_id, assignee.username AS assignee_username,
              ticket.created_at, ticket.updated_at
       FROM owner_support.tickets AS ticket
       LEFT JOIN owner_support.telegram_user_profiles AS requester
         ON requester.telegram_id = ticket.requester_telegram_id
       LEFT JOIN owner_support.telegram_user_profiles AS assignee
         ON assignee.telegram_id = ticket.assignee_telegram_id
       WHERE ticket.id = $1`,
      [ticketId],
    );
    const ticket = ticketResult.rows[0];
    if (!ticket) return null;
    const messageResult = await this.pool.query<MessageRow>(
      `SELECT recent.id, recent.ticket_id, recent.sender_telegram_id,
              sender.username AS sender_username, recent.sender_role,
              recent.body, recent.telegram_message_id, recent.created_at
       FROM (
         SELECT id, ticket_id, sender_telegram_id, sender_role, body,
                telegram_message_id, telegram_update_id, created_at
         FROM owner_support.messages
         WHERE ticket_id = $1
         ORDER BY telegram_update_id DESC NULLS LAST, created_at DESC, id DESC
         LIMIT 20
       ) AS recent
       LEFT JOIN owner_support.telegram_user_profiles AS sender
         ON sender.telegram_id = recent.sender_telegram_id
       ORDER BY recent.telegram_update_id ASC NULLS FIRST,
                recent.created_at ASC, recent.id ASC`,
      [ticketId],
    );
    const eventResult = await this.pool.query<TicketEventRow>(
      `SELECT event.actor_telegram_id, actor.username AS actor_username,
              event.event_type, event.from_assignee_telegram_id,
              former_assignee.username AS from_assignee_username,
              event.to_assignee_telegram_id,
              new_assignee.username AS to_assignee_username, event.created_at
       FROM owner_support.ticket_events AS event
       LEFT JOIN owner_support.telegram_user_profiles AS actor
         ON actor.telegram_id = event.actor_telegram_id
       LEFT JOIN owner_support.telegram_user_profiles AS former_assignee
         ON former_assignee.telegram_id = event.from_assignee_telegram_id
       LEFT JOIN owner_support.telegram_user_profiles AS new_assignee
         ON new_assignee.telegram_id = event.to_assignee_telegram_id
       WHERE event.ticket_id = $1
       ORDER BY event.created_at DESC, event.id DESC
       LIMIT 10`,
      [ticketId],
    );
    return {
      ticket,
      messages: messageResult.rows,
      events: eventResult.rows.reverse(),
    };
  }

  async recordStaffNotificationMessage(
    ticketId: string,
    recipientId: string,
    telegramMessageId: string,
    inlineKeyboard: unknown,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO owner_support.staff_notification_messages
         (ticket_id, recipient_telegram_id, telegram_message_id, inline_keyboard)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT DO NOTHING`,
      [
        ticketId,
        recipientId,
        telegramMessageId,
        JSON.stringify(inlineKeyboard),
      ],
    );
  }

  async replaceStaffTicketButtons(
    recipientId: string,
    telegramMessageId: string,
    ticketIds: readonly string[],
    inlineKeyboard: unknown,
  ): Promise<void> {
    await inTransaction(this.pool, async (client) => {
      await client.query(
        `DELETE FROM owner_support.staff_notification_messages
         WHERE recipient_telegram_id = $1 AND telegram_message_id = $2`,
        [recipientId, telegramMessageId],
      );
      await client.query(
        `INSERT INTO owner_support.staff_notification_messages
           (ticket_id, recipient_telegram_id, telegram_message_id,
            inline_keyboard)
         SELECT ids.ticket_id, $1, $2, $4::jsonb
         FROM unnest($3::bigint[]) AS ids(ticket_id)`,
        [
          recipientId,
          telegramMessageId,
          [...new Set(ticketIds)],
          JSON.stringify(inlineKeyboard),
        ],
      );
    });
  }

  async updateStaffTicketButtonMarkup(
    recipientId: string,
    telegramMessageId: string,
    inlineKeyboard: unknown,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE owner_support.staff_notification_messages
       SET inline_keyboard = $3::jsonb
       WHERE recipient_telegram_id = $1 AND telegram_message_id = $2`,
      [recipientId, telegramMessageId, JSON.stringify(inlineKeyboard)],
    );
  }

  async getStaffNotificationMessages(
    ticketId: string,
  ): Promise<StaffNotificationMessage[]> {
    const result = await this.pool.query<StaffNotificationMessage>(
      `SELECT recipient_telegram_id, telegram_message_id, inline_keyboard
       FROM owner_support.staff_notification_messages
       WHERE ticket_id = $1
       ORDER BY created_at, recipient_telegram_id, telegram_message_id`,
      [ticketId],
    );
    return result.rows;
  }

  async claimOutboxItem(): Promise<OutboxItem | null> {
    const leaseToken = randomUUID();
    const result = await this.pool.query<OutboxItem>(
      `WITH next_item AS (
         SELECT id
         FROM owner_support.outbox
         WHERE delivered_at IS NULL
           AND dead_lettered_at IS NULL
           AND body IS NOT NULL
           AND created_at >= now() - ($2 * interval '1 day')
           AND available_at <= now()
           AND (lease_expires_at IS NULL OR lease_expires_at < now())
         ORDER BY id
         FOR UPDATE SKIP LOCKED
         LIMIT 1
       )
       UPDATE owner_support.outbox AS item
       SET lease_token = $1::uuid,
           lease_expires_at = now() + interval '60 seconds',
           attempts = item.attempts + 1
       FROM next_item
       WHERE item.id = next_item.id
       RETURNING item.id, item.ticket_id, item.recipient_telegram_id,
                 item.kind, item.body, item.reply_to_message_id,
                 item.attempts, item.lease_token`,
      [leaseToken, DURABLE_QUEUE_RETENTION_DAYS],
    );
    return result.rows[0] ?? null;
  }

  async markOutboxDelivered(item: OutboxItem): Promise<void> {
    await this.pool.query(
      `UPDATE owner_support.outbox
       SET delivered_at = now(), body = NULL, lease_token = NULL,
           lease_expires_at = NULL, last_error = NULL
       WHERE id = $1 AND lease_token = $2 AND delivered_at IS NULL
         AND dead_lettered_at IS NULL`,
      [item.id, item.lease_token],
    );
  }

  async retryOutbox(
    item: OutboxItem,
    errorCode: string,
    delayMs: number,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE owner_support.outbox
       SET available_at = now() + ($3 * interval '1 millisecond'),
           lease_token = NULL,
           lease_expires_at = NULL,
           last_error = $4
       WHERE id = $1 AND lease_token = $2 AND delivered_at IS NULL
         AND dead_lettered_at IS NULL`,
      [item.id, item.lease_token, delayMs, errorCode.slice(0, 100)],
    );
  }
}
