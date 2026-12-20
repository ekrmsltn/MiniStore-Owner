import { describe, expect, it, vi } from "vitest";
import { runAiDraftWorker } from "../src/ai-worker.js";
import type { AiTriageProvider } from "../src/ai.js";
import type { AiJob, TicketService } from "../src/tickets.js";

const job: AiJob = {
  id: "1",
  ticket_id: "8",
  source_message_id: "25",
  lease_token: "lease",
  attempts: 1,
};

describe("AI draft worker", () => {
  it("does not ask the provider to process a superseded requester message", async () => {
    const controller = new AbortController();
    const tickets = {
      claimAiJob: vi.fn().mockResolvedValue(job),
      getAiContext: vi.fn().mockResolvedValue({
        latestRequesterMessageId: "26",
        messages: [{ senderRole: "requester", body: "A newer request" }],
      }),
      completeAiJob: vi.fn(async () => controller.abort()),
    } as unknown as TicketService;
    const provider = {
      createDraft: vi.fn(),
    } as unknown as AiTriageProvider;

    await runAiDraftWorker(tickets, provider, controller.signal);

    expect(tickets.completeAiJob).toHaveBeenCalledWith(job);
    expect(provider.createDraft).not.toHaveBeenCalled();
  });

  it("persists a suggestion without sending it when the source is current", async () => {
    const controller = new AbortController();
    const draft = {
      category: "how_to",
      priority: "low",
      summary: "Needs instructions.",
      draft: "What are you trying to do?",
    } as const;
    const tickets = {
      claimAiJob: vi.fn().mockResolvedValue(job),
      getAiContext: vi.fn().mockResolvedValue({
        latestRequesterMessageId: "25",
        messages: [{ senderRole: "requester", body: "Help me." }],
      }),
      saveAiDraft: vi.fn(async () => {
        controller.abort();
        return true;
      }),
    } as unknown as TicketService;
    const provider = {
      createDraft: vi.fn().mockResolvedValue(draft),
    } as unknown as AiTriageProvider;

    await runAiDraftWorker(tickets, provider, controller.signal);

    expect(provider.createDraft).toHaveBeenCalledWith([
      { senderRole: "requester", body: "Help me." },
    ]);
    expect(tickets.saveAiDraft).toHaveBeenCalledWith(job, draft);
  });
});
