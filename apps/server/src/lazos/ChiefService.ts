/**
 * The chief of staff's feed and its hands. The chief posts what it noticed and recommends, and
 * acts alone only inside LazOS: an open To-do or Follow-up, a Board card, a Project status line or
 * a prep note. Each action is recorded with how to undo it; Home's Do it and Undo come back here.
 * Anything that writes outside LazOS is not an action here at all.
 */
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { type BoardCard, moveCard, newCardId } from "@t3tools/shared/board";
import { localDayOf } from "@t3tools/shared/lazosBrain";
import {
  actRefusal,
  applyResolution,
  type ChiefAction,
  type ChiefActInput,
  type ChiefEntry,
  type ChiefEntryOrigin,
  type ChiefFeed,
  chiefFeed,
  type ChiefFile,
  type ChiefPostInput,
  type ChiefResolution,
  type ChiefUndo,
  CHIEF_FILE_NAME,
  CHIEF_NOTES_DIR,
  noteFileName,
  parseChiefFile,
  postEntry,
  recordAct,
  resolutionStep,
  serializeChiefFile,
} from "@t3tools/shared/lazosChief";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as BoardService from "../board/BoardService.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as LazosControlService from "./LazosControlService.ts";
import * as ProjectsService from "./ProjectsService.ts";
import * as TodayService from "./TodayService.ts";

export class ChiefError extends Schema.TaggedError<ChiefError>()("ChiefError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

export class ChiefService extends Context.Service<
  ChiefService,
  {
    readonly feed: Effect.Effect<ChiefFeed, ChiefError>;
    /** `origin` comes from the calling thread, never from the model: see `ChiefEntry.origin`. */
    readonly post: (
      input: ChiefPostInput,
      origin: ChiefEntryOrigin,
    ) => Effect.Effect<ChiefEntry, ChiefError>;
    /** Does it now and records it with its Undo. Refused while agents are paused. */
    readonly act: (input: ChiefActInput, by: string) => Effect.Effect<ChiefEntry, ChiefError>;
    /** The person's Do it, Dismiss, Restore or Undo. */
    readonly resolve: (resolution: ChiefResolution) => Effect.Effect<ChiefFeed, ChiefError>;
  }
>()("t3/lazos/ChiefService") {}

const failed = (detail: string) => (cause: unknown) => new ChiefError({ detail, cause });

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const today = yield* TodayService.TodayService;
  const projects = yield* ProjectsService.ProjectsService;
  const board = yield* BoardService.BoardService;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const control = yield* LazosControlService.LazosControlService;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const filePath = path.join(config.lazosDir, CHIEF_FILE_NAME);
  const notesDir = path.join(config.lazosDir, CHIEF_NOTES_DIR);
  const lock = yield* Semaphore.make(1);

  const read = fs.readFileString(filePath).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeed("")
          : Effect.fail(failed(`${filePath} can't be read`)(cause)),
    }),
    Effect.flatMap((text) => {
      const file = parseChiefFile(text);
      return file === null
        ? Effect.fail(new ChiefError({ detail: `${filePath} isn't a valid chief file` }))
        : Effect.succeed(file);
    }),
  );

  const write = (file: ChiefFile, nowMs: number) =>
    writeFileStringAtomically({ filePath, contents: serializeChiefFile(file, nowMs) }).pipe(
      Effect.provide(context),
      Effect.mapError(failed(`${filePath} can't be written`)),
    );

  const clock = Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    return { nowMs, now: DateTime.formatIso(DateTime.makeUnsafe(nowMs)), day: localDayOf(nowMs) };
  });

  const newId = randomUuidV4.pipe(Effect.map((uuid) => `c-${uuid.slice(0, 12)}`));

  const refused = (detail: string) => Effect.fail(new ChiefError({ detail }));

  /** Carries out an action and returns how to take it back. */
  const perform = Effect.fn("ChiefService.perform")(function* (action: ChiefAction, by: string) {
    switch (action.type) {
      case "todo": {
        const proposed = yield* today
          .propose(action.todo, by)
          .pipe(Effect.mapError((error) => new ChiefError({ detail: error.message })));
        const item = yield* today
          .resolve({ action: "accept", id: proposed.id })
          .pipe(Effect.mapError((error) => new ChiefError({ detail: error.message })));
        return { undo: { type: "todo", itemId: item.id } satisfies ChiefUndo, link: "/today" };
      }
      case "card": {
        if (yield* board.inAgentFolder(action.projectId))
          return yield* refused("Cards can't run in a LazOS agent folder; pick another project.");
        // Its own worktree, never the person's checkout, and so the Board's agent settings too.
        const baseBranch = yield* board.defaultBaseBranch(action.projectId);
        if (baseBranch === null)
          return yield* refused(
            "That project isn't a git repository with a branch to start from, so the card can't get its own worktree.",
          );
        const stamp = DateTime.formatIso(yield* DateTime.now);
        const card: BoardCard = {
          id: newCardId(stamp, yield* randomUuidV4),
          title: action.title,
          details: action.details,
          column: action.start === true ? "todo" : "backlog",
          kind: action.kind ?? "eng",
          priority: action.priority ?? "normal",
          environmentId: yield* environment.getEnvironmentId,
          projectId: action.projectId,
          ticket: "",
          agent: action.agent ?? null,
          effort: "medium",
          plan: false,
          baseBranch,
          runtimeMode: "approval-required",
          runs: [],
          autoKey: "",
          createdAt: stamp,
          updatedAt: stamp,
        };
        yield* board
          .update((file) => ({ ...file, cards: { ...file.cards, [card.id]: card } }))
          .pipe(Effect.mapError(failed("The Board can't be written")));
        return { undo: { type: "card", cardId: card.id } satisfies ChiefUndo, link: "/board" };
      }
      case "status": {
        const file = yield* projects.read.pipe(Effect.mapError(failed("Projects can't be read")));
        const record = Object.hasOwn(file.projects, action.projectId)
          ? file.projects[action.projectId]
          : undefined;
        if (record === undefined) return yield* refused(`No Project ${action.projectId}.`);
        const key = `chief:${yield* randomUuidV4}`;
        const lift = (effect: Effect.Effect<unknown, { readonly message: string }>) =>
          effect.pipe(Effect.mapError((error) => new ChiefError({ detail: error.message })));
        yield* lift(
          projects.propose(
            {
              projectId: action.projectId,
              key,
              kind: "status",
              text: action.text,
              why: "The chief of staff set it.",
            },
            by,
            "chief",
          ),
        );
        yield* lift(projects.resolve({ action: "accept", id: action.projectId, key }));
        return {
          undo: {
            type: "status",
            projectId: action.projectId,
            ...(record.status === undefined ? {} : { previous: record.status.text }),
            text: action.text,
          } satisfies ChiefUndo,
          link: "/work",
        };
      }
      case "note": {
        const { day } = yield* clock;
        const suffix = (yield* randomUuidV4).slice(0, 6);
        const notePath = path.join(notesDir, noteFileName(day, action.title, suffix));
        yield* fs.makeDirectory(notesDir, { recursive: true }).pipe(
          Effect.andThen(
            writeFileStringAtomically({
              filePath: notePath,
              contents: `# ${action.title}\n\n${action.markdown.trim()}\n`,
            }).pipe(Effect.provide(context)),
          ),
          Effect.mapError(failed("The note can't be saved")),
        );
        return { undo: { type: "note", path: notePath } satisfies ChiefUndo, link: undefined };
      }
    }
  });

  const takeBack = Effect.fn("ChiefService.takeBack")(function* (undo: ChiefUndo) {
    switch (undo.type) {
      case "todo":
        yield* today
          .resolve({ action: "dismiss", id: undo.itemId })
          .pipe(Effect.mapError((error) => new ChiefError({ detail: error.message })));
        return;
      case "card": {
        const stamp = DateTime.formatIso(yield* DateTime.now);
        // A card no step has touched goes away; one with work on it moves to Closed.
        yield* board
          .update((file) => {
            const card = Object.hasOwn(file.cards, undo.cardId)
              ? file.cards[undo.cardId]
              : undefined;
            if (card === undefined || card.deletedAt !== undefined) return file;
            const next =
              card.runs.length === 0
                ? { ...card, deletedAt: stamp, updatedAt: stamp }
                : moveCard(card, "closed", stamp);
            return { ...file, cards: { ...file.cards, [card.id]: next } };
          })
          .pipe(Effect.mapError(failed("The Board can't be written")));
        return;
      }
      case "status": {
        const file = yield* projects.read.pipe(Effect.mapError(failed("Projects can't be read")));
        const current = Object.hasOwn(file.projects, undo.projectId)
          ? file.projects[undo.projectId]?.status?.text
          : undefined;
        if (current !== undo.text)
          return yield* refused(
            "The status line changed since the chief set it, so Undo would overwrite that change.",
          );
        yield* projects
          .resolve({ action: "status", id: undo.projectId, text: undo.previous ?? "" })
          .pipe(Effect.mapError((error) => new ChiefError({ detail: error.message })));
        return;
      }
      case "note": {
        // Only a note the chief saved in its own folder is ever removed.
        if (path.dirname(undo.path) !== notesDir) return yield* refused("That note is elsewhere.");
        yield* fs.remove(undo.path).pipe(
          Effect.catchTags({
            PlatformError: (cause) =>
              cause.reason._tag === "NotFound" ? Effect.void : Effect.fail(cause),
          }),
          Effect.mapError(failed("The note can't be removed")),
        );
        return;
      }
    }
  });

  const feed: ChiefService["Service"]["feed"] = Effect.gen(function* () {
    const { nowMs, day } = yield* clock;
    return chiefFeed(yield* read, day, nowMs);
  });

  const post: ChiefService["Service"]["post"] = Effect.fn("ChiefService.post")(function* (
    input,
    origin,
  ) {
    const { nowMs, now, day } = yield* clock;
    const change = postEntry(yield* read, input, now, day, yield* newId, origin);
    if (typeof change === "string") return yield* refused(change);
    if (change.repeated !== true) yield* write(change.file, nowMs);
    return change.entry;
  }, lock.withPermits(1));

  const act: ChiefService["Service"]["act"] = Effect.fn("ChiefService.act")(function* (input, by) {
    if (yield* control.paused)
      return yield* refused("LazOS agents are paused; post a recommendation instead.");
    const { nowMs, now, day } = yield* clock;
    const refusal = actRefusal(yield* read, input, day);
    if (refusal !== null) return yield* refused(refusal);
    const done = yield* perform(input.action, by);
    // Read again: the action may have taken a while.
    const change = recordAct(yield* read, input, done, now, day, yield* newId);
    yield* write(change.file, nowMs);
    return change.entry;
  }, lock.withPermits(1));

  const resolve: ChiefService["Service"]["resolve"] = Effect.fn("ChiefService.resolve")(function* (
    resolution,
  ) {
    const file = yield* read;
    const step = resolutionStep(file, resolution);
    if (typeof step === "string") return yield* refused(step);
    const ran = step.run === undefined ? undefined : yield* perform(step.run, "me");
    if (step.undo !== undefined) yield* takeBack(step.undo);
    const { nowMs, now, day } = yield* clock;
    const next = applyResolution(yield* read, resolution, now, ran);
    yield* write(next, nowMs);
    return chiefFeed(next, day, nowMs);
  }, lock.withPermits(1));

  return ChiefService.of({ feed, post, act, resolve });
});

export const layer = Layer.effect(ChiefService, make);
