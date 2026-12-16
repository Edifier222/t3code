import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ProjectsService from "../../../lazos/ProjectsService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { LazosProjectsToolkit } from "./projectsTools.ts";

const requireProjects = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (!scope.capabilities.has("orchestration"))
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential cannot use Projects.",
    });
  return yield* ProjectsService.ProjectsService;
});

const toFailure = (
  error: ProjectsService.ProjectsFileError | ProjectsService.ProjectsRequestError,
) =>
  error._tag === "ProjectsRequestError"
    ? new OrchestratorMcpFailure({ code: "invalid_request", message: error.detail })
    : unavailable();

const handlers = {
  lazos_projects_list: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const projects = yield* requireProjects;
      const view = yield* projects.view.pipe(Effect.mapError(toFailure));
      return {
        today: view.today,
        projects: view.projects.map(({ title, keys, record }) => ({
          id: record.id,
          title,
          kind: record.kind,
          state: record.state,
          keys,
          ...(record.status === undefined ? {} : { status: record.status.text }),
          evidence: record.evidence.map((note) => note.text),
          options: record.options.map((note) => note.text),
          ...(record.owner === undefined ? {} : { owner: record.owner }),
          ...(record.due === undefined ? {} : { due: record.due }),
          ...(record.fixed === undefined ? {} : { fixed: record.fixed.text }),
          proposalKeys: record.proposals.map((proposal) => proposal.key),
        })),
        watches: view.watches.map(({ watch }) => ({
          id: watch.id,
          jiraProject: watch.jiraProject,
          label: watch.label,
        })),
      };
    }),
  ),
  // Writes only proposals; the person's accept is what changes a Project.
  lazos_project_propose: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const projects = yield* requireProjects;
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const proposal = yield* projects
        .propose(input, scope.thread?.threadId ?? "agent")
        .pipe(Effect.mapError(toFailure));
      return { key: proposal.key, state: proposal.state };
    }),
  ),
  lazos_watch_report: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const projects = yield* requireProjects;
      const result = yield* projects.report(input).pipe(Effect.mapError(toFailure));
      return { kept: result.kept, dropped: [...result.dropped] };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof LazosProjectsToolkit.tools>;

export const layer = McpToolAccess.toLayer(LazosProjectsToolkit, handlers);
