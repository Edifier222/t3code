import { OrchestratorMcpFailure } from "@t3tools/contracts";
import {
  LazosGmailConfig,
  Reply,
  ReplyInput,
  ReplySendReport,
  ReplyStatus,
} from "@t3tools/shared/replies";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";

import * as GmailService from "../../../lazos/GmailService.ts";
import * as RepliesService from "../../../lazos/RepliesService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  RepliesService.RepliesService,
  GmailService.GmailService,
  ThreadManagementService.ThreadManagementService,
];

/** Agents read untrusted mail, so they may not approve, edit or reopen: only the person can. */
export const ReplyAgentResolution = Schema.Struct({
  id: Schema.String,
  action: Schema.Literal("answered"),
});

const RepliesListTool = Tool.make("lazos_replies_list", {
  description:
    "List the person's LazOS Replies: messages to them, each with a draft reply waiting for approval. Returns open ones unless `status` says otherwise; a snooze that has ended counts as open.",
  parameters: Schema.Struct({ status: Schema.optional(ReplyStatus) }),
  success: Schema.Struct({ replies: Schema.Array(Reply) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "List replies")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ReplyUpsertTool = Tool.make("lazos_reply_upsert", {
  description:
    "Add a message that needs the person's reply (or an FYI with `kind: fyi`) to LazOS Replies, with a draft in their voice. Use a stable `id` per message. Sending the same `id` again keeps the person's status and draft; a later `receivedAt` (they wrote back) opens it again. Nothing is sent.",
  parameters: ReplyInput,
  success: Reply,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Add or update a reply")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ReplyResolveTool = Tool.make("lazos_reply_resolve", {
  description:
    "Mark a LazOS reply answered when the person already replied to it outside LazOS (their message is the latest in the thread). Approving, editing and other decisions are the person's own, in Replies.",
  parameters: ReplyAgentResolution,
  success: Reply,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Resolve a reply")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ReplySendReportTool = Tool.make("lazos_reply_send_report", {
  description:
    "Report the result of a LazOS send thread: what Gmail sent (`sentMessageId`, `sentBody` as Gmail returns it) or `error`. Only for the reply this thread was started to send.",
  parameters: Schema.Struct({ id: Schema.String, ...ReplySendReport.fields }),
  success: Reply,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Report a reply's send")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GmailSetupTool = Tool.make("lazos_gmail_setup", {
  description:
    "Set up LazOS Gmail: a scheduled task drafts Replies from new mail, and replies the person approves are sent. `instanceId` is a Claude Code instance with the Gmail connector. Re-run to change it; `enabled: false` pauses it.",
  parameters: Schema.Struct({
    instanceId: Schema.String,
    draftModel: Schema.optional(Schema.String),
    sendModel: Schema.optional(Schema.String),
    intervalMinutes: Schema.optional(Schema.Int).annotate({ description: "Default 5." }),
    enabled: Schema.optional(Schema.Boolean),
  }),
  success: LazosGmailConfig,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Set up LazOS Gmail")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const LazosRepliesToolkit = Toolkit.make(
  RepliesListTool,
  ReplyUpsertTool,
  ReplyResolveTool,
  ReplySendReportTool,
  GmailSetupTool,
);
