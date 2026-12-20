import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig, loadMigrationDatabaseConfig } from "../src/config.js";

const baseEnvironment = {
  BOT_TOKEN: "123456:example-token",
  DATABASE_URL: "postgresql://user:password@localhost:5432/support",
  DATABASE_SSL: "true",
  OWNER_ID: "100",
  SUPPORTER_IDS: "200, 300",
  WEBHOOK_URL: "",
  WEBHOOK_SECRET: "",
  PORT: "3000",
};

describe("support bot configuration", () => {
  beforeEach(() => {
    for (const [name, value] of Object.entries(baseEnvironment))
      vi.stubEnv(name, value);
  });

  afterEach(() => vi.unstubAllEnvs());

  it("includes the owner in the configured staff list", () => {
    expect(loadConfig()).toMatchObject({
      ownerId: "100",
      staffIds: ["100", "200", "300"],
      databaseSsl: true,
      port: 3000,
      requesterRateLimit: 5,
      requesterRateWindowSeconds: 300,
      ticketRetentionDays: 180,
    });
  });

  it("loads configured rate-limit and retention settings", () => {
    vi.stubEnv("REQUESTER_RATE_LIMIT", "8");
    vi.stubEnv("REQUESTER_RATE_WINDOW_SECONDS", "600");
    vi.stubEnv("TICKET_RETENTION_DAYS", "90");
    expect(loadConfig()).toMatchObject({
      requesterRateLimit: 8,
      requesterRateWindowSeconds: 600,
      ticketRetentionDays: 90,
    });
  });

  it("starts without any AI provider configuration", () => {
    vi.stubEnv("AI_BASE_URL", "");
    vi.stubEnv("AI_API_KEY", "");
    vi.stubEnv("AI_MODEL", "");
    vi.stubEnv("AI_KNOWLEDGE_BASE_FILE", "");

    expect(loadConfig()).not.toHaveProperty("ai");
  });

  it("requires a separate URL for database migrations", () => {
    vi.stubEnv("MIGRATION_DATABASE_URL", "");
    expect(() => loadMigrationDatabaseConfig()).toThrow(
      /MIGRATION_DATABASE_URL is required/,
    );

    vi.stubEnv(
      "MIGRATION_DATABASE_URL",
      "postgresql://migrator:password@localhost:5432/support",
    );
    expect(loadMigrationDatabaseConfig()).toEqual({
      databaseUrl: "postgresql://migrator:password@localhost:5432/support",
      databaseSsl: true,
    });
  });

  it("refuses to load the runtime config when the migration credential is set", () => {
    vi.stubEnv(
      "MIGRATION_DATABASE_URL",
      "postgresql://migrator:password@localhost:5432/support",
    );

    expect(() => loadConfig()).toThrow(
      /MIGRATION_DATABASE_URL must only be set for the one-off db:migrate command/,
    );
  });

  it("does not allow disabling verified database TLS in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_SSL", "false");
    expect(() => loadConfig()).toThrow(
      /DATABASE_SSL must be true in production/,
    );
  });

  it("rejects unsafe rate-limit and retention settings", () => {
    vi.stubEnv("REQUESTER_RATE_LIMIT", "0");
    expect(() => loadConfig()).toThrow(/REQUESTER_RATE_LIMIT/);
    vi.stubEnv("REQUESTER_RATE_LIMIT", "5");
    vi.stubEnv("TICKET_RETENTION_DAYS", "3651");
    expect(() => loadConfig()).toThrow(/TICKET_RETENTION_DAYS/);
  });

  it("normalizes equivalent Telegram IDs", () => {
    vi.stubEnv("OWNER_ID", "00100");
    vi.stubEnv("SUPPORTER_IDS", "200, 00100");
    expect(loadConfig()).toMatchObject({
      ownerId: "100",
      staffIds: ["100", "200"],
    });
  });

  it("rejects a webhook URL without HTTPS and a Telegram secret", () => {
    vi.stubEnv("WEBHOOK_URL", "http://support.example/telegram/webhook");
    vi.stubEnv("WEBHOOK_SECRET", "long-enough-secret");
    expect(() => loadConfig()).toThrow(/HTTPS URL/);
  });

  it("requires a valid secret for a valid webhook URL", () => {
    vi.stubEnv("WEBHOOK_URL", "https://support.example/telegram/webhook");
    expect(() => loadConfig()).toThrow(/WEBHOOK_SECRET is required/);
  });

  it("rejects webhook secrets shorter than 32 characters", () => {
    vi.stubEnv("WEBHOOK_URL", "https://support.example/telegram/webhook");
    vi.stubEnv("WEBHOOK_SECRET", "short_secret");
    expect(() => loadConfig()).toThrow(/at least 32 characters/);
  });

  it("accepts a sufficiently long Telegram-compatible webhook secret", () => {
    vi.stubEnv("WEBHOOK_URL", "https://support.example/telegram/webhook");
    const secret = "0123456789abcdef0123456789abcdef";
    vi.stubEnv("WEBHOOK_SECRET", secret);
    expect(loadConfig().webhookSecret).toBe(secret);
  });

  it("rejects webhook URL credentials", () => {
    vi.stubEnv(
      "WEBHOOK_URL",
      "https://user:password@support.example/telegram/webhook",
    );
    vi.stubEnv("WEBHOOK_SECRET", "long-enough-secret");
    expect(() => loadConfig()).toThrow(/HTTPS URL/);
  });
});
