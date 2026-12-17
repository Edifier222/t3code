/**
 * LazOS Today on the server: agents propose To-dos and Follow-ups and record today's meetings
 * through MCP; the Today page and Home read the file and resolve items through RPC. One JSON file,
 * so every write is a short read-check-write that keeps edits made elsewhere.
 */
import type { TodayFile, TodayItem, TodayMeeting, TodayProposalInput } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { localDayOf } from "@t3tools/shared/lazosBrain";
import {
  parseTodayFile,
  proposeItem,
  resolveToday,
  serializeTodayFile,
  setMeetings,
  signalFromProposal,
  TODAY_FILE_NAME,
  type TodayResolution,
} from "@t3tools/shared/lazosToday";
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

export class TodayFileError extends Schema.TaggedError<TodayFileError>()("TodayFileError", {
  path: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `The Today file ${this.path} ${this.detail}.`;
  }
}

export class TodayRequestError extends Schema.TaggedError<TodayRequestError>()(
  "TodayRequestError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export class TodayService extends Context.Service<
  TodayService,
  {
    readonly read: Effect.Effect<TodayFile, TodayFileError>;
    /** An agent's only way in: the item waits as `proposed` until the person accepts it. */
    readonly propose: (
      input: TodayProposalInput,
      proposedBy: string,
    ) => Effect.Effect<TodayItem, TodayFileError | TodayRequestError>;
    /**
     * Replaces the day's meetings with what the look-around read from Calendar. Meetings that
     * can't be stored are left out and named in `dropped`.
     */
    readonly setMeetings: (
      date: string,
      meetings: ReadonlyArray<TodayMeeting>,
    ) => Effect.Effect<
      { readonly meetings: ReadonlyArray<TodayMeeting>; readonly dropped: ReadonlyArray<string> },
      TodayFileError | TodayRequestError
    >;
    /** The person's decision, from the Today page or Home. */
    readonly resolve: (
      resolution: TodayResolution,
    ) => Effect.Effect<TodayItem, TodayFileError | TodayRequestError>;
  }
>()("t3/lazos/TodayService") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const brain = yield* BrainService.BrainService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const filePath = path.join(config.lazosDir, TODAY_FILE_NAME);
  const lock = yield* Semaphore.make(1);

  const readText = fs.readFileString(filePath).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeed("")
          : Effect.fail(new TodayFileError({ path: filePath, detail: "can't be read", cause })),
    }),
  );
  const parse = (text: string) => {
    const file = parseTodayFile(text);
    return file === null
      ? Effect.fail(new TodayFileError({ path: filePath, detail: "isn't a valid Today file" }))
      : Effect.succeed(file);
  };
  const read = readText.pipe(Effect.flatMap(parse));

  /** Write only if nobody wrote the file meanwhile; on a clash, start over from their version. */
  const updateFile = Effect.fn("TodayService.updateFile")(function* <A>(
    change: (
      file: TodayFile,
      now: string,
    ) => Effect.Effect<readonly [TodayFile, A], TodayRequestError>,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    for (let attempt = 0; ; attempt++) {
      const text = yield* readText;
      const file = yield* parse(text);
      const [next, result] = yield* change(file, now);
      if (next === file) return result;
      if ((yield* readText) !== text) {
        // Someone else keeps writing it; their version wins over a blind overwrite.
        if (attempt < 3) continue;
        return yield* new TodayFileError({
          path: filePath,
          detail: "kept changing while LazOS saved it; try again",
        });
      }
      yield* writeFileStringAtomically({ filePath, contents: serializeTodayFile(next, text) }).pipe(
        Effect.provide(context),
        Effect.mapError(
          (cause) => new TodayFileError({ path: filePath, detail: "can't be written", cause }),
        ),
      );
      return result;
    }
  }, lock.withPermits(1));

  const refused = <A>(result: A | string): Effect.Effect<A, TodayRequestError> =>
    typeof result === "string"
      ? Effect.fail(new TodayRequestError({ detail: result }))
      : Effect.succeed(result);

  const propose: TodayService["Service"]["propose"] = Effect.fn("TodayService.propose")(
    function* (input, proposedBy) {
      const links = yield* brain.linkSignal(
        signalFromProposal(input, DateTime.formatIso(yield* DateTime.now)),
      );
      return yield* updateFile((file, now) =>
        refused(proposeItem(file, input, now, links, proposedBy)).pipe(
          Effect.map((result) => [result.file, result.item] as const),
        ),
      );
    },
  );

  const meetings: TodayService["Service"]["setMeetings"] = (date, list) =>
    updateFile((file, now) =>
      refused(setMeetings(file, date, list, now, localDayOf(Date.parse(now)))).pipe(
        Effect.map(
          (result) =>
            [
              result.file,
              { meetings: result.file.meetings?.list ?? [], dropped: result.dropped },
            ] as const,
        ),
      ),
    );

  const resolve: TodayService["Service"]["resolve"] = Effect.fn("TodayService.resolve")(
    function* (resolution) {
      const suffix = (yield* Random.nextIntBetween(0, 36 ** 6)).toString(36).padStart(6, "0");
      return yield* updateFile((file, now) =>
        refused(resolveToday(file, resolution, now, `mine:${Date.parse(now)}-${suffix}`)).pipe(
          Effect.map((result) => [result.file, result.item] as const),
        ),
      );
    },
  );

  return TodayService.of({ read, propose, setMeetings: meetings, resolve });
});

export const layer = Layer.effect(TodayService, make);
