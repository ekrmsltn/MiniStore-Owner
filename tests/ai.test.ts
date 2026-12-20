import { afterEach, describe, expect, it, vi } from "vitest";
import { AiProviderError, AiTriageProvider } from "../src/ai.js";
import type { AiConfig } from "../src/config.js";

const config: AiConfig = {
  baseUrl: "https://ai.example/v1",
  apiKey: "test-key",
  model: "support-model",
};

function completion(content: unknown): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: JSON.stringify(content) } }],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("AI triage provider", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns validated staff-only triage and sends only ticket context and approved guidance", async () => {
    const fetcher = vi.fn(async () =>
      completion({
        category: "technical",
        priority: "normal",
        summary: "Requester cannot sign in.",
        draft: "Which error message do you see?",
      }),
    );
    const provider = new AiTriageProvider(
      config,
      "Approved login steps.",
      fetcher,
    );

    const result = await provider.createDraft([
      { senderRole: "requester", body: "I cannot sign in." },
    ]);

    expect(result).toEqual({
      category: "technical",
      priority: "normal",
      summary: "Requester cannot sign in.",
      draft: "Which error message do you see?",
    });
    const [, options] = fetcher.mock.calls[0] ?? [];
    const request = JSON.parse(String(options?.body)) as {
      messages: { content: string }[];
    };
    expect(request.messages[0]?.content).toContain("Never send a reply");
    expect(request.messages[1]?.content).toContain("Approved login steps.");
    expect(request.messages[1]?.content).toContain("I cannot sign in.");
    expect(fetcher.mock.calls[0]?.[0]).toBeInstanceOf(URL);
    expect(String(fetcher.mock.calls[0]?.[0])).toBe(
      "https://ai.example/v1/chat/completions",
    );
  });

  it("rejects malformed or out-of-range model output", async () => {
    const provider = new AiTriageProvider(
      config,
      "",
      vi.fn(async () =>
        completion({
          category: "grant_admin",
          priority: "high",
          summary: "Unsupported category",
          draft: "This should not be used.",
        }),
      ),
    );

    await expect(
      provider.createDraft([{ senderRole: "requester", body: "Help" }]),
    ).rejects.toMatchObject({ code: "provider_invalid_output" });
  });

  it("rejects oversized provider response bodies without parsing them", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("{}", {
          status: 200,
          headers: { "content-length": "1048577" },
        }),
    );
    const provider = new AiTriageProvider(config, "", fetcher);

    await expect(
      provider.createDraft([{ senderRole: "requester", body: "Help" }]),
    ).rejects.toMatchObject({
      code: "provider_response_too_large",
    } satisfies Partial<AiProviderError>);
  });
});
