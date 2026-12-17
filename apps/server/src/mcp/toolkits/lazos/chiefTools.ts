import {
  ChiefActInput,
  ChiefEntry,
  ChiefPostInput,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";

import * as ChiefService from "../../../lazos/ChiefService.ts";
import * as LazosAgentsService from "../../../lazos/LazosAgentsService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ChiefService.ChiefService,
  LazosAgentsService.LazosAgentsService,
  ThreadManagementService.ThreadManagementService,
];

const ChiefFeedTool = Tool.make("lazos_chief_feed", {
  description:
    "List the chief of staff's feed from the last week, newest first: what it noticed, recommended and already did, and the person's word on each (done, dismissed, undone). Never post or do again what is here.",
  success: Schema.Struct({ today: Schema.String, entries: Schema.Array(ChiefEntry) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "List the chief's feed")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ChiefPostTool = Tool.make("lazos_chief_post", {
  description:
    "Post to the person's Home feed: `noticed` (something they should know) or `recommend` (a suggestion; an `action` makes Home offer Do it). A `key` already used changes nothing. Past a dozen posts a day, posts fold into a daily digest. Chief of staff only.",
  parameters: ChiefPostInput,
  success: Schema.Struct({ id: Schema.String, kind: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Post to the chief's feed")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ChiefActTool = Tool.make("lazos_chief_act", {
  description:
    "Do one thing inside LazOS now, shown on Home under Already did with Undo: `todo` (an open To-do or Follow-up), `card` (a Board card; `start` puts it in To do, where its agent starts the work in a worktree), `status` (a Project's status line) or `note` (a Markdown prep note saved under the LazOS folder). Nothing here reaches another person. Refused while agents are paused, for a key already used, and past 20 a day. Chief of staff only.",
  parameters: ChiefActInput,
  success: Schema.Struct({ id: Schema.String, link: Schema.optional(Schema.String) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Act inside LazOS")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const LazosChiefToolkit = Toolkit.make(ChiefFeedTool, ChiefPostTool, ChiefActTool);
