/**
 * Keeps LazOS's scheduled jobs honest on top of T3's scheduler: a run ledger with missed slots,
 * errors and tokens; one catch-up run for a skipped fixed-time slot; a usage-limit hold that ends
 * in one retry; and gate scripts that run a job's precheck.
 */
import {
  type ScheduledTask,
  ScheduledTaskId,
  type ScheduledTaskUpsertInput,
  ThreadId,
  MessageId,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  errorSignature,
  LazosJob,
  type LazosRunEntry,
  parseRunsFile,
  RUNS_FILE_NAME,
  RUNS_KEEP,
  serializeRunEntry,
  trimRunsFile,
} from "@t3tools/shared/lazosRuns";
import { BOARD_FILE_NAME } from "@t3tools/shared/board";
import { PAUSED_FILE_NAME } from "@t3tools/shared/lazosControl";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import {
  LAZOS_CONFIG_FILE_NAME,
  type LazosConfig,
  parseLazosConfig,
} from "@t3tools/shared/replies";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../serverActivation.ts";
import { LAZOS_AGENTS_DIR, type LazosAgentRole } from "./agentWorkspaces.ts";
import * as LazosControlService from "./LazosControlService.ts";
import { buildChiefPrecheckScript, CHIEF_PRECHECK_FILE_NAME } from "./chiefPrompts.ts";
import { nodeScriptCommand } from "./urlCheck.ts";
import {
  buildGateScript,
  gateCommand,
  GITHUB_PRS_PRECHECK,
  missedIntervalSlots,
  PRECHECK_LAST,
  PRECHECK_OUT,
  PRECHECK_PENDING,
  PRECHECK_SHA,
  scheduledRunMessageIds,
  slotsBetween,
  sumTurnUsage,
  UPKEEP_DIR,
} from "./schedulerUpkeep.ts";

/** Each job's agent folder, and the precheck its gate runs, if any. */
export const JOB_ROLE: Record<LazosJob, LazosAgentRole> = {
  "gmail-inbox": "inbox",
  "slack-inbox": "slack-inbox",
  "github-prs": "github",
  "meeting-prep": "meeting-prep",
  "look-around": "look-around",
  "one-on-one-prep": "templates",
  "vendor-follow-ups": "templates",
  "tns-digest": "templates",
  "pm-weekly": "templates",
  "sprint-watch": "sprint-watch",
  "projects-review": "projects",
  "brain-review": "brain-review",
  chief: "chief",
};
const JOB_PRECHECK: Partial<Record<LazosJob, string>> = { "github-prs": GITHUB_PRS_PRECHECK };
const hasPrecheck = (job: LazosJob) => job === "chief" || JOB_PRECHECK[job] !== undefined;

const decodeJob = Schema.decodeUnknownOption(LazosJob);

/** The job each LazOS scheduled task runs, from the LazOS config. */
export function jobsByTask(config: LazosConfig | null): Map<string, LazosJob> {
  const entries: Array<[string | undefined, LazosJob]> = [
    [config?.gmail?.scheduledTaskId, "gmail-inbox"],
    [config?.slack?.scheduledTaskId, "slack-inbox"],
    [config?.githubPrs?.scheduledTaskId, "github-prs"],
    [config?.meetingPrep?.scheduledTaskId, "meeting-prep"],
    [config?.today?.lookAroundTaskId, "look-around"],
    [config?.projects?.watchTaskId, "sprint-watch"],
    [config?.projects?.reviewTaskId, "projects-review"],
    [config?.learning?.reviewTaskId, "brain-review"],
    [config?.chief?.taskId, "chief"],
    ...Object.entries(config?.today?.templateTaskIds ?? {}).flatMap(([job, id]) => {
      const known = decodeJob(job);
      return Option.isSome(known) ? [[id, known.value] as [string, LazosJob]] : [];
    }),
  ];
  return new Map(entries.flatMap(([id, job]) => (id === undefined ? [] : [[id, job] as const])));
}

const RUN_WAIT_MS = 6 * 60 * 60_000;
const HOLD_POLL = Duration.seconds(30);
/** The reset time is the provider's estimate; start a little after it. */
const HOLD_SLACK_MS = 60_000;
const TRIM_SLACK = 100;

interface PendingTrigger {
  readonly trigger: "catch-up" | "retry";
  readonly missed?: number;
}

export class SchedulerUpkeepService extends Context.Service<
  SchedulerUpkeepService,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** Writes the job's gate script and returns the command for its task's `gateScript`. */
    readonly installGate: (job: LazosJob) => Effect.Effect<string>;
  }
>()("t3/lazos/SchedulerUpkeepService") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const control = yield* LazosControlService.LazosControlService;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();

  const upkeepDir = path.join(config.lazosDir, UPKEEP_DIR);
  const runsPath = path.join(config.lazosDir, RUNS_FILE_NAME);
  const holdPath = (job: LazosJob) => path.join(upkeepDir, "holds", job);
  const gatePath = (job: LazosJob) => path.join(upkeepDir, "gates", `${job}.sh`);
  const roleDir = (job: LazosJob) => path.join(config.lazosDir, LAZOS_AGENTS_DIR, JOB_ROLE[job]);
  const ledgerLock = yield* Semaphore.make(1);

  const readIfPresent = (filePath: string) =>
    fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => null));

  const readConfig = readIfPresent(path.join(config.lazosDir, LAZOS_CONFIG_FILE_NAME)).pipe(
    Effect.map((contents) => parseLazosConfig(contents ?? "")),
  );

  const append = Effect.fn("SchedulerUpkeepService.append")(
    function* (entry: LazosRunEntry) {
      yield* fs.writeFileString(runsPath, serializeRunEntry(entry), { flag: "a" });
      const contents = yield* fs.readFileString(runsPath);
      if (contents.split("\n").length > RUNS_KEEP + TRIM_SLACK) {
        const trimmed = trimRunsFile(contents);
        if (trimmed !== null)
          yield* writeFileStringAtomically({ filePath: runsPath, contents: trimmed }).pipe(
            Effect.provide(context),
          );
      }
    },
    ledgerLock.withPermits(1),
    Effect.catchCause((cause) =>
      Effect.logWarning("LazOS could not write its run ledger", { cause }),
    ),
  );

  /** The chief's precheck is a Node script run with the server's own Node; no model wakes for it. */
  const installChiefPrecheck = Effect.gen(function* () {
    const scriptPath = path.join(upkeepDir, CHIEF_PRECHECK_FILE_NAME);
    yield* writeFileStringAtomically({
      filePath: scriptPath,
      contents: buildChiefPrecheckScript(),
    }).pipe(Effect.provide(context));
    return nodeScriptCommand(
      process.execPath,
      scriptPath,
      config.lazosDir,
      path.join(config.boardDir, BOARD_FILE_NAME),
    );
  });

  const installGate: SchedulerUpkeepService["Service"]["installGate"] = Effect.fn(
    "SchedulerUpkeepService.installGate",
  )(function* (job) {
    yield* Effect.gen(function* () {
      yield* fs.makeDirectory(path.join(upkeepDir, "gates"), { recursive: true });
      yield* fs.makeDirectory(path.join(upkeepDir, "holds"), { recursive: true });
      const precheck = job === "chief" ? yield* installChiefPrecheck : JOB_PRECHECK[job];
      if (precheck !== undefined) yield* fs.makeDirectory(roleDir(job), { recursive: true });
      yield* writeFileStringAtomically({
        filePath: gatePath(job),
        contents: buildGateScript({
          job,
          runsPath,
          holdPath: holdPath(job),
          pausedPath: path.join(config.lazosDir, PAUSED_FILE_NAME),
          ...(precheck === undefined ? {} : { precheck: { command: precheck, dir: roleDir(job) } }),
        }),
      }).pipe(Effect.provide(context));
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("LazOS could not write a gate script", { job, cause }),
      ),
    );
    return gateCommand(gatePath(job));
  });

  /** The acknowledged precheck input moves on only when a run used it successfully. */
  const promotePrecheck = Effect.fn("SchedulerUpkeepService.promotePrecheck")(
    function* (job: LazosJob) {
      if (!hasPrecheck(job)) return;
      const dir = roleDir(job);
      const pending = yield* readIfPresent(path.join(dir, PRECHECK_PENDING));
      if (pending === null) return;
      const out = yield* readIfPresent(path.join(dir, PRECHECK_OUT));
      if (out !== null) yield* fs.writeFileString(path.join(dir, PRECHECK_LAST), out);
      yield* fs.rename(path.join(dir, PRECHECK_PENDING), path.join(dir, PRECHECK_SHA));
    },
    (effect, job) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS could not save a precheck result", { job, cause }),
        ),
      ),
  );

  /** Usage-limit failures by job: the thread and run, so a retry is skipped if T3 resumed it. */
  const limited = yield* Ref.make(new Map<LazosJob, { threadId: string; runId: string }>());

  const setHold = Effect.fn("SchedulerUpkeepService.setHold")(
    function* (job: LazosJob, resetAt: string, at: { threadId: string; runId: string }) {
      const until = Math.ceil((Date.parse(resetAt) + HOLD_SLACK_MS) / 1000);
      yield* fs.makeDirectory(path.join(upkeepDir, "holds"), { recursive: true });
      yield* fs.writeFileString(holdPath(job), String(until));
      yield* Ref.update(limited, (map) => new Map(map).set(job, at));
    },
    (effect, job) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS could not hold a job for its usage reset", { job, cause }),
        ),
      ),
  );

  const pending = yield* Ref.make(new Map<string, PendingTrigger>());

  /** Runs a held job once its reset time passes, unless T3 already resumed the failed run. */
  const releaseHolds = Effect.gen(function* () {
    const lazos = yield* readConfig;
    const taskOf = new Map([...jobsByTask(lazos)].map(([taskId, job]) => [job, taskId]));
    const nowMs = yield* Clock.currentTimeMillis;
    for (const [job, taskId] of taskOf) {
      const hold = yield* readIfPresent(holdPath(job));
      if (hold === null || Number(hold) * 1000 > nowMs) continue;
      yield* fs.remove(holdPath(job)).pipe(Effect.ignore);
      const failed = (yield* Ref.get(limited)).get(job);
      yield* Ref.update(limited, (map) => {
        const next = new Map(map);
        next.delete(job);
        return next;
      });
      if (failed !== undefined) {
        const shell = yield* threads
          .getThreadShell(ThreadId.make(failed.threadId))
          .pipe(Effect.orElseSucceed(() => null));
        if (shell !== null && shell.latestRunId !== failed.runId) continue;
      }
      const task = yield* scheduledTasks
        .find(ScheduledTaskId.make(taskId))
        .pipe(Effect.orElseSucceed(() => null));
      if (task === null || !task.enabled) continue;
      yield* Ref.update(pending, (map) => new Map(map).set(taskId, { trigger: "retry" }));
      yield* scheduledTasks
        .runNow({ id: task.id })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("LazOS could not retry a job after its usage reset", { job, cause }),
          ),
        );
    }
  });

  const recordRun = Effect.fn("SchedulerUpkeepService.recordRun")(function* (
    job: LazosJob,
    task: ScheduledTask,
    startedAt: string,
    trigger: PendingTrigger | undefined,
    missed: number,
  ) {
    const base: Omit<LazosRunEntry, "outcome"> = {
      job,
      taskId: task.id,
      startedAt,
      ...(trigger === undefined ? {} : { trigger: trigger.trigger }),
      ...(missed > 0 ? { missed } : {}),
    };
    const fromTask = (error: string | null): LazosRunEntry =>
      task.lastRunStatus === "failed"
        ? {
            ...base,
            outcome: "failed",
            error: error ?? "The run failed.",
            errorSignature: errorSignature(error ?? "The run failed."),
          }
        : { ...base, outcome: "succeeded" };

    const threadId = task.threadId === null ? null : ThreadId.make(task.threadId);
    const shell =
      threadId === null
        ? null
        : yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    if (threadId === null || shell === null) return yield* append(fromTask(task.lastRunError));
    const thread = { projectId: shell.projectId, threadId };

    let found = null;
    for (const messageId of scheduledRunMessageIds(task.id, startedAt)) {
      const { runs } = yield* threads
        .getProjectThreadRecords(thread, ["runs"], {
          scheduledRunMessageId: MessageId.make(messageId),
        })
        .pipe(Effect.orElseSucceed(() => ({ runs: [] })));
      found = runs[0] ?? null;
      if (found !== null) break;
    }
    // The dispatch itself failed, so no run exists; T3 recorded why.
    if (found === null) return yield* append(fromTask(task.lastRunError));

    const waited = yield* threads
      .waitForThread({ ...thread, runId: found.id, timeoutMs: RUN_WAIT_MS })
      .pipe(Effect.orElseSucceed(() => null));
    const run = waited?.run ?? found;
    const endedAt = DateTime.formatIso(yield* DateTime.now);
    if (!ThreadManagementService.isTerminalRunStatus(run.status))
      return yield* append({
        ...base,
        endedAt,
        outcome: "failed",
        error: "The run did not finish within 6 hours.",
        errorSignature: errorSignature("The run did not finish within 6 hours."),
      });

    const records = yield* threads
      .getProjectThreadRecords(thread, ["turnItems", "providerTurns"], {
        turnItemRunId: run.id,
        turnItemTypes: ["error"],
        turnItemStatuses: ["failed"],
        ...(run.activeAttemptId === null ? {} : { providerTurnAttemptId: run.activeAttemptId }),
      })
      .pipe(Effect.orElseSucceed(() => ({ turnItems: [], providerTurns: [] })));
    const usage = sumTurnUsage(run.activeAttemptId === null ? [] : records.providerTurns);
    const withUsage = usage === null ? base : { ...base, usage };

    if (run.status === "completed") {
      yield* promotePrecheck(job);
      return yield* append({ ...withUsage, endedAt, outcome: "succeeded" });
    }
    const failure = latestRootProviderFailure(run, records.turnItems);
    const error = failure?.message ?? `The run ended ${run.status}.`;
    const latest = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    const resetAt =
      failure?.class === "usage_limit"
        ? (failure.resetAt ?? latest?.usageLimitResetAt ?? null)
        : null;
    if (resetAt !== null) yield* setHold(job, resetAt, { threadId, runId: run.id });
    yield* append({
      ...withUsage,
      endedAt,
      outcome: "failed",
      error,
      errorSignature: errorSignature(`${failure?.class ?? run.status}: ${error}`),
      ...(resetAt === null ? {} : { retryAt: resetAt }),
    });
  });

  const start: SchedulerUpkeepService["Service"]["start"] = Effect.fn(
    "SchedulerUpkeepService.start",
  )(function* () {
    const scope = yield* Effect.scope;
    const fork = <A, E>(effect: Effect.Effect<A, E>) =>
      effect.pipe(
        Effect.catchCause((cause) => Effect.logWarning("LazOS scheduler upkeep failed", { cause })),
        Effect.forkIn(scope),
        Effect.asVoid,
      );

    const ledger = parseRunsFile((yield* readIfPresent(runsPath)) ?? "");
    // Runs already in the ledger are not recorded again after a restart.
    const recorded = new Set(
      ledger.flatMap((entry) =>
        entry.taskId === undefined ? [] : [`${entry.taskId}@${entry.startedAt}`],
      ),
    );
    const lastStart = new Map<string, number>();
    for (const entry of ledger)
      lastStart.set(
        entry.job,
        Math.max(lastStart.get(entry.job) ?? 0, Date.parse(entry.startedAt) || 0),
      );
    const previous = new Map<string, ScheduledTask>();
    const launched = new Set<string>();
    const catchingUp = new Set<string>();

    /** Keeps each LazOS task's gate current, for setups made before gates existed. */
    const ensureGate = Effect.fn("SchedulerUpkeepService.ensureGate")(function* (
      task: ScheduledTask,
      jobs: Map<string, LazosJob>,
    ) {
      const job = jobs.get(task.id);
      if (job === undefined || task.schedule.type === "webhook") return;
      const command = yield* installGate(job);
      if (task.gateScript === command) return;
      yield* scheduledTasks.upsert(upsertInputFor({ ...task, schedule: task.schedule }, command));
    });

    const onList = Effect.fn("SchedulerUpkeepService.onList")(function* (
      tasks: ReadonlyArray<ScheduledTask>,
      timeZone: string | undefined,
    ) {
      const jobs = jobsByTask(yield* readConfig);
      for (const task of tasks) {
        const job = jobs.get(task.id);
        if (job === undefined) continue;
        const before = previous.get(task.id);
        previous.set(task.id, task);

        // T3 skips a fixed-time slot the server was down for; LazOS runs it once.
        if (
          task.enabled &&
          task.lastRunStatus === "failed" &&
          task.lastRunError === ScheduledTaskService.MISSED_RUN_ERROR &&
          !catchingUp.has(task.id)
        ) {
          catchingUp.add(task.id);
          const zone = timeZone ?? "UTC";
          const missed = slotsBetween(
            task.schedule,
            DateTime.makeZonedUnsafe(task.lastRunAt ?? task.createdAt, { timeZone: zone }),
            DateTime.makeZonedUnsafe(task.updatedAt, { timeZone: zone }),
          );
          yield* Ref.update(pending, (map) =>
            new Map(map).set(task.id, { trigger: "catch-up", missed: Math.max(missed, 1) }),
          );
          yield* fork(
            scheduledTasks
              .runNow({ id: task.id })
              .pipe(Effect.tapCause(() => Effect.sync(() => catchingUp.delete(task.id)))),
          );
          continue;
        }

        // Why it runs, for Home: the schedule, or LazOS's catch-up or retry.
        if (task.lastRunStatus === "running" && task.lastRunAt !== null && task.threadId !== null) {
          const key = `${task.id}@${task.lastRunAt}`;
          if (!launched.has(key)) {
            launched.add(key);
            const trigger = (yield* Ref.get(pending)).get(task.id);
            yield* control.recordLaunch({
              threadId: task.threadId,
              at: task.lastRunAt,
              cause: trigger?.trigger ?? "scheduled",
              taskId: task.id,
              subject: task.title,
            });
          }
        }

        const startedAt = task.lastRunAt;
        if (startedAt === null || task.lastRunStatus === "running") continue;
        if (task.lastRunError === ScheduledTaskService.MISSED_RUN_ERROR) continue;
        const key = `${task.id}@${startedAt}`;
        if (recorded.has(key)) continue;
        recorded.add(key);
        catchingUp.delete(task.id);

        const trigger = (yield* Ref.get(pending)).get(task.id);
        yield* Ref.update(pending, (map) => {
          const next = new Map(map);
          next.delete(task.id);
          return next;
        });
        const startedMs = Date.parse(startedAt);
        let missed = trigger?.missed ?? 0;
        if (trigger === undefined && task.schedule.type === "interval") {
          const dueAt =
            before !== undefined && before.lastRunAt !== startedAt && before.nextRunAt !== null
              ? Date.parse(before.nextRunAt)
              : (lastStart.get(job) ?? startedMs) + task.schedule.everyMs;
          missed = missedIntervalSlots(dueAt, startedMs, task.schedule.everyMs);
        }
        lastStart.set(job, startedMs);
        yield* fork(recordRun(job, task, startedAt, trigger, missed));
      }
    });

    const ensureGates = Effect.gen(function* () {
      const { tasks } = yield* scheduledTasks.list();
      const jobs = jobsByTask(yield* readConfig);
      yield* Effect.forEach(tasks, (task) => ensureGate(task, jobs), { discard: true });
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("LazOS could not add gates to its scheduled tasks", { cause }),
      ),
    );

    yield* forkParked(
      ensureGates.pipe(
        Effect.andThen(
          scheduledTasks
            .subscribeList()
            .pipe(Stream.runForEach((list) => onList(list.tasks, list.timeZone))),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS stopped watching its scheduled tasks", { cause }),
        ),
      ),
    );
    yield* forkParked(
      Effect.forever(
        releaseHolds.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("LazOS could not check its usage-limit holds", { cause }),
          ),
          Effect.andThen(Effect.sleep(HOLD_POLL)),
        ),
      ),
    );
  });

  return SchedulerUpkeepService.of({ start, installGate });
});

/** The same timed task with a new gate, so the save changes nothing else. */
export function upsertInputFor(
  task: ScheduledTask & {
    readonly schedule: Exclude<ScheduledTask["schedule"], { type: "webhook" }>;
  },
  gateScript: string,
): ScheduledTaskUpsertInput {
  return {
    id: task.id,
    requireExisting: true,
    title: task.title,
    prompt: task.prompt,
    enabled: task.enabled,
    schedule: task.schedule,
    projectId: task.projectId,
    ...(task.threadMode === undefined ? {} : { threadMode: task.threadMode }),
    workspaceStrategy: task.workspaceStrategy,
    modelSelection: task.modelSelection,
    runtimeMode: task.runtimeMode,
    interactionMode: task.interactionMode,
    gateScript,
  };
}

export const layer = Layer.effect(SchedulerUpkeepService, make);
