import { OrchestratorMcpFailure } from "@t3tools/contracts";
import {
  LazosGmailConfig,
  LazosSetupCheck,
  LazosSetupRun,
  LazosSlackConfig,
  Reply,
  ReplyInput,
  ReplySendReport,
  ReplyStatus,
} from "@t3tools/shared/replies";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";

import * as LazosAgentsService from "../../../lazos/LazosAgentsService.ts";
import * as RepliesService from "../../../lazos/RepliesService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  RepliesService.RepliesService,
  LazosAgentsService.LazosAgentsService,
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
    "Report the result of a LazOS send thread, or `error`. Gmail: `sentMessageId` and `sentBody` as Gmail returns it. Slack: `sentMessageId` and `channelId` from the send's `message_context`, `threadTs` as passed, and `sentBody` as the text sent. Errands also need `to` (and `subject` for email) exactly as passed to send. Only for the reply this thread was started to send.",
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

const ReplyDraftUpdateTool = Tool.make("lazos_reply_draft_update", {
  description:
    "Give the new draft for the LazOS reply this polish thread was started for. Changes only that reply's draft; it stays open for the person to review.",
  parameters: Schema.Struct({ id: Schema.String, draft: Schema.String }),
  success: Reply,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Update a reply's draft")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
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

const SlackSetupTool = Tool.make("lazos_slack_setup", {
  description:
    "Set up LazOS Slack: a scheduled task drafts Replies from Slack messages to the person, and replies they approve are posted as them. `instanceId` is a Claude Code instance with the Slack connector; `userId` is the person's own Slack user id (from `slack_read_user_profile`). Re-run to change it; `enabled: false` pauses it.",
  parameters: Schema.Struct({
    instanceId: Schema.String,
    userId: Schema.String,
    draftModel: Schema.optional(Schema.String),
    sendModel: Schema.optional(Schema.String),
    intervalMinutes: Schema.optional(Schema.Int).annotate({ description: "Default 5." }),
    enabled: Schema.optional(Schema.Boolean),
  }),
  success: LazosSlackConfig,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Set up LazOS Slack")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SetupReportTool = Tool.make("lazos_setup_report", {
  description:
    "Report what LazOS's setup check found: for each source checked, `ok` and, when it failed, a one-line `detail`; `slackUserId` is the person's own Slack user id when Slack worked. Only for the setup this thread was started for; LazOS then sets up each source that worked.",
  parameters: Schema.Struct({
    gmail: Schema.optional(LazosSetupCheck),
    slack: Schema.optional(LazosSetupCheck),
    slackUserId: Schema.optional(Schema.String),
  }),
  success: LazosSetupRun,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Report LazOS setup")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const MeetingPrepScheduleTool = Tool.make("lazos_meeting_prep_schedule", {
  description:
    "Place LazOS's meeting-prep run before the next of these meetings (default 15 minutes before). Pass today's meetings from Calendar. The task stays on or off as the person set it in Scheduled tasks; it starts off. Returns null when no meeting is far enough ahead.",
  parameters: Schema.Struct({
    meetings: Schema.Array(
      Schema.Struct({
        id: Schema.String.annotate({ description: "Calendar event id." }),
        title: Schema.String,
        startsAt: Schema.String.annotate({ description: "ISO time with an offset." }),
      }),
    ),
    leadMinutes: Schema.optional(Schema.Int).annotate({ description: "Default 15." }),
  }),
  success: Schema.NullOr(Schema.Struct({ runAt: Schema.String, title: Schema.String })),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Schedule LazOS meeting prep")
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
  ReplyDraftUpdateTool,
  GmailSetupTool,
  SlackSetupTool,
  SetupReportTool,
  MeetingPrepScheduleTool,
);
