// Public surface of the core package — what apps/api and scripts may import.
export { config } from "./config";
export { answer, recordFeedback, type ChatRequest, type StreamEvent } from "./answer/answer";
export { runSync, type SyncScope } from "./ingest/sync";
export { sendFeedback, flushTraces } from "./trace";
export { sql } from "./db";
