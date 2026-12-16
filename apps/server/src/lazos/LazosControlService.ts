/**
 * LazOS Gates and control on the server: the person's gate levels (`gates.json`), the Pause-all
 * switch, the approvals and launches ledgers, and daily backups of the LazOS folder. The agent
 * folders' Claude rules are rewritten from the gates by `LazosAgentsService`, which watches the file.
 */
import type { LazosControlInput, LazosControlResult } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  type ApprovalEntry,
  APPROVALS_FILE_NAME,
  BACKUPS_DIR_NAME,
  backupFileName,
  backupsToPrune,
  type Gates,
  GATES_FILE_NAME,
  hasBackupFor,
  type LaunchEntry,
  LAUNCHES_FILE_NAME,
  LEDGER_KEEP,
  parseGatesFile,
  PAUSED_FILE_NAME,
  pausedSince,
  serializeGatesFile,
  serializeLedgerEntry,
  setGateLevel,
} from "@t3tools/shared/lazosControl";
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
import * as ProcessRunner from "../processRunner.ts";
import { forkParked } from "../serverActivation.ts";
import { LAZOS_AGENTS_DIR } from "./agentWorkspaces.ts";

export class LazosControlError extends Schema.TaggedError<LazosControlError>()(
  "LazosControlError",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.detail;
  }
}

export class LazosControlService extends Context.Service<
  LazosControlService,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** The gates in force: a missing or broken file gives the defaults, never looser ones. */
    readonly gates: Effect.Effect<Gates>;
    readonly paused: Effect.Effect<boolean>;
    readonly control: (
      input: LazosControlInput,
    ) => Effect.Effect<LazosControlResult, LazosControlError>;
    readonly recordApproval: (entry: ApprovalEntry) => Effect.Effect<void>;
    readonly recordLaunch: (entry: LaunchEntry) => Effect.Effect<void>;
  }
>()("t3/lazos/LazosControlService") {}

const isControlError = Schema.is(LazosControlError);
const BACKUP_CHECK = Duration.hours(1);
const BACKUP_TIMEOUT = Duration.minutes(5);
const TRIM_SLACK = 100;

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processes = yield* ProcessRunner.ProcessRunner;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();

  const gatesPath = path.join(config.lazosDir, GATES_FILE_NAME);
  const pausedPath = path.join(config.lazosDir, PAUSED_FILE_NAME);
  const backupsDir = path.join(path.dirname(config.lazosDir), BACKUPS_DIR_NAME);
  const gatesLock = yield* Semaphore.make(1);
  const ledgerLock = yield* Semaphore.make(1);
  const backupLock = yield* Semaphore.make(1);

  const readIfPresent = (filePath: string) =>
    fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));

  const gates = readIfPresent(gatesPath).pipe(Effect.map(parseGatesFile));
  const paused = readIfPresent(pausedPath).pipe(Effect.map((text) => pausedSince(text) !== null));

  const writeGates = (next: Gates) =>
    writeFileStringAtomically({ filePath: gatesPath, contents: serializeGatesFile(next) }).pipe(
      Effect.provide(context),
      Effect.mapError(
        (cause) => new LazosControlError({ detail: `${gatesPath} can't be written`, cause }),
      ),
    );

  const append = Effect.fn("LazosControlService.append")(
    function* (fileName: string, line: string) {
      const filePath = path.join(config.lazosDir, fileName);
      yield* fs.writeFileString(filePath, line, { flag: "a" });
      const lines = (yield* fs.readFileString(filePath)).split("\n").filter((l) => l.trim());
      if (lines.length > LEDGER_KEEP + TRIM_SLACK)
        yield* writeFileStringAtomically({
          filePath,
          contents: `${lines.slice(-LEDGER_KEEP).join("\n")}\n`,
        }).pipe(Effect.provide(context));
    },
    ledgerLock.withPermits(1),
    (effect, fileName) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS could not write a ledger line", { fileName, cause }),
        ),
      ),
  );

  const recordApproval: LazosControlService["Service"]["recordApproval"] = Effect.fn(
    "LazosControlService.recordApproval",
  )(function* (entry) {
    yield* append(APPROVALS_FILE_NAME, serializeLedgerEntry(entry));
  });

  const recordLaunch: LazosControlService["Service"]["recordLaunch"] = Effect.fn(
    "LazosControlService.recordLaunch",
  )(function* (entry) {
    yield* append(LAUNCHES_FILE_NAME, serializeLedgerEntry(entry));
  });

  /**
   * A tarball of the LazOS folder beside it, without the agents' Claude folders (regenerated on
   * start) or caches. Keeps the newest `BACKUPS_KEEP`.
   */
  const backUp = Effect.fn("LazosControlService.backUp")(
    function* (manual: boolean) {
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* fs.makeDirectory(backupsDir, { recursive: true });
      if (!manual && hasBackupFor(yield* fs.readDirectory(backupsDir), now)) return null;
      const target = path.join(backupsDir, backupFileName(now, manual));
      const folder = path.basename(config.lazosDir);
      const result = yield* processes.run({
        command: "tar",
        args: [
          "-czf",
          target,
          "--exclude",
          `${folder}/${LAZOS_AGENTS_DIR}/*/.claude`,
          "--exclude",
          "*/node_modules",
          "--exclude",
          "*/.cache",
          "-C",
          path.dirname(config.lazosDir),
          folder,
        ],
        timeout: BACKUP_TIMEOUT,
        maxOutputBytes: 64_000,
        outputMode: "truncate",
      });
      if (result.code !== 0)
        return yield* new LazosControlError({
          detail: `The backup failed: ${result.stderr.trim() || `tar exited with ${result.code}`}`,
        });
      for (const name of backupsToPrune(yield* fs.readDirectory(backupsDir)))
        yield* fs.remove(path.join(backupsDir, name)).pipe(Effect.ignore);
      return target;
    },
    backupLock.withPermits(1),
    Effect.mapError((cause) =>
      isControlError(cause)
        ? cause
        : new LazosControlError({ detail: `The backup can't be written: ${cause.message}`, cause }),
    ),
  );

  const control: LazosControlService["Service"]["control"] = Effect.fn(
    "LazosControlService.control",
  )(function* (input) {
    switch (input.action) {
      case "setGate":
        return yield* Effect.gen(function* () {
          const next = setGateLevel(yield* gates, input.kind, input.level);
          if (typeof next === "string") return yield* new LazosControlError({ detail: next });
          yield* writeGates(next);
          return {};
        }).pipe(gatesLock.withPermits(1));
      case "dismissPromotion":
        return yield* Effect.gen(function* () {
          const current = yield* gates;
          const now = DateTime.formatIso(yield* DateTime.now);
          yield* writeGates({
            ...current,
            dismissedPromotions: { ...current.dismissedPromotions, [input.kind]: now },
          });
          return {};
        }).pipe(gatesLock.withPermits(1));
      case "setPaused": {
        const write = input.paused
          ? Effect.flatMap(DateTime.now, (now) =>
              fs.writeFileString(pausedPath, `${DateTime.formatIso(now)}\n`),
            )
          : fs.remove(pausedPath, { force: true });
        yield* write.pipe(
          Effect.mapError(
            (cause) => new LazosControlError({ detail: `${pausedPath} can't be changed`, cause }),
          ),
        );
        return {};
      }
      case "backUpNow": {
        const backupPath = yield* backUp(true);
        return backupPath === null ? {} : { backupPath };
      }
    }
  });

  const start: LazosControlService["Service"]["start"] = () =>
    forkParked(
      Effect.forever(
        backUp(false).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("LazOS could not write its daily backup", { cause }),
          ),
          Effect.andThen(Effect.sleep(BACKUP_CHECK)),
        ),
      ),
    );

  return LazosControlService.of({
    start,
    gates,
    paused,
    control,
    recordApproval,
    recordLaunch,
  });
});

export const layer = Layer.effect(LazosControlService, make).pipe(
  Layer.provide(ProcessRunner.layer),
);
