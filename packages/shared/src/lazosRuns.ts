/**
 * LazOS run ledger: `<lazosDir>/runs.jsonl`, one line per scheduled LazOS run. The server appends a
 * line when a run ends; a job's gate script appends one when it skips a run. Pure logic, shared by
 * the server and Home.
 */
import { Option, Schema } from "effect";

export const RUNS_FILE_NAME = "runs.jsonl";
/** The ledger keeps this many lines; older ones are dropped when it is rewritten. */
export const RUNS_KEEP = 500;
/** This many failures in a row put the job on Home's Needs you. */
export const FAILING_STREAK = 3;

/** The LazOS jobs that run on T3's scheduler. */
export const LazosJob = Schema.Literals([
  "gmail-inbox",
  "slack-inbox",
  "github-prs",
  "meeting-prep",
  "look-around",
  "one-on-one-prep",
  "vendor-follow-ups",
  "tns-digest",
  "pm-weekly",
  "sprint-watch",
  "projects-review",
  "brain-review",
  "chief",
]);
export type LazosJob = typeof LazosJob.Type;

export const LazosRunEntry = Schema.Struct({
  /** A `LazosJob`, kept open so a ledger written by a newer server still reads. */
  job: Schema.String,
  taskId: Schema.optionalKey(Schema.String),
  startedAt: Schema.String,
  endedAt: Schema.optionalKey(Schema.String),
  outcome: Schema.Literals(["succeeded", "failed", "skipped"]),
  /** Why a run was skipped: its precheck saw nothing new, the job waits for a usage reset, or the person paused all agents. */
  skipReason: Schema.optionalKey(Schema.Literals(["precheck", "hold", "paused"])),
  /** `catch-up`: the one run for slots missed while the server was off or asleep. `retry`: after a usage reset. */
  trigger: Schema.optionalKey(Schema.Literals(["scheduled", "catch-up", "retry"])),
  /** Slots this run stood in for besides its own. */
  missed: Schema.optionalKey(Schema.Number),
  error: Schema.optionalKey(Schema.String),
  errorSignature: Schema.optionalKey(Schema.String),
  /** Tokens the run's turns reported, when the provider reports them. */
  usage: Schema.optionalKey(
    Schema.Struct({ inputTokens: Schema.Number, outputTokens: Schema.Number }),
  ),
  /** A usage-limit failure: when the job runs again. */
  retryAt: Schema.optionalKey(Schema.String),
});
export type LazosRunEntry = typeof LazosRunEntry.Type;

const decodeEntry = Schema.decodeUnknownOption(Schema.fromJsonString(LazosRunEntry));

/** Lines that don't parse, such as one cut off mid-write, are skipped. */
export function parseRunsFile(contents: string): LazosRunEntry[] {
  return contents.split("\n").flatMap((line) => {
    if (line.trim() === "") return [];
    return Option.match(decodeEntry(line), { onNone: () => [], onSome: (entry) => [entry] });
  });
}

export const serializeRunEntry = (entry: LazosRunEntry) => `${JSON.stringify(entry)}\n`;

/** The newest `keep` lines, or `null` when the file is already short enough. */
export function trimRunsFile(contents: string, keep = RUNS_KEEP): string | null {
  const lines = contents.split("\n").filter((line) => line.trim() !== "");
  if (lines.length <= keep) return null;
  return `${lines.slice(-keep).join("\n")}\n`;
}

/**
 * Groups failures whose messages differ only in ids, numbers, times, paths or quoted values, so
 * "Request 8f3a… failed after 31s" and "Request 77b1… failed after 12s" count as one error.
 */
export function errorSignature(message: string): string {
  return message
    .toLowerCase()
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, "<id>")
    .replace(/\d{4}-\d{2}-\d{2}t[\d:.]+z?/g, "<time>")
    .replace(/(?:\/[\w.@-]+){2,}/g, "<path>")
    .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, "<value>")
    .replace(/\b[0-9a-f]{12,}\b/g, "<id>")
    .replace(/\d+(?:\.\d+)?/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

const instant = (iso: string | undefined) => {
  const parsed = Date.parse(iso ?? "");
  return Number.isNaN(parsed) ? 0 : parsed;
};

export interface JobSummary {
  readonly job: string;
  readonly runs: number;
  readonly failed: number;
  readonly skipped: number;
  readonly missed: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Runs that reported usage; the token totals cover only these. */
  readonly runsWithUsage: number;
  /** Failures since the job last succeeded; skips don't break or extend it. */
  readonly failingStreak: number;
  readonly lastFailure: LazosRunEntry | null;
  readonly lastAt: string;
  /** When a usage-limit failure set a retry that is still ahead. */
  readonly retryAt: string | null;
}

/** Per job, over entries that started at or after `since`, ordered by job name. */
export function summarizeJobs(
  entries: ReadonlyArray<LazosRunEntry>,
  since: string,
  now: string,
): JobSummary[] {
  const sorted = [...entries].sort((a, b) => instant(a.startedAt) - instant(b.startedAt));
  const byJob = new Map<string, JobSummary>();
  for (const entry of sorted) {
    const previous = byJob.get(entry.job) ?? {
      job: entry.job,
      runs: 0,
      failed: 0,
      skipped: 0,
      missed: 0,
      inputTokens: 0,
      outputTokens: 0,
      runsWithUsage: 0,
      failingStreak: 0,
      lastFailure: null,
      lastAt: entry.startedAt,
      retryAt: null,
    };
    const counted = instant(entry.startedAt) >= instant(since);
    const ran = entry.outcome !== "skipped";
    byJob.set(entry.job, {
      ...previous,
      runs: previous.runs + (counted && ran ? 1 : 0),
      failed: previous.failed + (counted && entry.outcome === "failed" ? 1 : 0),
      skipped: previous.skipped + (counted && !ran ? 1 : 0),
      missed: previous.missed + (counted ? (entry.missed ?? 0) : 0),
      inputTokens: previous.inputTokens + (counted ? (entry.usage?.inputTokens ?? 0) : 0),
      outputTokens: previous.outputTokens + (counted ? (entry.usage?.outputTokens ?? 0) : 0),
      runsWithUsage: previous.runsWithUsage + (counted && entry.usage !== undefined ? 1 : 0),
      failingStreak:
        entry.outcome === "failed"
          ? previous.failingStreak + 1
          : entry.outcome === "succeeded"
            ? 0
            : previous.failingStreak,
      lastFailure: entry.outcome === "failed" ? entry : previous.lastFailure,
      lastAt: entry.startedAt,
      retryAt:
        entry.outcome === "failed" && entry.retryAt !== undefined
          ? entry.retryAt
          : entry.outcome === "succeeded"
            ? null
            : previous.retryAt,
    });
  }
  return [...byJob.values()]
    .map((summary) =>
      summary.retryAt !== null && instant(summary.retryAt) <= instant(now)
        ? { ...summary, retryAt: null }
        : summary,
    )
    .sort((a, b) => a.job.localeCompare(b.job));
}

export interface FailureGroup {
  readonly signature: string;
  readonly count: number;
  readonly jobs: ReadonlyArray<string>;
  /** The newest failure with this signature. */
  readonly latest: LazosRunEntry;
}

/** Failures since `since` grouped by error signature, most frequent first. */
export function failureGroups(
  entries: ReadonlyArray<LazosRunEntry>,
  since: string,
): FailureGroup[] {
  const groups = new Map<string, FailureGroup>();
  for (const entry of entries) {
    if (entry.outcome !== "failed" || instant(entry.startedAt) < instant(since)) continue;
    const signature = entry.errorSignature ?? errorSignature(entry.error ?? "unknown error");
    const group = groups.get(signature);
    groups.set(signature, {
      signature,
      count: (group?.count ?? 0) + 1,
      jobs: group?.jobs.includes(entry.job) ? group.jobs : [...(group?.jobs ?? []), entry.job],
      latest:
        group === undefined || instant(entry.startedAt) >= instant(group.latest.startedAt)
          ? entry
          : group.latest,
    });
  }
  return [...groups.values()].sort(
    (a, b) => b.count - a.count || instant(b.latest.startedAt) - instant(a.latest.startedAt),
  );
}

/** Jobs that failed `FAILING_STREAK` times in a row. */
export const failingJobs = (summaries: ReadonlyArray<JobSummary>) =>
  summaries.filter((summary) => summary.failingStreak >= FAILING_STREAK);
