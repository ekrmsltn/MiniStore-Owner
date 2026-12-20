# AI triage and draft processing

AI is an asynchronous staff-assistance feature. It classifies and summarizes a ticket and drafts a possible reply; it is not an autonomous support agent. It cannot send messages to requesters or make authorization/urgency decisions.

## Processing flow

1. For a requester message, `TicketService.addRequesterMessage` creates an `ai_jobs` row in the same transaction that stores the message (unless the update is a duplicate or intake is blocked/rate-limited).
2. `src/ai-worker.ts` claims jobs using a lease. It obtains the latest conversation context (up to 10 messages) and verifies that the ticket is active and the source requester message remains the latest.
3. `src/ai.ts` sends the conversation and optional approved knowledge-base contents to the configured OpenAI-compatible `/chat/completions` endpoint.
4. The provider result is validated, stored in `ai_drafts`, and linked to the requester message it describes. Before saving, the service checks that the message is still current and the ticket is not resolved.
5. `/open` displays a current draft to staff as an internal suggestion. Staff must make the final decision and use `/reply` to send a response.

## Provider contract and safeguards

The provider must return JSON containing:

- `category`: `account`, `billing`, `technical`, `how_to`, `feedback`, or `other`;
- `priority`: `low`, `normal`, or `high`;
- `summary`: non-empty and at most 500 characters;
- `draft`: non-empty and at most 1800 characters.

The request uses a 20-second timeout, disables redirects, limits the response to 1 MiB, and requests JSON output. Optional knowledge-base input must be a regular file no larger than 32 KiB. The system prompt instructs the model to treat conversation text as untrusted, avoid unsupported claims/promises, and use a clarifying question when the supplied information is insufficient. These safeguards do not make AI output verified or authoritative; staff review is required.

## Configuration and failure behavior

Normal startup requires `AI_API_KEY` and `AI_MODEL`, even if the provider is temporarily unavailable. `AI_BASE_URL` defaults to the OpenAI-compatible API URL. Provider/network/validation failures are logged using a safe error code and the job is retried with exponential backoff capped at one hour. Intake, staff assignment, and message delivery continue independently while AI work retries.

## Data sent to the provider

Recent requester and staff message text plus the configured approved knowledge base are sent to the external provider. Do not put secrets or sensitive credentials in support conversations or knowledge content. Review the provider's data-retention and processing terms, and provide the requester disclosure required by your policies. The provider's retention is outside this application's ticket-retention controls.
