export const MAX_REQUEST_LENGTH = 3000;
export const MAX_REPLY_LENGTH = 3500;
export const MAX_SIGNED_BIGINT = 9_223_372_036_854_775_807n;
export const DEFAULT_REQUESTER_RATE_LIMIT = 5;
export const DEFAULT_REQUESTER_RATE_WINDOW_SECONDS = 300;
export const DEFAULT_TICKET_RETENTION_DAYS = 180;
export const DURABLE_QUEUE_RETENTION_DAYS = 30;

export type TicketStatus = "open" | "claimed" | "waiting" | "resolved";

export function isStaff(userId: string, staffIds: readonly string[]): boolean {
  return staffIds.includes(userId);
}

export function parseTicketId(input: string): string | null {
  const value = input.trim().split(/\s+/, 1)[0];
  if (!value || !/^[1-9]\d{0,18}$/.test(value)) return null;

  try {
    return BigInt(value) <= MAX_SIGNED_BIGINT ? value : null;
  } catch {
    return null;
  }
}

export function parseTelegramUserId(input: string): string | null {
  const value = input.trim();
  if (!/^\d{1,19}$/.test(value)) return null;

  try {
    const id = BigInt(value);
    return id > 0n && id <= MAX_SIGNED_BIGINT ? id.toString() : null;
  } catch {
    return null;
  }
}

export function parseInboxPage(input: string): number | null {
  const value = input.trim();
  if (!value) return 1;
  if (!/^[1-9]\d{0,4}$/.test(value)) return null;
  return Number(value);
}

export function parseReply(
  input: string,
): { ticketId: string; body: string } | null {
  const match = input.trim().match(/^(\S+)\s+([\s\S]+)$/);
  if (!match?.[1] || !match[2]) return null;

  const ticketId = parseTicketId(match[1]);
  const body = match[2].trim();
  if (!ticketId || !body || body.length > MAX_REPLY_LENGTH) return null;
  return { ticketId, body };
}

export function parseReplyTo(
  input: string,
): { ticketId: string; messageId: string; body: string } | null {
  const match = input.trim().match(/^(\S+)\s+(\S+)\s+([\s\S]+)$/);
  if (!match?.[1] || !match[2] || !match[3]) return null;

  const ticketId = parseTicketId(match[1]);
  const messageId = parseTicketId(match[2]);
  const body = match[3].trim();
  if (!ticketId || !messageId || !body || body.length > MAX_REPLY_LENGTH) {
    return null;
  }
  return { ticketId, messageId, body };
}

export function retryDelayMs(attempt: number): number {
  const safeAttempt = Math.max(1, Math.min(Math.floor(attempt), 20));
  return Math.min(5_000 * 2 ** (safeAttempt - 1), 60 * 60 * 1000);
}

export function formatTicketStatus(status: TicketStatus): string {
  switch (status) {
    case "open":
      return "waiting for a supporter";
    case "claimed":
      return "being handled by a supporter";
    case "waiting":
      return "waiting for your response";
    case "resolved":
      return "resolved";
  }
}
