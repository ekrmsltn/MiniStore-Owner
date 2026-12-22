import { timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Bot } from "grammy";
import type { Update } from "grammy/types";
import type { Config } from "./config.js";
import logger from "./logger.js";

const MAX_UPDATE_BYTES = 1_048_576;
const MAX_CONCURRENT_UPDATES = 16;

class UpdateProcessingQueue {
  private tail: Promise<void> = Promise.resolve();

  enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

function hasSecret(request: IncomingMessage, expected: string): boolean {
  const header = request.headers["x-telegram-bot-api-secret-token"];
  const supplied = Array.isArray(header) ? header[0] : header;
  if (!supplied) return false;
  const left = Buffer.from(supplied);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function readUpdate(request: IncomingMessage): Promise<Update> {
  return new Promise((resolve, reject) => {
    const contentLength = request.headers["content-length"];
    if (
      contentLength &&
      /^\d+$/.test(contentLength) &&
      Number(contentLength) > MAX_UPDATE_BYTES
    ) {
      request.resume();
      reject(new Error("payload_too_large"));
      return;
    }

    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    request.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > MAX_UPDATE_BYTES) {
        settled = true;
        reject(new Error("payload_too_large"));
        request.resume();
        return;
      }
      chunks.push(buffer);
    });
    request.on("end", () => {
      if (settled) return;
      try {
        const parsed: unknown = JSON.parse(
          Buffer.concat(chunks).toString("utf8"),
        );
        if (
          typeof parsed !== "object" ||
          parsed === null ||
          !("update_id" in parsed) ||
          typeof parsed.update_id !== "number" ||
          !Number.isSafeInteger(parsed.update_id)
        ) {
          throw new Error("invalid_update");
        }
        settled = true;
        resolve(parsed as Update);
      } catch {
        settled = true;
        reject(new Error("invalid_update"));
      }
    });
    request.on("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

function respond(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
  });
  response.end(body);
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  bot: Bot,
  secret: string,
  readinessCheck: () => Promise<boolean>,
  activeUpdates: { count: number },
  updateQueue: UpdateProcessingQueue,
): Promise<void> {
  const path = new URL(request.url ?? "/", "http://localhost").pathname;
  if (request.method === "GET" && path === "/live") {
    respond(response, 200, '{"status":"live"}');
    return;
  }
  if (request.method === "GET" && path === "/health") {
    try {
      const ready = await readinessCheck();
      respond(
        response,
        ready ? 200 : 503,
        ready ? '{"status":"ready"}' : '{"status":"unavailable"}',
      );
    } catch {
      respond(response, 503, '{"status":"unavailable"}');
    }
    return;
  }
  if (request.method !== "POST" || path !== "/telegram/webhook") {
    respond(response, 404, '{"error":"not_found"}');
    return;
  }
  if (!hasSecret(request, secret)) {
    request.resume();
    respond(response, 401, '{"error":"unauthorized"}');
    return;
  }
  if (activeUpdates.count >= MAX_CONCURRENT_UPDATES) {
    request.resume();
    respond(response, 503, '{"error":"temporarily_unavailable"}');
    return;
  }

  activeUpdates.count += 1;
  try {
    await updateQueue.enqueue(async () => {
      const update = await readUpdate(request);
      await bot.handleUpdate(update);
    });
    respond(response, 200, '{"ok":true}');
  } catch (error) {
    const errorCode = error instanceof Error ? error.message : "update_failed";
    const tooLarge = errorCode === "payload_too_large";
    respond(response, tooLarge ? 413 : 500, '{"error":"update_failed"}');
    if (!tooLarge && errorCode !== "invalid_update") {
      logger.error(
        { errorName: error instanceof Error ? error.name : "UnknownError" },
        "Webhook update failed; Telegram may retry it",
      );
    }
  } finally {
    activeUpdates.count -= 1;
  }
}

export async function startWebhookServer(
  bot: Bot,
  config: Config,
  readinessCheck: () => Promise<boolean>,
): Promise<Server> {
  const webhookUrl = config.webhookUrl;
  const secret = config.webhookSecret;
  if (!webhookUrl || !secret)
    throw new Error("Webhook URL and secret are required");

  const activeUpdates = { count: 0 };
  const updateQueue = new UpdateProcessingQueue();
  const server = createServer({ maxHeaderSize: 8_192 }, (request, response) => {
    const requestStartedAt = performance.now();
    response.once("finish", () => {
      logger.info(
        {
          req: { method: request.method },
          res: { statusCode: response.statusCode },
          responseTime: Math.round(performance.now() - requestStartedAt),
        },
        "request completed",
      );
    });
    void handleRequest(
      request,
      response,
      bot,
      secret,
      readinessCheck,
      activeUpdates,
      updateQueue,
    ).catch((error: unknown) => {
      logger.error({ err: error }, "Unhandled webhook request error");
      if (!response.headersSent)
        respond(response, 500, '{"error":"internal_error"}');
    });
  });
  server.maxConnections = 64;
  server.maxRequestsPerSocket = 100;
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, "0.0.0.0", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  try {
    await bot.api.setWebhook(webhookUrl, {
      secret_token: secret,
      allowed_updates: ["message", "callback_query"],
    });
  } catch (error) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw error;
  }
  return server;
}
