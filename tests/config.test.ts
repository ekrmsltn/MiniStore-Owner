import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";

const baseEnvironment = {
  BOT_TOKEN: "123456:example-token",
  DATABASE_URL: "postgresql://user:password@localhost:5432/support",
  DATABASE_SSL: "true",
  OWNER_ID: "100",
  SUPPORTER_IDS: "200, 300",
  WEBHOOK_URL: "",
  WEBHOOK_SECRET: "",
  PORT: "3000",
  AI_BASE_URL: "",
  AI_API_KEY: "test-api-key",
  AI_MODEL: "test-model",
  AI_KNOWLEDGE_BASE_FILE: "",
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

  it("rejects unsafe rate-limit and retention settings", () => {
    vi.stubEnv("REQUESTER_RATE_LIMIT", "0");
    expect(() => loadConfig()).toThrow(/REQUESTER_RATE_LIMIT/);
    vi.stubEnv("REQUESTER_RATE_LIMIT", "5");
    vi.stubEnv("TICKET_RETENTION_DAYS", "3651");
    expect(() => loadConfig()).toThrow(/TICKET_RETENTION_DAYS/);
  });

  it("requires AI provider credentials for normal startup", () => {
    vi.stubEnv("AI_API_KEY", "");
    vi.stubEnv("AI_MODEL", "");
    expect(() => loadConfig()).toThrow(/AI_API_KEY and AI_MODEL are required/);
  });

  it("loads an OpenAI-compatible AI provider configuration", () => {
    vi.stubEnv("AI_API_KEY", "secret-key");
    vi.stubEnv("AI_MODEL", "support-model");
    vi.stubEnv("AI_BASE_URL", "https://ai.example/v1/");
    expect(loadConfig().ai).toEqual({
      apiKey: "secret-key",
      model: "support-model",
      baseUrl: "https://ai.example/v1",
    });
  });

  it("rejects incomplete or insecure AI provider configuration", () => {
    vi.stubEnv("AI_API_KEY", "secret-key");
    vi.stubEnv("AI_MODEL", "");
    expect(() => loadConfig()).toThrow(/AI_API_KEY and AI_MODEL/);
    vi.stubEnv("AI_MODEL", "support-model");
    vi.stubEnv("AI_BASE_URL", "http://ai.example/v1");
    expect(() => loadConfig()).toThrow(/AI_BASE_URL must use HTTPS/);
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

  it("rejects webhook URL credentials", () => {
    vi.stubEnv(
      "WEBHOOK_URL",
      "https://user:password@support.example/telegram/webhook",
    );
    vi.stubEnv("WEBHOOK_SECRET", "long-enough-secret");
    expect(() => loadConfig()).toThrow(/HTTPS URL/);
  });
});
