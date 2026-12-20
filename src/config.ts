import { isAbsolute } from "node:path";
import {
  DEFAULT_REQUESTER_RATE_LIMIT,
  DEFAULT_REQUESTER_RATE_WINDOW_SECONDS,
  DEFAULT_TICKET_RETENTION_DAYS,
  MAX_SIGNED_BIGINT,
} from "./domain.js";

export interface AiConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  knowledgeBaseFile?: string;
}

export interface Config {
  botToken: string;
  databaseUrl: string;
  databaseSsl: boolean;
  ownerId: string;
  staffIds: string[];
  webhookUrl?: string;
  webhookSecret?: string;
  ai: AiConfig;
  port: number;
  requesterRateLimit: number;
  requesterRateWindowSeconds: number;
  ticketRetentionDays: number;
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function telegramId(value: string, name: string): string {
  if (!/^\d{1,19}$/.test(value))
    throw new Error(`${name} must be a positive Telegram user ID`);
  const id = BigInt(value);
  if (id <= 0n || id > MAX_SIGNED_BIGINT) {
    throw new Error(`${name} must be a positive signed 64-bit integer`);
  }
  return id.toString();
}

function readDatabaseSsl(): boolean {
  const value = process.env.DATABASE_SSL?.trim().toLowerCase() ?? "true";
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error("DATABASE_SSL must be true or false");
}

function readPort(): number {
  const value = process.env.PORT?.trim() ?? "3000";
  if (!/^\d+$/.test(value))
    throw new Error("PORT must be an integer from 1 to 65535");
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer from 1 to 65535");
  }
  return port;
}

function readPositiveInteger(
  name: string,
  defaultValue: number,
  maximum: number,
): number {
  const value = process.env[name]?.trim() ?? "";
  if (!value) return defaultValue;
  if (!/^\d+$/.test(value)) {
    throw new Error(`${name} must be an integer from 1 to ${maximum}`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new Error(`${name} must be an integer from 1 to ${maximum}`);
  }
  return parsed;
}

function readAiConfig(): AiConfig {
  const baseUrl = process.env.AI_BASE_URL?.trim() ?? "";
  const apiKey = process.env.AI_API_KEY?.trim() ?? "";
  const model = process.env.AI_MODEL?.trim() ?? "";
  const knowledgeBaseFile = process.env.AI_KNOWLEDGE_BASE_FILE?.trim() ?? "";

  if (!apiKey || !model) {
    throw new Error(
      "AI_API_KEY and AI_MODEL are required to start the support bot",
    );
  }

  const endpoint = baseUrl || "https://api.openai.com/v1";
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(endpoint);
  } catch {
    throw new Error("AI_BASE_URL must be a valid HTTPS URL");
  }
  const localHttp =
    parsedUrl.protocol === "http:" &&
    ["localhost", "127.0.0.1", "::1", "[::1]"].includes(parsedUrl.hostname);
  if (
    (parsedUrl.protocol !== "https:" && !localHttp) ||
    parsedUrl.username !== "" ||
    parsedUrl.password !== "" ||
    parsedUrl.search !== "" ||
    parsedUrl.hash !== ""
  ) {
    throw new Error(
      "AI_BASE_URL must use HTTPS, except for a local development server",
    );
  }

  if (knowledgeBaseFile && !isAbsolute(knowledgeBaseFile)) {
    throw new Error("AI_KNOWLEDGE_BASE_FILE must be an absolute file path");
  }

  return {
    baseUrl: endpoint.replace(/\/+$/, ""),
    apiKey,
    model,
    ...(knowledgeBaseFile ? { knowledgeBaseFile } : {}),
  };
}

export function loadConfig(): Config {
  const ownerId = telegramId(required("OWNER_ID"), "OWNER_ID");
  const ai = readAiConfig();
  const staffIds = new Set([ownerId]);
  const configuredStaff = process.env.SUPPORTER_IDS?.trim();
  if (configuredStaff) {
    for (const value of configuredStaff.split(",")) {
      staffIds.add(telegramId(value.trim(), "SUPPORTER_IDS"));
    }
  }

  const webhookUrl = process.env.WEBHOOK_URL?.trim();
  const webhookSecret = process.env.WEBHOOK_SECRET?.trim();
  if (webhookUrl) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(webhookUrl);
    } catch {
      throw new Error(
        "WEBHOOK_URL must be a valid HTTPS URL ending in /telegram/webhook",
      );
    }
    if (
      parsedUrl.protocol !== "https:" ||
      parsedUrl.pathname !== "/telegram/webhook" ||
      parsedUrl.username !== "" ||
      parsedUrl.password !== "" ||
      parsedUrl.search ||
      parsedUrl.hash
    ) {
      throw new Error(
        "WEBHOOK_URL must be an HTTPS URL ending in /telegram/webhook",
      );
    }
    if (!webhookSecret || !/^[A-Za-z0-9_-]{1,256}$/.test(webhookSecret)) {
      throw new Error(
        "WEBHOOK_SECRET is required for webhooks and must use Telegram-compatible characters",
      );
    }
  }

  return {
    botToken: required("BOT_TOKEN"),
    databaseUrl: required("DATABASE_URL"),
    databaseSsl: readDatabaseSsl(),
    ownerId,
    staffIds: [...staffIds],
    ai,
    ...(webhookUrl && webhookSecret ? { webhookUrl, webhookSecret } : {}),
    port: readPort(),
    requesterRateLimit: readPositiveInteger(
      "REQUESTER_RATE_LIMIT",
      DEFAULT_REQUESTER_RATE_LIMIT,
      100,
    ),
    requesterRateWindowSeconds: readPositiveInteger(
      "REQUESTER_RATE_WINDOW_SECONDS",
      DEFAULT_REQUESTER_RATE_WINDOW_SECONDS,
      86_400,
    ),
    ticketRetentionDays: readPositiveInteger(
      "TICKET_RETENTION_DAYS",
      DEFAULT_TICKET_RETENTION_DAYS,
      3_650,
    ),
  };
}
