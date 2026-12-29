import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * The text of the last message the user typed into `threadId`, or null. Skips scheduled, webhook
 * and pull request wake-ups, messages from other chats or the server, and the Review tab's own
 * requests: each can carry text the user did not type. Reads the projection to stay out of upstream.
 */
export const latestUserMessageText = Effect.fn("ReviewSessions.latestUserMessageText")(function* (
  threadId: ThreadId,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly text: string | null }>`
    SELECT json_extract(payload_json, '$.text') AS text
    FROM orchestration_v2_projection_messages
    WHERE thread_id = ${threadId}
      AND role = 'user'
      AND json_extract(payload_json, '$.createdBy') = 'user'
      AND json_extract(payload_json, '$.scheduledTaskId') IS NULL
      AND json_extract(payload_json, '$.senderThreadId') IS NULL
      AND json_extract(payload_json, '$.notification') IS NULL
    ORDER BY created_at DESC, message_id DESC
    LIMIT 1
  `;
  return rows[0]?.text ?? null;
});
