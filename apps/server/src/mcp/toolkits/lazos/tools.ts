import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { Reply, ReplyInput, ReplyResolution, ReplyStatus } from "@t3tools/shared/replies";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";

import * as RepliesService from "../../../lazos/RepliesService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  RepliesService.RepliesService,
  ThreadManagementService.ThreadManagementService,
];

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
    "Record the person's decision on a LazOS reply: approve (with the final `draft`), dismiss (optional `dismissReason`), snooze (`snoozedUntil`, ISO time), edit the draft, or reopen. Only on the person's word. Approving does not send anything yet.",
  parameters: Schema.Struct({ id: Schema.String, ...ReplyResolution.fields }),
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

export const LazosRepliesToolkit = Toolkit.make(RepliesListTool, ReplyUpsertTool, ReplyResolveTool);
