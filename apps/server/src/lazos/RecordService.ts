/**
 * The LazOS Record on the server: everything finished, read on each request from Replies, Today,
 * Projects, the Board file and Ask. It stores only impact lines, proposals for them and saved reports
 * (`<lazosDir>/reports/`). Reports are built by plain code; nothing is sent anywhere.
 */
import type {
  ImpactProposal,
  ImpactProposalInput,
  RecordFile,
  RecordItem,
  RecordResolution,
  RecordView,
  ReportQuery,
  ReportRequest,
  ReportResult,
  SavedReport,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { BOARD_FILE_NAME, type BoardFile, parseBoardFile } from "@t3tools/shared/board";
import { localDayOf } from "@t3tools/shared/lazosBrain";
import {
  buildReport,
  collectRecord,
  isReportName,
  parseRecordFile,
  proposeImpact,
  RECORD_FILE_NAME,
  RECORD_LIMITS,
  recordView,
  reportFileName,
  REPORTS_DIR_NAME,
  requestRefusal,
  resolveRecord,
  serializeRecordFile,
  withImpacts,
} from "@t3tools/shared/lazosRecord";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as AskService from "./AskService.ts";
import * as ProjectsService from "./ProjectsService.ts";
import * as RepliesService from "./RepliesService.ts";
import * as TodayService from "./TodayService.ts";

export class RecordFileError extends Schema.TaggedError<RecordFileError>()("RecordFileError", {
  path: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `The Record file ${this.path} ${this.detail}.`;
  }
}

export class RecordRequestError extends Schema.TaggedError<RecordRequestError>()(
  "RecordRequestError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

type Failure = RecordFileError | RecordRequestError;

export class RecordService extends Context.Service<
  RecordService,
  {
    /** Every finished item, newest first, with impact lines (not capped; the view is). */
    readonly items: Effect.Effect<ReadonlyArray<RecordItem>, Failure>;
    readonly view: Effect.Effect<RecordView, Failure>;
    /** An agent's only way in: the line waits on the item until the person accepts it. */
    readonly propose: (
      input: ImpactProposalInput,
      proposedBy: string,
      /** The kind of agent, which the daily cap counts by. */
      agent: string,
    ) => Effect.Effect<ImpactProposal, Failure>;
    /** The person's decision, from the Record page. */
    readonly resolve: (resolution: RecordResolution) => Effect.Effect<RecordView, Failure>;
    /** A report built now from the Record, or a saved one; nothing is stored. */
    readonly report: (query: ReportQuery) => Effect.Effect<ReportResult, Failure>;
  }
>()("t3/lazos/RecordService") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const replies = yield* RepliesService.RepliesService;
  const today = yield* TodayService.TodayService;
  const projects = yield* ProjectsService.ProjectsService;
  const ask = yield* AskService.AskService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const filePath = path.join(config.lazosDir, RECORD_FILE_NAME);
  const reportsDir = path.join(config.lazosDir, REPORTS_DIR_NAME);
  const boardPath = path.join(config.boardDir, BOARD_FILE_NAME);
  const lock = yield* Semaphore.make(1);

  const fileError = (target: string, detail: string) => (cause?: unknown) =>
    new RecordFileError({ path: target, detail, cause });
  const refused = <A>(result: A | string): Effect.Effect<A, RecordRequestError> =>
    typeof result === "string"
      ? Effect.fail(new RecordRequestError({ detail: result }))
      : Effect.succeed(result);

  const readText = fs.readFileString(filePath).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeed("")
          : Effect.fail(fileError(filePath, "can't be read")(cause)),
    }),
  );
  const parse = (text: string) => {
    const file = parseRecordFile(text);
    return file === null
      ? Effect.fail(fileError(filePath, "isn't a valid Record file")())
      : Effect.succeed(file);
  };
  const read: Effect.Effect<RecordFile, RecordFileError> = readText.pipe(Effect.flatMap(parse));
  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  /** Write only if nobody wrote the file meanwhile; on a clash, start over from their version. */
  const updateFile = Effect.fn("RecordService.updateFile")(function* <A>(
    change: (file: RecordFile, now: string) => Effect.Effect<readonly [RecordFile, A], Failure>,
  ) {
    const now = yield* nowIso;
    for (let attempt = 0; ; attempt++) {
      const text = yield* readText;
      const file = yield* parse(text);
      const [next, result] = yield* change(file, now);
      if (next === file) return result;
      if ((yield* readText) !== text) {
        if (attempt < 3) continue;
        return yield* fileError(filePath, "kept changing while LazOS saved it; try again")();
      }
      yield* writeFileStringAtomically({
        filePath,
        contents: serializeRecordFile(next),
      }).pipe(Effect.provide(context), Effect.mapError(fileError(filePath, "can't be written")));
      return result;
    }
  }, lock.withPermits(1));

  /** The Board file as it is; read-only, so the Board's own service stays the only writer. */
  const readBoard: Effect.Effect<BoardFile, RecordFileError> = fs.readFileString(boardPath).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeed("")
          : Effect.fail(fileError(boardPath, "can't be read")(cause)),
    }),
    Effect.flatMap((text) => {
      const file = parseBoardFile(text);
      return file === null
        ? Effect.fail(fileError(boardPath, "isn't a valid board")())
        : Effect.succeed(file);
    }),
  );

  /** The Record's finished items without impact lines, and which sources couldn't be read. */
  const collect = Effect.gen(function* () {
    const unreadable: string[] = [];
    const orNull = <A, E>(name: string, effect: Effect.Effect<A, E>) =>
      effect.pipe(
        Effect.map((value): A | null => value),
        Effect.orElseSucceed(() => {
          unreadable.push(name);
          return null;
        }),
      );
    const repliesFile = yield* orNull("Replies", replies.read);
    const todayFile = yield* orNull("Today", today.read);
    const projectsView = yield* orNull("Projects", projects.view);
    const boardFile = yield* orNull("Board", readBoard);
    const askFile = yield* orNull("Ask", ask.read);
    const items = collectRecord({
      replies: repliesFile === null ? [] : Object.values(repliesFile.replies),
      todos: todayFile === null ? [] : Object.values(todayFile.items),
      projects:
        projectsView === null
          ? []
          : projectsView.projects
              .filter((project) => project.record.state === "closed")
              .map((project) => ({
                id: project.record.id,
                title: project.title,
                kind: project.record.kind,
                hat: project.record.hat,
                at: project.record.closedAt ?? project.record.updatedAt,
              })),
      cards: boardFile === null ? [] : Object.values(boardFile.cards),
      errands: askFile === null ? [] : Object.values(askFile.errands),
      answers: askFile === null ? [] : Object.values(askFile.answers),
    });
    return { items, unreadable, hats: todayFile?.hats ?? [] };
  });

  const itemsWith = (file: RecordFile) =>
    collect.pipe(Effect.map((found) => ({ ...found, items: withImpacts(found.items, file) })));

  const items: RecordService["Service"]["items"] = read.pipe(
    Effect.flatMap(itemsWith),
    Effect.map((found) => found.items),
  );

  const savedReports = Effect.gen(function* () {
    const names = yield* fs.readDirectory(reportsDir).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          cause.reason._tag === "NotFound"
            ? Effect.succeed([] as string[])
            : Effect.fail(fileError(reportsDir, "can't be read")(cause)),
      }),
    );
    const reports: SavedReport[] = [];
    for (const name of names.filter(isReportName)) {
      const info = yield* fs
        .stat(path.join(reportsDir, name))
        .pipe(Effect.orElseSucceed(() => undefined));
      if (info === undefined || info.type !== "File") continue;
      reports.push({
        name,
        savedAt: Option.match(info.mtime, {
          onNone: () => "",
          onSome: (date) => date.toISOString(),
        }),
        bytes: Number(info.size),
      });
    }
    return reports.sort(
      (a, b) => b.savedAt.localeCompare(a.savedAt) || b.name.localeCompare(a.name),
    );
  });

  const viewOf = Effect.fn("RecordService.viewOf")(function* (file: RecordFile) {
    const found = yield* itemsWith(file);
    return recordView({
      today: localDayOf(Date.parse(yield* nowIso)),
      items: found.items,
      hats: found.hats,
      reports: yield* savedReports,
      unreadable: found.unreadable,
    });
  });

  const view: RecordService["Service"]["view"] = read.pipe(Effect.flatMap(viewOf));

  const propose: RecordService["Service"]["propose"] = Effect.fn("RecordService.propose")(
    function* (input, proposedBy, agent) {
      // Only an item the Record shows can take a line.
      const known = new Set(
        (yield* collect).items.filter((item) => item.private !== true).map((item) => item.key),
      );
      return yield* updateFile((file, now) =>
        refused(proposeImpact(file, input, now, proposedBy, agent, known)).pipe(
          Effect.map((result) => [result.file, result.proposal] as const),
        ),
      );
    },
  );

  const checkedRequest = (
    request: ReportRequest,
    hats: ReadonlyArray<{ id: string; label: string }>,
  ) => refused(requestRefusal(request, hats) ?? request);

  const build = Effect.fn("RecordService.build")(function* (request: ReportRequest) {
    const file = yield* read;
    const found = yield* itemsWith(file);
    yield* checkedRequest(request, found.hats);
    const day = localDayOf(Date.parse(yield* nowIso));
    return { ...buildReport(found.items, request, found.hats, day), day };
  });

  const report: RecordService["Service"]["report"] = Effect.fn("RecordService.report")(
    function* (query) {
      if ("name" in query) {
        if (!isReportName(query.name))
          return yield* new RecordRequestError({ detail: "That isn't a saved report." });
        const markdown = yield* fs
          .readFileString(path.join(reportsDir, query.name))
          .pipe(
            Effect.mapError((cause) =>
              cause.reason._tag === "NotFound"
                ? new RecordRequestError({ detail: "That report is gone." })
                : fileError(reportsDir, "can't be read")(cause),
            ),
          );
        return { markdown, count: 0 };
      }
      const built = yield* build(query);
      return { markdown: built.markdown, count: built.count };
    },
  );

  const saveReport = Effect.fn("RecordService.saveReport")(function* (request: ReportRequest) {
    const built = yield* build(request);
    if (built.markdown.length > RECORD_LIMITS.reportBytes)
      return yield* new RecordRequestError({
        detail: "That report is too long to save; narrow the dates, Hat or kinds.",
      });
    const existing = yield* savedReports;
    if (existing.length >= RECORD_LIMITS.reports)
      return yield* new RecordRequestError({
        detail: `At most ${RECORD_LIMITS.reports} saved reports; delete one first.`,
      });
    yield* fs
      .makeDirectory(reportsDir, { recursive: true })
      .pipe(Effect.mapError(fileError(reportsDir, "can't be made")));
    const name = reportFileName(request, built.day, new Set(existing.map((entry) => entry.name)));
    yield* writeFileStringAtomically({
      filePath: path.join(reportsDir, name),
      contents: built.markdown,
    }).pipe(Effect.provide(context), Effect.mapError(fileError(reportsDir, "can't be written")));
  }, lock.withPermits(1));

  const deleteReport = Effect.fn("RecordService.deleteReport")(function* (name: string) {
    if (!isReportName(name))
      return yield* new RecordRequestError({ detail: "That isn't a saved report." });
    yield* fs
      .remove(path.join(reportsDir, name), { force: true })
      .pipe(Effect.mapError(fileError(reportsDir, "can't be changed")));
  }, lock.withPermits(1));

  const resolve: RecordService["Service"]["resolve"] = Effect.fn("RecordService.resolve")(
    function* (resolution) {
      switch (resolution.action) {
        case "report-save":
          yield* saveReport(resolution.request);
          return yield* view;
        case "report-delete":
          yield* deleteReport(resolution.name);
          return yield* view;
        default: {
          const known = new Set((yield* collect).items.map((item) => item.key));
          const file = yield* updateFile((current, now) =>
            refused(resolveRecord(current, resolution, now, known)).pipe(
              Effect.map((next) => [next, next] as const),
            ),
          );
          return yield* viewOf(file);
        }
      }
    },
  );

  return RecordService.of({ items, view, propose, resolve, report });
});

export const layer = Layer.effect(RecordService, make);
