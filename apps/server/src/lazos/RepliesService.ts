/**
 * LazOS Replies on the server, for agents and scheduled tasks: they fill the list and read it here.
 * The list is one JSON file that the Replies page also edits, so every write is a short
 * read-check-write that keeps edits made elsewhere.
 */
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  isTimestamp,
  parseRepliesFile,
  REPLIES_FILE_NAME,
  type RepliesFile,
  type Reply,
  type ReplyInput,
  type ReplyResolution,
  resolveReply,
  serializeRepliesFile,
  upsertReply,
} from "@t3tools/shared/replies";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

export class RepliesFileError extends Schema.TaggedError<RepliesFileError>()("RepliesFileError", {
  path: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `The replies file ${this.path} ${this.detail}.`;
  }
}

export class ReplyRequestError extends Schema.TaggedError<ReplyRequestError>()(
  "ReplyRequestError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export class RepliesService extends Context.Service<
  RepliesService,
  {
    readonly path: string;
    readonly read: Effect.Effect<RepliesFile, RepliesFileError>;
    /** Adds a reply, or updates the one with the same id. */
    readonly upsert: (
      input: ReplyInput,
    ) => Effect.Effect<Reply, RepliesFileError | ReplyRequestError>;
    readonly resolve: (
      id: string,
      resolution: ReplyResolution,
    ) => Effect.Effect<Reply, RepliesFileError | ReplyRequestError>;
  }
>()("t3/lazos/RepliesService") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();

  const filePath = path.join(config.lazosDir, REPLIES_FILE_NAME);
  const lock = yield* Semaphore.make(1);

  const readText = fs.readFileString(filePath).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeed("")
          : Effect.fail(new RepliesFileError({ path: filePath, detail: "can't be read", cause })),
    }),
  );
  const parse = (text: string) => {
    const file = parseRepliesFile(text);
    return file === null
      ? Effect.fail(new RepliesFileError({ path: filePath, detail: "isn't a valid replies file" }))
      : Effect.succeed(file);
  };

  const read = readText.pipe(Effect.flatMap(parse));

  /** Write only if nobody wrote the file meanwhile; on a clash, start over from their version. */
  const updateOne = Effect.fn("RepliesService.updateOne")(function* (
    change: (file: RepliesFile, now: string) => Effect.Effect<Reply, ReplyRequestError>,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    for (let attempt = 0; ; attempt++) {
      const text = yield* readText;
      const file = yield* parse(text);
      const reply = yield* change(file, now);
      const contents = serializeRepliesFile({
        ...file,
        replies: { ...file.replies, [reply.id]: reply },
      });
      if ((yield* readText) !== text && attempt < 3) continue;
      yield* writeFileStringAtomically({ filePath, contents }).pipe(
        Effect.provide(context),
        Effect.mapError(
          (cause) => new RepliesFileError({ path: filePath, detail: "can't be written", cause }),
        ),
      );
      return reply;
    }
  }, lock.withPermits(1));

  const upsert: RepliesService["Service"]["upsert"] = Effect.fn("RepliesService.upsert")(
    function* (input) {
      if (input.id.trim() === "")
        return yield* new ReplyRequestError({ detail: "A reply needs an `id`." });
      if (!isTimestamp(input.receivedAt))
        return yield* new ReplyRequestError({ detail: "`receivedAt` must be an ISO 8601 time." });
      return yield* updateOne((file, now) =>
        Effect.succeed(upsertReply(file.replies[input.id], input, now)),
      );
    },
  );

  const resolve: RepliesService["Service"]["resolve"] = Effect.fn("RepliesService.resolve")(
    function* (id, resolution) {
      return yield* updateOne((file, now) => {
        const reply = file.replies[id];
        if (reply === undefined)
          return Effect.fail(new ReplyRequestError({ detail: `No reply with id ${id}.` }));
        const next = resolveReply(reply, resolution, now);
        return next === null
          ? Effect.fail(
              new ReplyRequestError({
                detail: "Snoozing needs `snoozedUntil` as an ISO 8601 time.",
              }),
            )
          : Effect.succeed(next);
      });
    },
  );

  return RepliesService.of({ path: filePath, read, upsert, resolve });
});

export const layer = Layer.effect(RepliesService, make);
