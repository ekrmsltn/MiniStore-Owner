import { type AddressInfo } from "node:net";
import { Bot } from "grammy";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../src/config.js";
import { startWebhookServer } from "../src/webhook.js";

const config = {
  webhookUrl: "https://support.example/telegram/webhook",
  webhookSecret: "test_secret_0123456789abcdef0123456789",
  port: 0,
} as Config;

async function closeServer(
  server: Awaited<ReturnType<typeof startWebhookServer>>,
) {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

describe("webhook server", () => {
  const servers: Array<Awaited<ReturnType<typeof startWebhookServer>>> = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(closeServer));
  });

  it("reports liveness separately from database and worker readiness", async () => {
    const bot = new Bot("123:test-token");
    vi.spyOn(bot.api, "setWebhook").mockResolvedValue(true);
    let ready = false;
    const server = await startWebhookServer(bot, config, async () => ready);
    servers.push(server);
    const address = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const unhealthy = await fetch(`${baseUrl}/health`);
    expect(unhealthy.status).toBe(503);
    expect(await unhealthy.json()).toEqual({ status: "unavailable" });

    const live = await fetch(`${baseUrl}/live`);
    expect(live.status).toBe(200);
    expect(await live.json()).toEqual({ status: "live" });

    ready = true;
    const healthy = await fetch(`${baseUrl}/health`);
    expect(healthy.status).toBe(200);
    expect(await healthy.json()).toEqual({ status: "ready" });
  });

  it("rejects requests without the webhook secret and retries handler failures", async () => {
    const bot = new Bot("123:test-token");
    vi.spyOn(bot.api, "setWebhook").mockResolvedValue(true);
    const handleUpdate = vi
      .spyOn(bot, "handleUpdate")
      .mockRejectedValueOnce(new Error("temporary failure"))
      .mockResolvedValue(undefined);
    const server = await startWebhookServer(bot, config, async () => true);
    servers.push(server);
    const address = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${address.port}/telegram/webhook`;

    const unauthorized = await fetch(url, {
      method: "POST",
      body: JSON.stringify({ update_id: 1 }),
    });
    expect(unauthorized.status).toBe(401);
    expect(handleUpdate).not.toHaveBeenCalled();

    const failed = await fetch(url, {
      method: "POST",
      headers: {
        "x-telegram-bot-api-secret-token": config.webhookSecret,
      },
      body: JSON.stringify({ update_id: 1 }),
    });
    expect(failed.status).toBe(500);

    const retried = await fetch(url, {
      method: "POST",
      headers: {
        "x-telegram-bot-api-secret-token": config.webhookSecret,
      },
      body: JSON.stringify({ update_id: 1 }),
    });
    expect(retried.status).toBe(200);
    expect(handleUpdate).toHaveBeenCalledTimes(2);
  });

  it("serializes webhook updates and rejects excess queued updates retryably", async () => {
    const bot = new Bot("123:test-token");
    vi.spyOn(bot.api, "setWebhook").mockResolvedValue(true);
    let releaseUpdate!: () => void;
    const updateGate = new Promise<void>((resolve) => {
      releaseUpdate = resolve;
    });
    const handleUpdate = vi
      .spyOn(bot, "handleUpdate")
      .mockImplementation(async () => updateGate);
    const server = await startWebhookServer(bot, config, async () => true);
    servers.push(server);
    const address = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${address.port}/telegram/webhook`;
    const statuses: number[] = [];

    const responses = Array.from({ length: 17 }, () =>
      fetch(url, {
        method: "POST",
        headers: {
          "x-telegram-bot-api-secret-token": config.webhookSecret,
        },
        body: JSON.stringify({ update_id: 1 }),
      }).then((response) => {
        statuses.push(response.status);
        return response;
      }),
    );

    await vi.waitFor(() => expect(handleUpdate).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(statuses).toContain(503));
    expect(handleUpdate).toHaveBeenCalledTimes(1);
    releaseUpdate();
    const completed = await Promise.all(responses);

    expect(
      completed.filter((response) => response.status === 503),
    ).toHaveLength(1);
    expect(handleUpdate).toHaveBeenCalledTimes(16);
  });
});
