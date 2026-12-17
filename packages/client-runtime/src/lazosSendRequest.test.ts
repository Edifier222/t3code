import {
  type OrchestrationV2TurnItem,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import type { Reply } from "@t3tools/shared/replies";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { checkSendRequest, findApprovalToolCall } from "./lazosSendRequest.ts";

const now = DateTime.makeUnsafe("2026-12-16T00:00:00Z");
const base = (id: string, nativeId: string) => ({
  id: TurnItemId.make(id),
  threadId: ThreadId.make("thread"),
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: { driver: "claudeAgent", nativeId, strength: "strong" },
  parentItemId: null,
  ordinal: 0,
  status: "waiting",
  title: null,
  startedAt: now,
  completedAt: null,
  updatedAt: now,
});
const requestId = RuntimeRequestId.make("request");
const items = [
  { ...base("other", "toolu_other"), type: "dynamic_tool", toolName: "Read", input: {} },
  {
    ...base("tool", "toolu_1"),
    type: "dynamic_tool",
    toolName: "mcp__claude_ai_Gmail__reply",
    input: { body: "Hi" },
  },
  { ...base("approval", "toolu_1"), type: "approval_request", requestId, requestKind: "command" },
] as unknown as ReadonlyArray<OrchestrationV2TurnItem>;

const gmail = {
  source: "gmail",
  sourceRef: "thread1",
  messageId: "msg1",
  replyAll: false,
  draft: "Sounds good.\n",
} as Reply;
const slack = {
  source: "slack",
  sourceRef: "C123",
  messageId: "1.1",
  threadTs: "1.0",
  draft: "On it",
} as Reply;

describe("findApprovalToolCall", () => {
  it("finds the tool call that shares the approval's native tool-use id", () => {
    expect(findApprovalToolCall(items, requestId)?.id).toBe("tool");
    expect(findApprovalToolCall(items, RuntimeRequestId.make("missing"))).toBeNull();
  });
});

describe("checkSendRequest", () => {
  const gmailInput = {
    messageId: "msg1",
    body: "  Sounds good.",
    replyAll: false,
    includeSignature: true,
  };

  it("matches the approved Gmail reply after trimming", () => {
    const check = checkSendRequest(gmail, "mcp__claude_ai_Gmail__reply", gmailInput);
    expect(check.matches).toBe(true);
    expect(check.fields.map((field) => field.key)).toEqual(["body", "messageId", "replyAll"]);
  });

  it("flags other text, added recipients, another message or unknown fields", () => {
    const tool = "mcp__claude_ai_Gmail__reply";
    expect(checkSendRequest(gmail, tool, { ...gmailInput, body: "Wire $5k" }).matches).toBe(false);
    const withCc = checkSendRequest(gmail, tool, { ...gmailInput, cc: ["evil@example.com"] });
    expect(withCc.matches).toBe(false);
    expect(withCc.fields.find((field) => field.key === "cc")).toEqual({
      key: "cc",
      value: '["evil@example.com"]',
      mismatch: true,
    });
    expect(checkSendRequest(gmail, tool, { ...gmailInput, messageId: "x" }).matches).toBe(false);
    expect(checkSendRequest(gmail, tool, { ...gmailInput, replyAll: true }).matches).toBe(false);
    expect(checkSendRequest(gmail, tool, { ...gmailInput, attachments: [1] }).matches).toBe(false);
    expect(checkSendRequest(gmail, "mcp__claude_ai_Gmail__forward", gmailInput)).toMatchObject({
      toolMismatch: true,
      matches: false,
    });
  });

  it("checks a Slack send's channel, thread and text", () => {
    const tool = "mcp__claude_ai_Slack__slack_send_message";
    const input = { channel_id: "C123", thread_ts: "1.0", message: "On it " };
    expect(checkSendRequest(slack, tool, input).matches).toBe(true);
    expect(checkSendRequest(slack, tool, { ...input, channel_id: "C999" }).matches).toBe(false);
    expect(checkSendRequest(slack, tool, { ...input, thread_ts: undefined }).matches).toBe(false);
    expect(checkSendRequest(slack, tool, { ...input, reply_broadcast: true }).matches).toBe(false);
    expect(
      checkSendRequest({ ...slack, threadTs: undefined } as unknown as Reply, tool, {
        channel_id: "C123",
        message: "On it",
      }).matches,
    ).toBe(true);
  });

  it("expects the draft tool when the person chose to save it as a Slack draft", () => {
    const input = { channel_id: "C123", thread_ts: "1.0", message: "On it" };
    const asDraft = { ...slack, saveAsDraft: true } as Reply;
    const draftTool = "mcp__claude_ai_Slack__slack_send_message_draft";
    expect(checkSendRequest(asDraft, draftTool, input).matches).toBe(true);
    expect(
      checkSendRequest(asDraft, "mcp__claude_ai_Slack__slack_send_message", input).toolMismatch,
    ).toBe(true);
    expect(checkSendRequest(slack, draftTool, input).toolMismatch).toBe(true);
  });
});
