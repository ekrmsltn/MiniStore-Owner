import { afterEach, describe, expect, it, vi } from "vitest";
import { redactLogLine, serializeErrorForLog } from "../src/logger.js";

describe("structured log redaction", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("redacts configured credentials, Telegram IDs, and private handles", () => {
    vi.stubEnv("BOT_TOKEN", "123456:private-bot-token-value");
    vi.stubEnv("WEBHOOK_SECRET", "private-webhook-secret-value");
    vi.stubEnv(
      "DATABASE_URL",
      "postgresql://support:private-db-password@db.example/support",
    );
    vi.stubEnv("OWNER_ID", "123456789");
    vi.stubEnv("SUPPORTER_IDS", "987654321, 876543210");

    const line = JSON.stringify({
      msg: "Telegram user 123456789 sent @private_requester",
      err: {
        message: `Webhook private-webhook-secret-value failed at ${process.env.DATABASE_URL}`,
      },
      botToken: process.env.BOT_TOKEN,
      headers: { authorization: "Bearer another-private-api-key" },
      ownerId: process.env.OWNER_ID,
      supporterId: "987654321",
      updateType: "message",
    });

    const redacted = redactLogLine(line);

    expect(redacted).not.toContain("private-bot-token-value");
    expect(redacted).not.toContain("private-webhook-secret-value");
    expect(redacted).not.toContain("private-db-password");
    expect(redacted).not.toContain("db.example");
    expect(redacted).not.toContain("another-private-api-key");
    expect(redacted).not.toContain("123456789");
    expect(redacted).not.toContain("987654321");
    expect(redacted).not.toContain("@private_requester");
    expect(redacted).toContain('"ownerId":"[ID]"');
    expect(redacted).toContain('"supporterId":"[ID]"');
    expect(redacted).toContain('"updateType":"message"');
  });

  it("redacts known credential formats and credential parameters in text", () => {
    const line = JSON.stringify({
      message:
        "https://api.telegram.org/bot123456:telegram-token-value/sendMessage Authorization: Basic user:password access_token=private-token api_key=private-key jwt=eyJhbGciOi.test.signature",
    });

    const redacted = redactLogLine(line);

    expect(redacted).not.toContain("telegram-token-value");
    expect(redacted).not.toContain("user:password");
    expect(redacted).not.toContain("private-token");
    expect(redacted).not.toContain("private-key");
    expect(redacted).not.toContain("eyJhbGciOi.test.signature");
    expect(redacted).toContain("https://api.telegram.org/bot[REDACTED]");
  });

  it("redacts secrets in serialized errors and nested causes", () => {
    const cause = new Error(
      "Request to https://api.telegram.org/bot123456:telegram-token-value/sendMessage failed",
    );
    const error = new Error("Telegram request failed", { cause });
    const serialized = JSON.stringify(serializeErrorForLog(error));

    expect(serialized).toContain("https://api.telegram.org/bot[REDACTED]");
    expect(serialized).not.toContain("telegram-token-value");
  });

  it("preserves log line newlines and does not redact identifiers inside larger values", () => {
    vi.stubEnv("OWNER_ID", "12345");
    const line = redactLogLine(
      `${JSON.stringify({ message: "owner 12345; unrelated 9123456" })}\n`,
    );

    expect(line).toContain("[ID]");
    expect(line).toContain("9123456");
    expect(line.endsWith("\n")).toBe(true);
  });
});
