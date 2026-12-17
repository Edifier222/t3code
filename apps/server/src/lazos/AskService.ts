/**
 * LazOS Ask on the server: the Ask thread starts errands, saves research answers and reads SOPs
 * through MCP; the Ask page and Home read the file and resolve it through RPC. One JSON file, so
 * every write is a short read-check-write that keeps edits made elsewhere.
 */
import type {
  Answer,
  AnswerInput,
  AskFile,
  AskResolution,
  Errand,
  ErrandInput,
  Reply,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  ASK_FILE_NAME,
  answerReadsSops,
  checkRecipient,
  createErrand,
  markNotified,
  markSopRead,
  parseAskFile,
  recipientKey,
  resolveAsk,
  saveAnswer,
  searchAnswers,
  serializeAskFile,
  syncErrands,
} from "@t3tools/shared/lazosAsk";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as NodeOS from "node:os";

import * as ServerConfig from "../config.ts";
import { askRoots } from "./agentWorkspaces.ts";
import * as BrainService from "./BrainService.ts";
import * as RepliesService from "./RepliesService.ts";

export class AskFileError extends Schema.TaggedError<AskFileError>()("AskFileError", {
  path: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `The Ask file ${this.path} ${this.detail}.`;
  }
}

export class AskRequestError extends Schema.TaggedError<AskRequestError>()("AskRequestError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

export interface SopMatch {
  readonly path: string;
  readonly snippet: string;
}

type AskError = AskFileError | AskRequestError;

export class AskService extends Context.Service<
  AskService,
  {
    readonly read: Effect.Effect<AskFile, AskFileError>;
    /**
     * Drafts the errand's message in Replies; nothing is sent until the person approves it. `why`
     * says where it came from when that isn't the Ask thread.
     */
    readonly createErrand: (
      input: ErrandInput,
      threadId: string,
      why?: ReadonlyArray<string>,
    ) => Effect.Effect<{ readonly errand: Errand; readonly reply: Reply }, AskError>;
    readonly saveAnswer: (input: AnswerInput, threadId: string) => Effect.Effect<Answer, AskError>;
    /** An answer built on SOPs marks the thread that reads it, as reading the SOP would. */
    readonly searchAnswers: (
      query: string,
      threadId: string,
    ) => Effect.Effect<ReadonlyArray<Answer>, AskError>;
    readonly searchSops: (
      query: string,
      threadId: string,
    ) => Effect.Effect<ReadonlyArray<SopMatch>, AskError>;
    readonly readSop: (
      relativePath: string,
      threadId: string,
    ) => Effect.Effect<{ readonly path: string; readonly text: string }, AskError>;
    /** The person's decision; closing or reopening an errand also moves its unsent draft. */
    readonly resolve: (resolution: AskResolution) => Effect.Effect<AskFile, AskError>;
    /** Links answers that arrived in Replies; returns the errands whose person waits to be told. */
    readonly sync: Effect.Effect<
      ReadonlyArray<Errand>,
      AskFileError | RepliesService.RepliesFileError
    >;
    readonly markNotified: (ids: ReadonlyArray<string>) => Effect.Effect<void, AskError>;
  }
>()("t3/lazos/AskService") {}

/** What one SOP search reads and returns. */
const SOP_LIMITS = {
  files: 800,
  depth: 8,
  fileBytes: 256 * 1024,
  results: 10,
  snippetChars: 240,
  readChars: 60_000,
} as const;
const SOP_TEXT = /\.(md|markdown|txt|csv)$/i;

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const replies = yield* RepliesService.RepliesService;
  const brain = yield* BrainService.BrainService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const filePath = path.join(config.lazosDir, ASK_FILE_NAME);
  const { sopRoot } = askRoots(NodeOS.homedir());
  const lock = yield* Semaphore.make(1);

  const readText = fs.readFileString(filePath).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeed("")
          : Effect.fail(new AskFileError({ path: filePath, detail: "can't be read", cause })),
    }),
  );
  const parse = (text: string) => {
    const file = parseAskFile(text);
    return file === null
      ? Effect.fail(new AskFileError({ path: filePath, detail: "isn't a valid Ask file" }))
      : Effect.succeed(file);
  };
  const read = readText.pipe(Effect.flatMap(parse));

  /** Write only if nobody wrote the file meanwhile; on a clash, start over from their version. */
  const updateFile = Effect.fn("AskService.updateFile")(function* <A, E>(
    change: (file: AskFile, now: string) => Effect.Effect<readonly [AskFile, A], E>,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    for (let attempt = 0; ; attempt++) {
      const text = yield* readText;
      const file = yield* parse(text);
      const [next, result] = yield* change(file, now);
      if (next === file) return result;
      if ((yield* readText) !== text) {
        if (attempt < 3) continue;
        return yield* new AskFileError({
          path: filePath,
          detail: "kept changing while LazOS saved it; try again",
        });
      }
      yield* writeFileStringAtomically({ filePath, contents: serializeAskFile(next) }).pipe(
        Effect.provide(context),
        Effect.mapError(
          (cause) => new AskFileError({ path: filePath, detail: "can't be written", cause }),
        ),
      );
      return result;
    }
  }, lock.withPermits(1));

  const refused = <A>(result: A | string): Effect.Effect<A, AskRequestError> =>
    typeof result === "string"
      ? Effect.fail(new AskRequestError({ detail: result }))
      : Effect.succeed(result);

  const newId = Effect.gen(function* () {
    const suffix = (yield* Random.nextIntBetween(0, 36 ** 6)).toString(36).padStart(6, "0");
    return `${(yield* Clock.currentTimeMillis).toString(36)}-${suffix}`;
  });

  const markThread = (threadId: string) =>
    updateFile((file, now) =>
      Effect.succeed([markSopRead(file, threadId, now), undefined] as const),
    );

  const fromReplies = <A>(
    effect: Effect.Effect<A, RepliesService.RepliesFileError | RepliesService.ReplyRequestError>,
  ) =>
    effect.pipe(
      Effect.mapError((error) =>
        error._tag === "ReplyRequestError"
          ? new AskRequestError({ detail: error.detail })
          : new AskFileError({ path: error.path, detail: error.detail }),
      ),
    );

  /** The Brain entities that carry the recipient's address; none when the Brain can't say. */
  const brainFor = Effect.fn("AskService.brainFor")(function* (input: ErrandInput, now: string) {
    const key = recipientKey(input.channel, input.to.address.trim());
    if (key === null) return [];
    const ids = yield* brain.linkSignal({
      source: input.channel,
      ref: "",
      from: input.to,
      to: [],
      at: now,
      text: "",
      links: [key],
    });
    return yield* Effect.forEach(ids, (id) =>
      brain.get(id).pipe(
        Effect.map((entity) => [entity]),
        Effect.orElseSucceed(() => []),
      ),
    ).pipe(Effect.map((found) => found.flat()));
  });

  const createOne: AskService["Service"]["createErrand"] = Effect.fn("AskService.createErrand")(
    function* (input, threadId, why) {
      const current = yield* fromReplies(replies.read);
      const id = yield* newId;
      const made = yield* updateFile((file, now) =>
        refused(createErrand(file, input, threadId, current, now, id, why)).pipe(
          Effect.map((result) => [result.file, result] as const),
        ),
      );
      // The person approving sees whether the Brain knows this address under this name.
      const entities = yield* brainFor(input, made.reply.createdAt);
      const reply: Reply = {
        ...made.reply,
        recipientCheck: checkRecipient(made.errand.to.name, entities),
      };
      // The errand is written first; if its draft can't be, the errand goes with it.
      yield* fromReplies(replies.addErrandDraft(reply)).pipe(
        Effect.tapError(() =>
          updateFile((file) => {
            const { [id]: _gone, ...errands } = file.errands;
            return Effect.succeed([{ ...file, errands }, undefined] as const);
          }).pipe(Effect.ignore),
        ),
      );
      return { errand: made.errand, reply };
    },
  );

  const saveOne: AskService["Service"]["saveAnswer"] = Effect.fn("AskService.saveAnswer")(
    function* (input, threadId) {
      const id = yield* newId;
      return yield* updateFile((file, now) =>
        refused(saveAnswer(file, input, threadId, now, id)).pipe(
          Effect.map((result) => [result.file, result.answer] as const),
        ),
      );
    },
  );

  const search: AskService["Service"]["searchAnswers"] = Effect.fn("AskService.searchAnswers")(
    function* (query, threadId) {
      const found = searchAnswers(yield* read, query);
      if (found.some(answerReadsSops)) yield* markThread(threadId);
      return found;
    },
  );

  /** Text files under the SOP folder, skipping hidden folders and dependencies; capped. */
  const sopFiles = Effect.fn("AskService.sopFiles")(function* () {
    const found: string[] = [];
    const walk: (relative: string, depth: number) => Effect.Effect<void> = Effect.fn(
      "AskService.walkSops",
    )(function* (relative, depth) {
      if (depth > SOP_LIMITS.depth || found.length >= SOP_LIMITS.files) return;
      const entries = yield* fs
        .readDirectoryEntries(path.join(sopRoot, relative))
        .pipe(Effect.orElseSucceed(() => []));
      for (const entry of entries) {
        if (found.length >= SOP_LIMITS.files) return;
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        const child = relative === "" ? entry.name : `${relative}/${entry.name}`;
        if (entry.type === "Directory") yield* walk(child, depth + 1);
        else if (entry.type === "File" && SOP_TEXT.test(entry.name)) found.push(child);
      }
    });
    yield* walk("", 0);
    return found;
  });

  const readSopText = Effect.fn("AskService.readSopText")(
    function* (relative: string) {
      const full = path.join(sopRoot, relative);
      const info = yield* fs.stat(full);
      if (info.size > SOP_LIMITS.fileBytes) return null;
      return yield* fs.readFileString(full);
    },
    Effect.orElseSucceed(() => null),
  );

  const searchSops: AskService["Service"]["searchSops"] = Effect.fn("AskService.searchSops")(
    function* (query, threadId) {
      const terms = query
        .toLowerCase()
        .split(/\s+/)
        .filter((term) => term.length >= 2);
      if (terms.length === 0)
        return yield* new AskRequestError({ detail: "Give words to search the SOPs for." });
      // Even a snippet is SOP content, so the thread is marked before anything comes back.
      yield* markThread(threadId);
      const matches: Array<SopMatch & { readonly score: number }> = [];
      for (const file of yield* sopFiles()) {
        const text = yield* readSopText(file);
        if (text === null) continue;
        const lower = text.toLowerCase();
        const name = file.toLowerCase();
        const score = terms.reduce(
          (sum, term) => sum + (name.includes(term) ? 3 : 0) + (lower.includes(term) ? 1 : 0),
          0,
        );
        if (score === 0) continue;
        const at = Math.max(
          0,
          lower.indexOf(terms.find((term) => lower.includes(term)) ?? "") - 60,
        );
        const snippet = text
          .slice(at, at + SOP_LIMITS.snippetChars)
          .replace(/\s+/g, " ")
          .trim();
        matches.push({ path: file, snippet, score });
      }
      return matches
        .sort((a, b) => b.score - a.score)
        .slice(0, SOP_LIMITS.results)
        .map(({ path: file, snippet }) => ({ path: file, snippet }));
    },
  );

  const readSop: AskService["Service"]["readSop"] = Effect.fn("AskService.readSop")(
    function* (relativePath, threadId) {
      const relative = relativePath.replace(/^\.?\/+/, "");
      if (
        relative === "" ||
        path.isAbsolute(relativePath) ||
        relative.split(/[\\/]/).includes("..")
      )
        return yield* new AskRequestError({
          detail: "Give a path inside the SOP folder, as `lazos_sop_search` returns it.",
        });
      if (!SOP_TEXT.test(relative))
        return yield* new AskRequestError({
          detail: "Only .md, .txt and .csv SOP files can be read.",
        });
      const realRoot = yield* fs.realPath(sopRoot).pipe(Effect.orElseSucceed(() => sopRoot));
      const real = yield* fs.realPath(path.join(sopRoot, relative)).pipe(
        Effect.tapError((cause) => Effect.logDebug("LazOS found no such SOP", { cause })),
        Effect.mapError(() => new AskRequestError({ detail: `No SOP file ${relative}.` })),
      );
      if (!real.startsWith(`${realRoot}${path.sep}`))
        return yield* new AskRequestError({ detail: "That path leaves the SOP folder." });
      yield* markThread(threadId);
      const text = yield* readSopText(relative);
      if (text === null)
        return yield* new AskRequestError({
          detail: `${relative} can't be read or is over ${SOP_LIMITS.fileBytes / 1024} KB.`,
        });
      return { path: relative, text: text.slice(0, SOP_LIMITS.readChars) };
    },
  );

  /**
   * Cancelling withdraws the errand's message unless the sender already took it: an approved one
   * not yet claimed is dismissed too, and one being sent or sent is too late to stop.
   */
  const withdraw = Effect.fn("AskService.withdraw")(function* (id: string) {
    const errand = (yield* read).errands[id];
    const reply =
      errand === undefined ? undefined : (yield* fromReplies(replies.read)).replies[errand.replyId];
    if (reply === undefined || reply.status === "dismissed") return;
    if (["open", "snoozed", "failed", "approved"].includes(reply.status)) {
      const { refused: tooLate } = yield* fromReplies(
        replies.resolveAll([reply.id], { action: "dismiss", dismissReason: "Errand cancelled" }),
      );
      if (tooLate.length === 0) return;
    }
    return yield* new AskRequestError({
      detail:
        "Too late to cancel: the message is already being sent or was sent. Mark the errand Done instead.",
    });
  });

  const resolve: AskService["Service"]["resolve"] = Effect.fn("AskService.resolve")(
    function* (resolution) {
      if (resolution.action === "errand-cancel") yield* withdraw(resolution.id);
      const next = yield* updateFile((file, now) =>
        refused(resolveAsk(file, resolution, now)).pipe(
          Effect.map((result) => [result, result] as const),
        ),
      );
      if (resolution.action !== "errand-reopen") return next;
      const errand = next.errands[resolution.id];
      const reply =
        errand === undefined
          ? undefined
          : (yield* fromReplies(replies.read)).replies[errand.replyId];
      // Reopening brings back the draft that cancelling dropped.
      if (reply?.status === "dismissed")
        yield* fromReplies(replies.resolveAll([reply.id], { action: "reopen" }));
      return next;
    },
  );

  const sync: AskService["Service"]["sync"] = Effect.gen(function* () {
    const current = yield* replies.read;
    return yield* updateFile((file, now) => {
      const synced = syncErrands(file, current, now);
      return Effect.succeed([synced.file, synced.notices] as const);
    });
  });

  const notified: AskService["Service"]["markNotified"] = (ids) =>
    updateFile((file, now) => Effect.succeed([markNotified(file, ids, now), undefined] as const));

  return AskService.of({
    read,
    createErrand: createOne,
    saveAnswer: saveOne,
    searchAnswers: search,
    searchSops,
    readSop,
    resolve,
    sync,
    markNotified: notified,
  });
});

export const layer = Layer.effect(AskService, make);
