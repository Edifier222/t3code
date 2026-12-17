/**
 * LazOS learning on the server: proposes style rules from the Draft outcomes RepliesService logs,
 * keeps the person's decisions in `<brain>/learning.json`, writes the approved rules where the
 * drafting agents read them, and runs the Brain's nightly tidy and weekly curator. Nothing here
 * calls a model, and both jobs stay off until the person turns them on.
 */
import type {
  LazosLearningInput,
  LazosLearningView,
  LearningFile,
  ReplySource,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { BRAIN_DIR_NAME, localDayOf } from "@t3tools/shared/lazosBrain";
import {
  applyLearningInput,
  curateRules,
  jobDue,
  LEARNING_FILE_NAME,
  latestOutcomes,
  learningMetric,
  OUTCOMES_FILE_NAME,
  parseLearningFile,
  parseOutcomes,
  proposeRules,
  recallDrop,
  recordRecall,
  renderRules,
  RULES_FILE_NAME,
  serializeLearningFile,
  STYLE_RULES_FILE_NAME,
} from "@t3tools/shared/lazosLearning";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import { forkParked } from "../serverActivation.ts";
import { LAZOS_AGENTS_DIR, LAZOS_PROFILE_ROLES, type LazosAgentRole } from "./agentWorkspaces.ts";
import * as BrainService from "./BrainService.ts";
import * as LazosControlService from "./LazosControlService.ts";

export class LearningError extends Schema.TaggedError<LearningError>()("LearningError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

export class LearningService extends Context.Service<
  LearningService,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** Proposes any rule the outcomes now support, then returns the whole picture. */
    readonly view: Effect.Effect<LazosLearningView, LearningError>;
    /** The person's decision on a rule, or a job turned on, off, or run now. */
    readonly update: (input: LazosLearningInput) => Effect.Effect<LazosLearningView, LearningError>;
  }
>()("t3/lazos/LearningService") {}

const TICK = Duration.minutes(15);

const ROLE_SOURCE: Partial<Record<LazosAgentRole, ReplySource>> = {
  inbox: "gmail",
  "slack-inbox": "slack",
};

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const brain = yield* BrainService.BrainService;
  const control = yield* LazosControlService.LazosControlService;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();

  const brainDir = path.join(config.lazosDir, BRAIN_DIR_NAME);
  const filePath = path.join(brainDir, LEARNING_FILE_NAME);
  const rulesPath = path.join(brainDir, RULES_FILE_NAME);
  const outcomesPath = path.join(config.lazosDir, OUTCOMES_FILE_NAME);
  const lock = yield* Semaphore.make(1);

  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const today = DateTime.now.pipe(Effect.map((at) => localDayOf(DateTime.toEpochMillis(at))));

  const readOr = (filePath: string, missing: string) =>
    fs.readFileString(filePath).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          cause.reason._tag === "NotFound"
            ? Effect.succeed(missing)
            : Effect.fail(new LearningError({ detail: `${filePath} can't be read`, cause })),
      }),
    );

  const read = readOr(filePath, "").pipe(
    Effect.flatMap((text) => {
      const file = parseLearningFile(text);
      return file === null
        ? Effect.fail(
            new LearningError({
              detail: `${filePath} isn't a valid learning file; fix or remove it.`,
            }),
          )
        : Effect.succeed(file);
    }),
  );

  const outcomes = readOr(outcomesPath, "").pipe(Effect.map(parseOutcomes));

  const writeText = (target: string, contents: string) =>
    writeFileStringAtomically({ filePath: target, contents }).pipe(
      Effect.provide(context),
      Effect.mapError(
        (cause) => new LearningError({ detail: `${target} can't be written`, cause }),
      ),
    );

  /**
   * The approved rules, in the Brain folder and in each drafting agent's own folder (Claude asks
   * before reading outside it). Only folders LazOS already made get a copy.
   */
  const writeRules = Effect.fn("LearningService.writeRules")(function* (file: LearningFile) {
    const targets = [
      { target: rulesPath, contents: renderRules(file) },
      ...LAZOS_PROFILE_ROLES.map((role) => ({
        target: path.join(config.lazosDir, LAZOS_AGENTS_DIR, role, STYLE_RULES_FILE_NAME),
        // Each inbox agent gets only its own source's rules; polish drafts both and is told which.
        contents: renderRules(file, ROLE_SOURCE[role]),
      })),
    ];
    for (const { target, contents } of targets) {
      if (!(yield* fs.exists(path.dirname(target)).pipe(Effect.orElseSucceed(() => false))))
        continue;
      const current = yield* fs.readFileString(target).pipe(Effect.orElseSucceed(() => ""));
      if (current !== contents) yield* writeText(target, contents);
    }
  });

  const save = Effect.fn("LearningService.save")(function* (
    before: LearningFile,
    next: LearningFile,
  ) {
    if (next === before) return;
    yield* fs.makeDirectory(brainDir, { recursive: true }).pipe(Effect.ignore);
    yield* writeText(filePath, serializeLearningFile(next));
    yield* writeRules(next);
  });

  const viewOf = Effect.fn("LearningService.viewOf")(function* (file: LearningFile) {
    return {
      file,
      metric: learningMetric(latestOutcomes(yield* outcomes), yield* now),
      recallDrop: recallDrop(file),
    } satisfies LazosLearningView;
  });

  /** Proposes rules the outcomes now support; returns the file as saved. */
  const sync = Effect.gen(function* () {
    const file = yield* read;
    const next = proposeRules(file, latestOutcomes(yield* outcomes), yield* now);
    yield* save(file, next);
    return next;
  });

  const toLearningError = (error: { readonly message: string }) =>
    new LearningError({ detail: error.message });

  const runTidy = Effect.gen(function* () {
    const report = yield* brain.tidy.pipe(Effect.mapError(toLearningError));
    const score = yield* brain.recall.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("LazOS could not run the Brain recall check", { cause }).pipe(
          Effect.as(null),
        ),
      ),
    );
    const file = yield* read;
    const withJob: LearningFile = {
      ...file,
      tidy: { ...file.tidy, lastDay: report.day },
      lastTidy: report,
    };
    yield* save(
      file,
      score === null ? withJob : recordRecall(withJob, { day: report.day, ...score }),
    );
  });

  const runCurator = Effect.gen(function* () {
    const file = yield* read;
    const curated = curateRules(file, yield* outcomes, yield* now).file;
    yield* save(file, { ...curated, curator: { ...curated.curator, lastDay: yield* today } });
  });

  const view: LearningService["Service"]["view"] = sync.pipe(
    Effect.flatMap(viewOf),
    lock.withPermits(1),
  );

  const update: LearningService["Service"]["update"] = Effect.fn("LearningService.update")(
    function* (input) {
      if (input.action === "runNow") {
        yield* input.job === "tidy" ? runTidy : runCurator;
        return yield* viewOf(yield* read);
      }
      const file = yield* read;
      const next = applyLearningInput(file, input, yield* now);
      if (typeof next === "string") return yield* new LearningError({ detail: next });
      yield* save(file, next);
      return yield* viewOf(next);
    },
    lock.withPermits(1),
  );

  /** Paused, nothing runs; a job missed while the Mac slept runs at the next tick. */
  const tick = Effect.gen(function* () {
    const file = yield* sync;
    // Agent folders made since the last change still get the rules.
    yield* writeRules(file);
    if (yield* control.paused) return;
    const day = yield* today;
    if (jobDue(file.tidy, "tidy", day)) yield* runTidy;
    if (jobDue(file.curator, "curator", day)) yield* runCurator;
  }).pipe(lock.withPermits(1));

  const start: LearningService["Service"]["start"] = () =>
    forkParked(
      read.pipe(
        Effect.flatMap(writeRules),
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS could not write its style rules", { cause }),
        ),
        Effect.andThen(
          Effect.forever(
            tick.pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("the LazOS learning pass failed", { cause }),
              ),
              Effect.andThen(Effect.sleep(TICK)),
            ),
          ),
        ),
      ),
    );

  return LearningService.of({ start, view, update });
});

export const layer = Layer.effect(LearningService, make);
