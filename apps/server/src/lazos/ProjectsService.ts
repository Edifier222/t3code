/**
 * LazOS Projects on the server: agents propose status lines, evidence, options and fix
 * confirmations, and report sprint Watches, through MCP; the Projects page and Home read a view
 * and resolve through RPC. A Project is a Brain `project` entity; `projects.json` holds the rest.
 * Lateness is counted on the server's own day, so every client sees the same "team has it".
 */
import type {
  ProjectProposal,
  ProjectProposalInput,
  ProjectResolution,
  ProjectsFile,
  ProjectsView,
  TrailEntry,
  WatchReportInput,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { localDayOf, repliesLinkedTo } from "@t3tools/shared/lazosBrain";
import {
  buildTrail,
  isProjectId,
  parseProjectsFile,
  PROJECTS_FILE_NAME,
  projectsView,
  proposeOnProject,
  reportWatch,
  resolveProjects,
  serializeProjectsFile,
  teamOf,
  trackProject,
} from "@t3tools/shared/lazosProjects";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as BrainService from "./BrainService.ts";
import * as RepliesService from "./RepliesService.ts";
import * as TodayService from "./TodayService.ts";

export class ProjectsFileError extends Schema.TaggedError<ProjectsFileError>()(
  "ProjectsFileError",
  { path: Schema.String, detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `The Projects file ${this.path} ${this.detail}.`;
  }
}

export class ProjectsRequestError extends Schema.TaggedError<ProjectsRequestError>()(
  "ProjectsRequestError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

type Failure = ProjectsFileError | ProjectsRequestError;

export class ProjectsService extends Context.Service<
  ProjectsService,
  {
    readonly read: Effect.Effect<ProjectsFile, ProjectsFileError>;
    readonly view: Effect.Effect<ProjectsView, Failure>;
    /** An agent's only way in: it waits on the Project until the person decides. */
    readonly propose: (
      input: ProjectProposalInput,
      proposedBy: string,
      /** The kind of agent, which the daily cap counts by. */
      agent: string,
    ) => Effect.Effect<ProjectProposal, Failure>;
    /** The Watch agent's read of a sprint, or why it failed. */
    readonly report: (
      input: WatchReportInput,
    ) => Effect.Effect<{ readonly kept: number; readonly dropped: ReadonlyArray<string> }, Failure>;
    /** The person's decision, from the Projects page or Home. */
    readonly resolve: (resolution: ProjectResolution) => Effect.Effect<ProjectsView, Failure>;
    readonly trail: (id: string) => Effect.Effect<ReadonlyArray<TrailEntry>, Failure>;
  }
>()("t3/lazos/ProjectsService") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const brain = yield* BrainService.BrainService;
  const today = yield* TodayService.TodayService;
  const replies = yield* RepliesService.RepliesService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const filePath = path.join(config.lazosDir, PROJECTS_FILE_NAME);
  const lock = yield* Semaphore.make(1);

  const fileError = (detail: string) => (cause?: unknown) =>
    new ProjectsFileError({ path: filePath, detail, cause });
  const refused = <A>(result: A | string): Effect.Effect<A, ProjectsRequestError> =>
    typeof result === "string"
      ? Effect.fail(new ProjectsRequestError({ detail: result }))
      : Effect.succeed(result);
  const brainFailure = (error: BrainService.BrainFileError | BrainService.BrainRequestError) =>
    error._tag === "BrainRequestError"
      ? new ProjectsRequestError({ detail: error.detail })
      : new ProjectsFileError({ path: error.path, detail: error.detail });

  const readText = fs.readFileString(filePath).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeed("")
          : Effect.fail(fileError("can't be read")(cause)),
    }),
  );
  const parse = (text: string) => {
    const file = parseProjectsFile(text);
    return file === null
      ? Effect.fail(fileError("isn't a valid Projects file")())
      : Effect.succeed(file);
  };
  const read = readText.pipe(Effect.flatMap(parse));
  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  /** Write only if nobody wrote the file meanwhile; on a clash, start over from their version. */
  const updateFile = Effect.fn("ProjectsService.updateFile")(function* <A>(
    change: (file: ProjectsFile, now: string) => Effect.Effect<readonly [ProjectsFile, A], Failure>,
  ) {
    const now = yield* nowIso;
    for (let attempt = 0; ; attempt++) {
      const text = yield* readText;
      const file = yield* parse(text);
      const [next, result] = yield* change(file, now);
      if (next === file) return result;
      if ((yield* readText) !== text) {
        if (attempt < 3) continue;
        return yield* fileError("kept changing while LazOS saved it; try again")();
      }
      yield* writeFileStringAtomically({
        filePath,
        contents: serializeProjectsFile(next, text),
      }).pipe(Effect.provide(context), Effect.mapError(fileError("can't be written")));
      return result;
    }
  }, lock.withPermits(1));

  const brainProjects = brain.list("project").pipe(Effect.mapError(brainFailure));
  // A Brain that can't list people just means nobody counts as the team.
  const team = brain.list("person").pipe(
    Effect.map(teamOf),
    Effect.orElseSucceed(() => teamOf([])),
  );
  const serverDay = nowIso.pipe(Effect.map((now) => localDayOf(Date.parse(now))));

  const viewOf = Effect.fn("ProjectsService.viewOf")(function* (file: ProjectsFile) {
    return projectsView(file, yield* brainProjects, yield* team, yield* serverDay);
  });

  const view: ProjectsService["Service"]["view"] = read.pipe(Effect.flatMap(viewOf));

  const propose: ProjectsService["Service"]["propose"] = Effect.fn("ProjectsService.propose")(
    function* (input, proposedBy, agent) {
      const projects = yield* brainProjects;
      if (!projects.some((entity) => entity.id === input.projectId))
        return yield* new ProjectsRequestError({
          detail: `No Project with id ${input.projectId}. Call lazos_projects_list for the ids.`,
        });
      return yield* updateFile((file, now) =>
        refused(proposeOnProject(file, input, now, proposedBy, agent)).pipe(
          Effect.map((result) => [result.file, result.proposal] as const),
        ),
      );
    },
  );

  const report: ProjectsService["Service"]["report"] = (input) =>
    updateFile((file, now) =>
      refused(reportWatch(file, input, now)).pipe(
        Effect.map(
          (result) => [result.file, { kept: result.kept, dropped: result.dropped }] as const,
        ),
      ),
    );

  // Only actions that name a Hat read Today, so the rest work while today.json can't be read.
  const hats = today.read.pipe(
    Effect.map((file) => file.hats.map((hat) => hat.id)),
    Effect.mapError((error) => new ProjectsFileError({ path: error.path, detail: error.detail })),
  );

  const resolve: ProjectsService["Service"]["resolve"] = Effect.fn("ProjectsService.resolve")(
    function* (resolution) {
      const namesHat =
        (resolution.action === "hat" ||
          resolution.action === "add" ||
          resolution.action === "watch-add") &&
        resolution.hat !== undefined &&
        resolution.hat !== "";
      const hatIds = namesHat ? yield* hats : [];
      if (resolution.action === "add") {
        if (namesHat && !hatIds.includes(resolution.hat ?? ""))
          return yield* new ProjectsRequestError({ detail: `No Hat \`${resolution.hat}\`.` });
        // A Projects file that can't be written would leave the Brain project untracked.
        yield* read;
        // The person's own Project: it goes straight into the Brain, no review.
        const [id] = yield* brain
          .apply({ type: "create", kind: "project", title: resolution.title })
          .pipe(Effect.mapError(brainFailure));
        if (id === undefined || !isProjectId(id))
          return yield* new ProjectsRequestError({ detail: "The Brain didn't make that Project." });
        const file = yield* updateFile((current, now) => {
          const next = trackProject(current, id, resolution.kind, resolution.hat, now);
          return Effect.succeed([next, next] as const);
        });
        return yield* viewOf(file);
      }
      const ids = new Set((yield* brainProjects).map((entity) => entity.id));
      const suffix = (yield* Random.nextIntBetween(0, 36 ** 6)).toString(36).padStart(6, "0");
      const file = yield* updateFile((current, now) =>
        refused(
          resolveProjects(current, resolution, {
            now,
            hats: hatIds,
            exists: (id) => ids.has(id),
            newId: `${Date.parse(now)}-${suffix}`,
          }),
        ).pipe(Effect.map((next) => [next, next] as const)),
      );
      return yield* viewOf(file);
    },
  );

  const trail: ProjectsService["Service"]["trail"] = Effect.fn("ProjectsService.trail")(
    function* (id) {
      const entity = yield* brain.get(id).pipe(Effect.mapError(brainFailure));
      if (entity.kind !== "project")
        return yield* new ProjectsRequestError({ detail: `${id} isn't a Project.` });
      const related = yield* brain.related(entity).pipe(Effect.mapError(brainFailure));
      // A source that can't be read leaves its part of the Trail out rather than failing it.
      const replyList = yield* replies.read.pipe(
        Effect.map((file) => repliesLinkedTo(entity, Object.values(file.replies)).slice(0, 50)),
        Effect.orElseSucceed(() => []),
      );
      const todayItems = yield* today.read.pipe(
        Effect.map((file) => Object.values(file.items)),
        Effect.orElseSucceed(() => []),
      );
      const file = yield* read;
      return buildTrail({
        entity,
        related,
        replies: replyList,
        todayItems,
        record: Object.hasOwn(file.projects, id) ? file.projects[id] : undefined,
        watches: Object.values(file.watches),
        keys: entity.keys,
      });
    },
  );

  return ProjectsService.of({ read, view, propose, report, resolve, trail });
});

export const layer = Layer.effect(ProjectsService, make);
