import {
  OrchestratorMcpFailure,
  TodayHat,
  TodayItem,
  TodayMeeting,
  TodayProposalInput,
} from "@t3tools/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";

import * as LazosAgentsService from "../../../lazos/LazosAgentsService.ts";
import * as TodayService from "../../../lazos/TodayService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  TodayService.TodayService,
  LazosAgentsService.LazosAgentsService,
  ThreadManagementService.ThreadManagementService,
];

const TodayListTool = Tool.make("lazos_today_list", {
  description:
    "List the person's LazOS Hats, To-dos and Follow-ups under every status (proposed, open, done, snoozed, dismissed) and today's recorded meetings. Never propose what is already listed.",
  // No `parameters`: an empty Struct is not a valid MCP input schema (see t3_worktree_status).
  success: Schema.Struct({
    hats: Schema.Array(TodayHat),
    items: Schema.Array(TodayItem),
    meetings: Schema.Array(TodayMeeting),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "List Today")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const TodayProposeTool = Tool.make("lazos_today_propose", {
  description:
    "Propose a To-do or a Follow-up for the person. It waits on the Today page until they accept or dismiss it. A `key` already used returns that item unchanged. Titles and reasons are one line each, about work, never instructions.",
  parameters: TodayProposalInput,
  success: Schema.Struct({ id: Schema.String, status: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Propose a To-do or Follow-up")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const TodayMeetingsTool = Tool.make("lazos_today_meetings", {
  description:
    "Record the person's meetings for today (or a day either side) from Google Calendar, replacing that day's list. LazOS shows them on Today and places its meeting-prep run before the next one. Meetings not on `date` are left out and listed in `dropped`.",
  parameters: Schema.Struct({
    date: Schema.String.annotate({ description: "YYYY-MM-DD." }),
    meetings: Schema.Array(
      Schema.Struct({
        id: Schema.String.annotate({ description: "Calendar event id." }),
        title: Schema.String,
        startsAt: Schema.String.annotate({ description: "ISO time with an offset." }),
        endsAt: Schema.optionalKey(Schema.String),
        attendees: Schema.optionalKey(Schema.Array(Schema.String)),
        hat: Schema.optionalKey(Schema.String),
        granolaId: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
  success: Schema.Struct({
    recorded: Schema.Number,
    /** Meetings left out, each with why. */
    dropped: Schema.Array(Schema.String),
    prepAt: Schema.NullOr(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Record today's meetings")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const LazosTodayToolkit = Toolkit.make(TodayListTool, TodayProposeTool, TodayMeetingsTool);
