/**
 * The LazOS Brain on the server: Markdown entities under `<lazosDir>/brain/` are the truth, the
 * FTS5 index is rebuilt from them whenever a file changes, agents propose changes into `_inbox/`,
 * and only the person's review (or their own about-me seed) writes an entity.
 */
import type {
  BrainChange,
  BrainEntity,
  BrainHit,
  BrainKind,
  BrainProposal,
  BrainTidyReport,
  RecallScore,
  Signal,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  applyChange,
  BRAIN_DIR_NAME,
  BRAIN_LIMITS,
  BRAIN_INBOX_DIR,
  BRAIN_KINDS,
  type BrainWrite,
  entityPath,
  idOfPath,
  instructionRefusal,
  KIND_FOLDERS,
  keyIndex,
  linkKeys,
  localDayOf,
  oneLine,
  parseEntity,
  parseProposal,
  type RecallCase,
  recallAtK,
  seedFromAboutMe,
  serializeEntity,
  serializeProposal,
  sizeRefusal,
} from "@t3tools/shared/lazosBrain";
import {
  parseRecallSuite,
  pendingClash,
  RECALL_EVAL_FILE_NAME,
  tidyPlan,
} from "@t3tools/shared/lazosLearning";
import { ABOUT_ME_FILE_NAME } from "@t3tools/shared/replies";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import { type BrainIndex, buildBrainIndex } from "./brainIndex.ts";

/** Proposals the person rejected are kept, never deleted; the tidy never offers them again. */
export const BRAIN_REJECTED_DIR = "_rejected";
/** Proposals the tidy cleared for age or duplication: not declines, so they can come back. */
export const BRAIN_EXPIRED_DIR = "_expired";
/** A merged entity's file is set aside here, never deleted. */
export const BRAIN_MERGED_DIR = "_merged";

export class BrainFileError extends Schema.TaggedError<BrainFileError>()("BrainFileError", {
  path: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `The Brain file ${this.path} ${this.detail}.`;
  }
}

export class BrainRequestError extends Schema.TaggedError<BrainRequestError>()(
  "BrainRequestError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export interface BrainInbox {
  readonly proposals: ReadonlyArray<BrainProposal>;
  readonly unreadable: ReadonlyArray<string>;
}

export class BrainService extends Context.Service<
  BrainService,
  {
    readonly dir: string;
    readonly search: (input: {
      readonly query: string;
      readonly kinds?: ReadonlyArray<BrainKind> | undefined;
      readonly limit?: number | undefined;
    }) => Effect.Effect<ReadonlyArray<BrainHit>, BrainFileError>;
    readonly get: (id: string) => Effect.Effect<BrainEntity, BrainFileError | BrainRequestError>;
    /** Every entity of one kind, in full. */
    readonly list: (kind: BrainKind) => Effect.Effect<ReadonlyArray<BrainEntity>, BrainFileError>;
    /** Other entities that share a hard key with this one. */
    readonly related: (
      entity: BrainEntity,
    ) => Effect.Effect<ReadonlyArray<BrainHit>, BrainFileError>;
    /**
     * The entities a Signal's hard keys point at. Linking by hard key needs no review; a Brain
     * that can't be read links nothing rather than failing the caller.
     */
    readonly linkSignal: (signal: Signal) => Effect.Effect<ReadonlyArray<string>>;
    readonly inbox: Effect.Effect<BrainInbox, BrainFileError>;
    /** Writes a proposal to `_inbox/` and nothing else; refused when it could never apply. */
    readonly propose: (input: {
      readonly change: BrainChange;
      readonly proposedBy: string;
      readonly why: string;
    }) => Effect.Effect<BrainProposal, BrainFileError | BrainRequestError>;
    /** The person's decision on a proposal; an approval may carry their edited change. */
    readonly review: (input: {
      readonly id: string;
      readonly action: "approve" | "reject";
      readonly change?: BrainChange | undefined;
    }) => Effect.Effect<ReadonlyArray<string>, BrainFileError | BrainRequestError>;
    /** The person's own change, made on a LazOS page, so it applies without review. */
    readonly apply: (
      change: BrainChange,
    ) => Effect.Effect<ReadonlyArray<string>, BrainFileError | BrainRequestError>;
    /** People from `<lazosDir>/about-me.md`, which the person wrote, so it applies directly. */
    readonly seed: Effect.Effect<
      { readonly created: number; readonly updated: number },
      BrainFileError | BrainRequestError
    >;
    /**
     * The nightly tidy, with no model: proposes merges of entities sharing a hard key or a title,
     * expires duplicate and long-waiting proposals, and tags old threads and tickets `stale`
     * (or untags them once they change again).
     */
    readonly tidy: Effect.Effect<BrainTidyReport, BrainFileError>;
    /** recall@k on the person's `recall.eval.json`; `null` when there is none. */
    readonly recall: Effect.Effect<Omit<RecallScore, "day"> | null, BrainFileError>;
  }
>()("t3/lazos/BrainService") {}

interface Loaded {
  readonly signature: string;
  /** What counts as a current fact changes at midnight, so the index is per day. */
  readonly day: string;
  readonly entities: ReadonlyMap<string, BrainEntity>;
  readonly index: BrainIndex;
}

/** Reads the Brain at `dir`; shared by the service and the importer and recall scripts. */
export const makeBrainStore = Effect.fn("BrainService.makeStore")(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const lock = yield* Semaphore.make(1);
  // Rebuilds, invalidations and reads of the index take turns, so a stale rebuild can't replace
  // a fresher one and no index is closed while a caller is still reading it.
  const indexLock = yield* Semaphore.make(1);
  let loaded: Loaded | null = null;

  const fileError = (filePath: string, detail: string) => (cause: unknown) =>
    new BrainFileError({ path: filePath, detail, cause });

  // The person's own day: a proposal made at 6pm in California counts toward today, not tomorrow.
  const today = DateTime.now.pipe(Effect.map((now) => localDayOf(DateTime.toEpochMillis(now))));

  const listMarkdown = (folder: string) =>
    fs.readDirectory(folder).pipe(
      Effect.map((names) => names.filter((name) => name.endsWith(".md")).sort()),
      Effect.catchTags({
        PlatformError: (cause) =>
          cause.reason._tag === "NotFound"
            ? Effect.succeed([] as string[])
            : Effect.fail(fileError(folder, "can't be listed")(cause)),
      }),
    );

  /** Each entity file with its size and change time, so an unchanged Brain isn't re-read. */
  const entityFiles = Effect.forEach(BRAIN_KINDS, (kind) =>
    listMarkdown(path.join(dir, KIND_FOLDERS[kind])).pipe(
      Effect.flatMap((names) =>
        Effect.forEach(names, (name) => {
          const relative = `${KIND_FOLDERS[kind]}/${name}`;
          return fs.stat(path.join(dir, relative)).pipe(
            Effect.map((info) => ({
              relative,
              stamp: `${relative}:${String(info.size)}:${Option.getOrUndefined(info.mtime)?.getTime() ?? 0}`,
            })),
            Effect.orElseSucceed(() => ({ relative, stamp: `${relative}:gone` })),
          );
        }),
      ),
    ),
  ).pipe(Effect.map((groups) => groups.flat()));

  const refresh = Effect.fn("BrainService.refresh")(function* () {
    const files = yield* entityFiles;
    const signature = files.map((file) => file.stamp).join("\n");
    const day = yield* today;
    if (loaded !== null && loaded.signature === signature && loaded.day === day) return loaded;
    const entities = new Map<string, BrainEntity>();
    for (const { relative } of files) {
      const id = idOfPath(relative);
      if (id === null) continue;
      const text = yield* fs
        .readFileString(path.join(dir, relative))
        .pipe(Effect.orElseSucceed(() => ""));
      const entity = parseEntity(text, id);
      if (entity === null) {
        yield* Effect.logWarning("LazOS Brain skipped a file it can't read", { file: relative });
        continue;
      }
      entities.set(id, entity);
    }
    loaded?.index.close();
    loaded = { signature, day, entities, index: buildBrainIndex([...entities.values()], day) };
    return loaded;
  });

  /** Runs `use` on the current Brain under the index lock; the index must not escape it. */
  const withBrain = <A>(use: (brain: Loaded) => A) =>
    refresh().pipe(Effect.map(use), indexLock.withPermits(1));

  const write = Effect.fn("BrainService.write")(function* (change: BrainWrite) {
    for (const entity of change.upserts) {
      const relative = entityPath(entity.id);
      if (relative === null) continue;
      const filePath = path.join(dir, relative);
      yield* writeFileStringAtomically({ filePath, contents: serializeEntity(entity) }).pipe(
        Effect.provide(context),
        Effect.mapError(fileError(filePath, "can't be written")),
      );
    }
    const day = yield* today;
    for (const id of change.removes) {
      const relative = entityPath(id);
      if (relative === null) continue;
      const base = path.join(dir, BRAIN_MERGED_DIR, relative.replace(/\.md$/, `-${day}`));
      let target = `${base}.md`;
      for (let n = 2; yield* fs.exists(target).pipe(Effect.orElseSucceed(() => false)); n++)
        target = `${base}-${n}.md`;
      yield* fs.makeDirectory(path.dirname(target), { recursive: true }).pipe(Effect.ignore);
      yield* fs
        .rename(path.join(dir, relative), target)
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logError("LazOS Brain could not set aside a merged entity", { id, cause }),
          ),
        );
    }
    // Same size and second can hide a change from the signature; forget the cache instead.
    yield* Effect.sync(() => {
      loaded?.index.close();
      loaded = null;
    }).pipe(indexLock.withPermits(1));
  });

  return { dir, withBrain, write, today, lock, fileError };
});

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const dir = path.join(config.lazosDir, BRAIN_DIR_NAME);
  const inboxDir = path.join(dir, BRAIN_INBOX_DIR);
  const store = yield* makeBrainStore(dir);
  const { withBrain, write, today, lock, fileError } = store;
  const entitiesNow = withBrain((brain) => brain.entities);

  const search: BrainService["Service"]["search"] = Effect.fn("BrainService.search")(
    function* (input) {
      return yield* withBrain((brain) => brain.index.search(input));
    },
  );

  const get: BrainService["Service"]["get"] = Effect.fn("BrainService.get")(function* (id) {
    const entity = (yield* entitiesNow).get(id);
    if (entity === undefined)
      return yield* new BrainRequestError({ detail: `No Brain entity with id ${id}.` });
    return entity;
  });

  const list: BrainService["Service"]["list"] = (kind) =>
    entitiesNow.pipe(
      Effect.map((entities) => [...entities.values()].filter((entity) => entity.kind === kind)),
    );

  const related: BrainService["Service"]["related"] = Effect.fn("BrainService.related")(
    function* (entity) {
      return yield* withBrain(({ entities, index }) =>
        linkKeys(entity.keys, keyIndex(entities.values()))
          .filter((id) => id !== entity.id)
          .flatMap((id) => index.hitOf(id) ?? []),
      );
    },
  );

  const linkSignal: BrainService["Service"]["linkSignal"] = (signal) =>
    entitiesNow.pipe(
      Effect.map((entities) => linkKeys(signal.links, keyIndex(entities.values()))),
      Effect.catchCause((cause) =>
        Effect.logWarning("LazOS Brain could not link a signal", { cause }).pipe(
          Effect.as([] as ReadonlyArray<string>),
        ),
      ),
    );

  const proposalPath = (id: string) => path.join(inboxDir, `${id}.md`);

  const proposalsIn = Effect.fn("BrainService.proposalsIn")(function* (folder: string) {
    const names = yield* fs.readDirectory(folder).pipe(
      Effect.map((entries) => entries.filter((name) => name.endsWith(".md")).sort()),
      Effect.catchTags({
        PlatformError: (cause) =>
          cause.reason._tag === "NotFound"
            ? Effect.succeed([] as string[])
            : Effect.fail(fileError(folder, "can't be listed")(cause)),
      }),
    );
    const proposals: BrainProposal[] = [];
    const unreadable: string[] = [];
    for (const name of names) {
      const id = name.slice(0, -3);
      const text = yield* fs
        .readFileString(path.join(folder, name))
        .pipe(Effect.orElseSucceed(() => ""));
      const proposal = parseProposal(text, id);
      if (proposal === null) unreadable.push(name);
      else proposals.push(proposal);
    }
    return { proposals, unreadable };
  });

  const inbox: BrainService["Service"]["inbox"] = proposalsIn(inboxDir);

  const writeProposal = Effect.fn("BrainService.writeProposal")(function* (
    change: BrainChange,
    proposedBy: string,
    why: string,
  ) {
    const day = yield* today;
    const now = DateTime.formatIso(yield* DateTime.now);
    const suffix = (yield* Random.nextIntBetween(0, 36 ** 6)).toString(36).padStart(6, "0");
    const proposal: BrainProposal = {
      id: `${day}-${suffix}`,
      proposedAt: now,
      proposedBy,
      why: oneLine(why),
      change,
    };
    const filePath = proposalPath(proposal.id);
    yield* writeFileStringAtomically({ filePath, contents: serializeProposal(proposal) }).pipe(
      Effect.provide(context),
      Effect.mapError(fileError(filePath, "can't be written")),
    );
    return proposal;
  });

  const setAside = Effect.fn("BrainService.setAside")(function* (
    id: string,
    folder: string = BRAIN_REJECTED_DIR,
  ) {
    const target = path.join(dir, folder, `${id}.md`);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true }).pipe(Effect.ignore);
    yield* fs
      .rename(proposalPath(id), target)
      .pipe(Effect.mapError(fileError(proposalPath(id), "can't be moved")));
  });

  const propose: BrainService["Service"]["propose"] = Effect.fn("BrainService.propose")(function* ({
    change,
    proposedBy,
    why,
  }) {
    const day = yield* today;
    const refusal = sizeRefusal(change, why) ?? instructionRefusal(change, why);
    if (refusal !== null) return yield* new BrainRequestError({ detail: refusal });
    const result = applyChange(yield* entitiesNow, change, day);
    if (typeof result === "string") return yield* new BrainRequestError({ detail: result });
    const pending = (yield* inbox).proposals;
    const clash = pendingClash(change, pending);
    if (clash !== null) return yield* new BrainRequestError({ detail: clash });
    const fromToday = pending.filter((entry) => entry.id.startsWith(`${day}-`));
    if (fromToday.length >= BRAIN_LIMITS.proposalsPerDay)
      return yield* new BrainRequestError({
        detail: `The Brain review queue already holds ${BRAIN_LIMITS.proposalsPerDay} proposals from today; wait for the person to review them.`,
      });
    const fromRun = pending.filter((entry) => entry.proposedBy === proposedBy);
    if (fromRun.length >= BRAIN_LIMITS.proposalsPerRun)
      return yield* new BrainRequestError({
        detail: `This run already has ${BRAIN_LIMITS.proposalsPerRun} proposals waiting; stop proposing.`,
      });
    return yield* writeProposal(change, proposedBy, why);
  }, lock.withPermits(1));

  const review: BrainService["Service"]["review"] = Effect.fn("BrainService.review")(function* ({
    id,
    action,
    change,
  }) {
    if (!/^[\w-]+$/.test(id))
      return yield* new BrainRequestError({ detail: `No proposal with id ${id}.` });
    const filePath = proposalPath(id);
    const text = yield* fs.readFileString(filePath).pipe(
      Effect.tapError((cause) => Effect.logDebug("LazOS Brain proposal not read", { cause })),
      Effect.mapError(() => new BrainRequestError({ detail: `No proposal with id ${id}.` })),
    );
    if (action === "reject") {
      yield* setAside(id);
      return [];
    }
    const proposal = parseProposal(text, id);
    const chosen = change ?? proposal?.change;
    if (chosen === undefined)
      return yield* new BrainRequestError({
        detail: "This proposal can't be read; edit it first.",
      });
    const result = applyChange(yield* entitiesNow, chosen, yield* today);
    if (typeof result === "string") return yield* new BrainRequestError({ detail: result });
    yield* write(result);
    yield* fs
      .remove(filePath)
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logError("LazOS Brain could not remove an approved proposal", { id, cause }),
        ),
      );
    return result.upserts.map((entity) => entity.id);
  }, lock.withPermits(1));

  const apply: BrainService["Service"]["apply"] = Effect.fn("BrainService.apply")(function* (
    change,
  ) {
    const result = applyChange(yield* entitiesNow, change, yield* today, { fromPerson: true });
    if (typeof result === "string") return yield* new BrainRequestError({ detail: result });
    yield* write(result);
    return result.upserts.map((entity) => entity.id);
  }, lock.withPermits(1));

  const seed: BrainService["Service"]["seed"] = Effect.gen(function* () {
    const aboutMePath = path.join(config.lazosDir, ABOUT_ME_FILE_NAME);
    const text = yield* fs.readFileString(aboutMePath).pipe(
      Effect.tapError((cause) => Effect.logDebug("LazOS about-me not read", { cause })),
      Effect.mapError(
        () => new BrainRequestError({ detail: `There is no ${aboutMePath} to seed from.` }),
      ),
    );
    const result = seedFromAboutMe(text, yield* entitiesNow, yield* today);
    yield* write(result);
    return { created: result.created, updated: result.updated };
  }).pipe(lock.withPermits(1));

  const tidy: BrainService["Service"]["tidy"] = Effect.gen(function* () {
    const day = yield* today;
    const entities = yield* entitiesNow;
    const pending = (yield* inbox).proposals;
    const rejected = (yield* proposalsIn(path.join(dir, BRAIN_REJECTED_DIR))).proposals;
    const plan = tidyPlan(
      entities,
      pending,
      rejected.map((proposal) => proposal.change),
      day,
    );
    const touched = [...plan.stale, ...plan.revived];
    yield* write({ upserts: touched, removes: [] });
    for (const id of plan.expire)
      yield* setAside(id, BRAIN_EXPIRED_DIR).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS Brain tidy could not expire a proposal", { id, cause }),
        ),
      );
    for (const { change, why } of plan.proposals) yield* writeProposal(change, "tidy", why);
    return {
      day,
      proposed: plan.proposals.length,
      setAside: plan.expire.length,
      staled: plan.stale.length,
      revived: plan.revived.length,
    };
  }).pipe(lock.withPermits(1));

  const recallEvalPath = path.join(dir, RECALL_EVAL_FILE_NAME);
  const recall: BrainService["Service"]["recall"] = Effect.gen(function* () {
    const text = yield* fs.readFileString(recallEvalPath).pipe(
      Effect.map((contents): string | null => contents),
      Effect.catchTags({
        PlatformError: (cause) =>
          cause.reason._tag === "NotFound"
            ? Effect.succeed(null)
            : Effect.fail(fileError(recallEvalPath, "can't be read")(cause)),
      }),
    );
    if (text === null) return null;
    const suite = parseRecallSuite(text);
    if (suite === null) return yield* fileError(recallEvalPath, "isn't a valid recall file")(null);
    const cases: ReadonlyArray<RecallCase> = suite.cases;
    const k = suite.k ?? 5;
    const report = yield* withBrain(({ index }) =>
      recallAtK(
        cases,
        (entry) =>
          index
            .search({
              query: entry.question,
              limit: k,
              ...(entry.kinds === undefined ? {} : { kinds: entry.kinds }),
            })
            .map((hit) => hit.id),
        k,
      ),
    );
    return { recall: report.recall, cases: cases.length };
  });

  // Built once at start so the first search is fast and a broken file is logged early.
  yield* entitiesNow.pipe(
    Effect.catchCause((cause) => Effect.logWarning("LazOS Brain could not load", { cause })),
  );

  return BrainService.of({
    dir,
    search,
    get,
    list,
    related,
    linkSignal,
    inbox,
    propose,
    review,
    apply,
    seed,
    tidy,
    recall,
  });
});

export const layer = Layer.effect(BrainService, make);
