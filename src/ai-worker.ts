import { AiProviderError, type AiTriageProvider } from "./ai.js";
import { retryDelayMs } from "./domain.js";
import type { TicketService } from "./tickets.js";

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(finish, ms);
    function finish(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    signal.addEventListener("abort", finish, { once: true });
  });
}

function safeErrorCode(error: unknown): string {
  if (error instanceof AiProviderError) return error.code;
  return error instanceof Error ? error.name : "ai_triage_error";
}

export async function runAiDraftWorker(
  tickets: TicketService,
  provider: AiTriageProvider,
  signal: AbortSignal,
  pollIntervalMs = 1_000,
): Promise<void> {
  while (!signal.aborted) {
    let job;
    try {
      job = await tickets.claimAiJob();
    } catch (error) {
      console.error("AI triage queue polling failed", {
        errorCode: safeErrorCode(error),
      });
      await wait(5_000, signal);
      continue;
    }
    if (!job) {
      await wait(pollIntervalMs, signal);
      continue;
    }

    try {
      const context = await tickets.getAiContext(job.ticket_id);
      if (
        !context ||
        context.latestRequesterMessageId !== job.source_message_id
      ) {
        await tickets.completeAiJob(job);
        continue;
      }
      const draft = await provider.createDraft(context.messages);
      await tickets.saveAiDraft(job, draft);
    } catch (error) {
      const errorCode = safeErrorCode(error);
      try {
        await tickets.retryAiJob(job, errorCode, retryDelayMs(job.attempts));
      } catch (retryError) {
        console.error("AI triage retry could not be recorded", {
          jobId: job.id,
          errorCode: safeErrorCode(retryError),
        });
      }
      console.error("AI triage failed; the job will be retried", {
        jobId: job.id,
        ticketId: job.ticket_id,
        attempt: job.attempts,
        errorCode,
      });
    }
  }
}
