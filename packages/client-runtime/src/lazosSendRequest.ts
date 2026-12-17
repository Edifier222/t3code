import type { OrchestrationV2TurnItem, RuntimeRequestId } from "@t3tools/contracts";
import type { Reply } from "@t3tools/shared/replies";

type ToolCallItem = Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>;

/**
 * The tool call a pending approval is for. Claude's approval item and its tool call share the
 * native tool-use id, so the two are matched on `nativeItemRef`.
 */
export function findApprovalToolCall(
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
  requestId: RuntimeRequestId,
): ToolCallItem | null {
  const approval = turnItems.find(
    (item) => item.type === "approval_request" && item.requestId === requestId,
  );
  const ref = approval?.nativeItemRef;
  if (ref == null) return null;
  return (
    turnItems.find(
      (item): item is ToolCallItem =>
        item.type === "dynamic_tool" &&
        item.nativeItemRef?.driver === ref.driver &&
        item.nativeItemRef.nativeId === ref.nativeId,
    ) ?? null
  );
}

export interface SendRequestField {
  /** The tool input's own key, shown as is. */
  readonly key: string;
  /** `null` when the request leaves the field out. */
  readonly value: string | null;
  readonly mismatch: boolean;
}

export interface SendRequestCheck {
  readonly toolName: string | null;
  readonly toolMismatch: boolean;
  readonly fields: ReadonlyArray<SendRequestField>;
  readonly matches: boolean;
}

const GMAIL_REPLY_TOOL = "mcp__claude_ai_Gmail__reply";
const SLACK_SEND_TOOL = "mcp__claude_ai_Slack__slack_send_message";
const SLACK_DRAFT_TOOL = "mcp__claude_ai_Slack__slack_send_message_draft";
const GMAIL_RECIPIENTS = ["to", "cc", "bcc"] as const;
/** Fields the send brief passes that change nothing about who gets what. */
const HIDDEN_SAFE_FIELDS = new Set(["includeSignature"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const show = (value: unknown): string | null =>
  value === undefined || value === null
    ? null
    : typeof value === "string"
      ? value
      : JSON.stringify(value);

const isEmpty = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

const sameText = (value: unknown, expected: string) =>
  typeof value === "string" && value.trim() === expected.trim();

/**
 * Compares the tool call waiting for approval with the reply the person approved: the text after
 * trimming, and every recipient, channel and thread. Any field the send brief never passes counts
 * as a mismatch, so a hijacked send agent can't add one unseen.
 */
export function checkSendRequest(
  reply: Reply,
  toolName: string | null,
  input: unknown,
): SendRequestCheck {
  const slack = reply.source === "slack";
  const expectedTool = !slack
    ? GMAIL_REPLY_TOOL
    : reply.saveAsDraft === true
      ? SLACK_DRAFT_TOOL
      : SLACK_SEND_TOOL;
  const toolMismatch = toolName !== expectedTool;
  const record = isRecord(input) ? input : {};
  const field = (key: string, mismatch: boolean): SendRequestField => ({
    key,
    value: show(record[key]),
    mismatch,
  });
  const known: ReadonlyArray<SendRequestField> = slack
    ? [
        field("message", !sameText(record.message, reply.draft)),
        field("channel_id", record.channel_id !== reply.sourceRef),
        field("thread_ts", (record.thread_ts ?? undefined) !== reply.threadTs),
      ]
    : [
        field("body", !sameText(record.body, reply.draft)),
        ...GMAIL_RECIPIENTS.filter((key) => !isEmpty(record[key])).map((key) => field(key, true)),
        field("messageId", record.messageId !== reply.messageId),
        field("replyAll", (record.replyAll === true) !== (reply.replyAll === true)),
      ];
  const knownKeys = new Set(known.map((entry) => entry.key));
  const extra = Object.keys(record)
    .filter(
      (key) =>
        !knownKeys.has(key) &&
        !HIDDEN_SAFE_FIELDS.has(key) &&
        !(GMAIL_RECIPIENTS as ReadonlyArray<string>).includes(key),
    )
    .map((key) => field(key, true));
  const fields = [...known, ...extra];
  return {
    toolName,
    toolMismatch,
    fields,
    matches: !toolMismatch && isRecord(input) && fields.every((entry) => !entry.mismatch),
  };
}
