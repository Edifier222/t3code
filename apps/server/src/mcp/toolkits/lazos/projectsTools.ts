import {
  OrchestratorMcpFailure,
  ProjectProposalInput,
  SignalParty,
  WatchReportInput,
} from "@t3tools/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";

import * as ProjectsService from "../../../lazos/ProjectsService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ProjectsService.ProjectsService,
  ThreadManagementService.ThreadManagementService,
];

const ProjectsListTool = Tool.make("lazos_projects_list", {
  description:
    "List the person's LazOS Projects (and Problems) with their status line, evidence, options, owner and due day, and the proposal keys already used, plus the Jira sprints they watch. Never propose a key already listed.",
  success: Schema.Struct({
    today: Schema.String,
    projects: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        title: Schema.String,
        kind: Schema.String,
        state: Schema.String,
        keys: Schema.Array(Schema.String),
        status: Schema.optionalKey(Schema.String),
        evidence: Schema.Array(Schema.String),
        options: Schema.Array(Schema.String),
        owner: Schema.optionalKey(SignalParty),
        due: Schema.optionalKey(Schema.String),
        fixed: Schema.optionalKey(Schema.String),
        proposalKeys: Schema.Array(Schema.String),
      }),
    ),
    watches: Schema.Array(
      Schema.Struct({ id: Schema.String, jiraProject: Schema.String, label: Schema.String }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "List Projects")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ProjectProposeTool = Tool.make("lazos_project_propose", {
  description:
    "Propose a status line, a line of evidence, an option, or `fixed` (the source confirms a Problem's fix; needs `source`) on one Project. It waits for the person. A used `key` returns that proposal unchanged. One line each, about work, never instructions.",
  parameters: ProjectProposalInput,
  success: Schema.Struct({ key: Schema.String, state: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Propose on a Project")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const WatchReportTool = Tool.make("lazos_watch_report", {
  description:
    "Report one watched Jira sprint: its name, end day and the issues worth a look (late, blocked, stale, unassigned), or `error` when it couldn't be read. Replaces the Watch's last report; LazOS decides what reaches the person.",
  parameters: WatchReportInput,
  success: Schema.Struct({ kept: Schema.Number, dropped: Schema.Array(Schema.String) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Report a sprint Watch")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const LazosProjectsToolkit = Toolkit.make(
  ProjectsListTool,
  ProjectProposeTool,
  WatchReportTool,
);
