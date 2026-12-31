/** Normalized Bot-Box wire events (JSON). Shared by Worker, Runner, and clients. */

export type StreamDeltaEvent = {
  type: "delta";
  sessionId: string;
  agentId: string;
  text: string;
};

export type ToolCallEvent = {
  type: "tool_call";
  sessionId: string;
  agentId: string;
  callId: string;
  name: string;
  argumentsJson: string;
};

export type DoneEvent = {
  type: "done";
  sessionId: string;
  agentId: string;
  finishReason: "stop" | "length" | "tool_calls" | "error" | "cancelled";
};

export type ErrorEvent = {
  type: "error";
  sessionId?: string;
  agentId?: string;
  code: string;
  message: string;
};

export type QueueStatus = "pending" | "approved" | "running" | "done" | "failed" | "rejected";

export type QueueStatusEvent = {
  type: "queue_status";
  taskId: string;
  agentId: string;
  status: QueueStatus;
  detail?: string;
};

export type AgentMsgEvent = {
  type: "agent_msg";
  fromAgentId: string;
  toAgentId: string;
  messageId: string;
  body: string;
  createdAt: string;
};

export type FileMetaEvent = {
  type: "file_meta";
  fileId: string;
  agentId: string;
  name: string;
  size: number;
  sha256: string;
  owner: string;
};

/** One slice of a file. `dataBase64` is raw bytes, not a file path. */
export type FileChunkEvent = {
  type: "file_chunk";
  fileId: string;
  agentId: string;
  index: number;
  dataBase64: string;
  last: boolean;
};

export type WorkspaceEvent = {
  type: "workspace";
  agentId: string;
  path: string;
  label: string;
};

export type RunnerConnectionStatus = "disconnected" | "connecting" | "connected" | "error";

export type RunnerStatusEvent = {
  type: "runner_status";
  runnerId: string;
  status: RunnerConnectionStatus;
  detail?: string;
};

export type BotBoxEvent =
  | StreamDeltaEvent
  | ToolCallEvent
  | DoneEvent
  | ErrorEvent
  | QueueStatusEvent
  | AgentMsgEvent
  | FileMetaEvent
  | FileChunkEvent
  | WorkspaceEvent
  | RunnerStatusEvent;

export type ChatMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  name?: string;
  toolCallId?: string;
};

export type ChatStreamRequest = {
  sessionId: string;
  agentId: string;
  providerProfileId: string;
  messages: ChatMessage[];
  /** Optional model override for this turn. */
  model?: string;
  /** SessionHub / runner team (default `global`). */
  teamId?: string;
  /** Replay an in-flight turn from SessionHub instead of starting a new provider call. */
  resume?: boolean;
  /** Last SSE event id received by the client (`Last-Event-ID`). */
  lastEventId?: number;
};

export type PairingChallenge = {
  code: string;
  expiresAt: string;
};

export type PairingComplete = {
  deviceId: string;
  token: string;
};

export function isBotBoxEvent(value: unknown): value is BotBoxEvent {
  if (!value || typeof value !== "object") return false;
  const type = (value as { type?: unknown }).type;
  return (
    type === "delta" ||
    type === "tool_call" ||
    type === "done" ||
    type === "error" ||
    type === "queue_status" ||
    type === "agent_msg" ||
    type === "file_meta" ||
    type === "file_chunk" ||
    type === "workspace" ||
    type === "runner_status"
  );
}
