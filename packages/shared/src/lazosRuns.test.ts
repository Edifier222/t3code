import { describe, expect, it } from "vite-plus/test";

import {
  errorSignature,
  failingJobs,
  failureGroups,
  type LazosRunEntry,
  parseRunsFile,
  serializeRunEntry,
  summarizeJobs,
  trimRunsFile,
} from "./lazosRuns.ts";

const run = (patch: Partial<LazosRunEntry> & Pick<LazosRunEntry, "startedAt">): LazosRunEntry => ({
  job: "gmail-inbox",
  outcome: "succeeded",
  ...patch,
});

describe("errorSignature", () => {
  it("groups messages that differ only in ids, numbers, paths and quoted values", () => {
    expect(errorSignature("Request 8f3a9b2c-1d2e-4f5a-8b9c-0d1e2f3a4b5c failed after 31s")).toBe(
      errorSignature("Request 77b19b2c-1d2e-4f5a-8b9c-0d1e2f3a4b5c failed after 12s"),
    );
    expect(errorSignature('Could not read "/Users/a/x.json" at /tmp/x/y')).toBe(
      errorSignature("Could not read 'b.json' at /var/q/z"),
    );
    expect(errorSignature("Usage limit reached")).not.toBe(errorSignature("Permission denied"));
  });
});

describe("parseRunsFile", () => {
  it("reads appended lines and skips one cut off mid-write", () => {
    const text = `${serializeRunEntry(run({ startedAt: "2026-12-16T09:00:00Z" }))}{"job":"gm`;
    expect(parseRunsFile(text)).toEqual([run({ startedAt: "2026-12-16T09:00:00Z" })]);
  });

  it("reads the skip lines a gate script writes", () => {
    const line =
      '{"job":"github-prs","startedAt":"2026-12-16T09:00:00Z","outcome":"skipped","skipReason":"precheck"}';
    expect(parseRunsFile(line)[0]?.skipReason).toBe("precheck");
  });
});

describe("trimRunsFile", () => {
  it("keeps the newest lines once the file grows past the limit", () => {
    expect(trimRunsFile("a\nb\n", 2)).toBeNull();
    expect(trimRunsFile("a\nb\nc\n", 2)).toBe("b\nc\n");
  });
});

describe("summarizeJobs", () => {
  const now = "2026-12-16T12:00:00Z";

  it("counts runs, skips, missed slots and tokens per job", () => {
    const [gmail] = summarizeJobs(
      [
        run({
          startedAt: "2026-12-16T09:00:00Z",
          missed: 4,
          usage: { inputTokens: 100, outputTokens: 10 },
        }),
        run({ startedAt: "2026-12-16T09:05:00Z", outcome: "skipped", skipReason: "precheck" }),
        run({ startedAt: "2026-12-16T09:10:00Z", outcome: "failed", error: "boom" }),
        run({ startedAt: "2026-12-14T09:00:00Z", usage: { inputTokens: 999, outputTokens: 9 } }),
      ],
      "2026-12-16T00:00:00Z",
      now,
    );
    expect(gmail).toMatchObject({
      runs: 2,
      failed: 1,
      skipped: 1,
      missed: 4,
      inputTokens: 100,
      outputTokens: 10,
      runsWithUsage: 1,
      failingStreak: 1,
    });
  });

  it("flags a job after three failures in a row; skips don't reset the streak, a success does", () => {
    const failed = (startedAt: string) =>
      run({ startedAt, outcome: "failed", error: "Usage limit reached" });
    const entries = [
      failed("2026-12-16T09:00:00Z"),
      failed("2026-12-16T09:05:00Z"),
      run({ startedAt: "2026-12-16T09:07:00Z", outcome: "skipped", skipReason: "hold" }),
      failed("2026-12-16T09:10:00Z"),
    ];
    expect(failingJobs(summarizeJobs(entries, "2026-12-16T00:00:00Z", now))).toHaveLength(1);
    expect(
      failingJobs(
        summarizeJobs(
          [...entries, run({ startedAt: "2026-12-16T09:15:00Z" })],
          "2026-12-16T00:00:00Z",
          now,
        ),
      ),
    ).toHaveLength(0);
  });

  it("shows a usage-limit retry only while it is ahead", () => {
    const entries = [
      run({
        startedAt: "2026-12-16T09:00:00Z",
        outcome: "failed",
        error: "limit",
        retryAt: "2026-12-16T13:00:00Z",
      }),
    ];
    expect(summarizeJobs(entries, "2026-12-16T00:00:00Z", now)[0]?.retryAt).toBe(
      "2026-12-16T13:00:00Z",
    );
    expect(summarizeJobs(entries, "2026-12-16T00:00:00Z", "2026-12-16T14:00:00Z")[0]?.retryAt).toBe(
      null,
    );
  });
});

describe("failureGroups", () => {
  it("groups failures by signature across jobs, most frequent first", () => {
    const groups = failureGroups(
      [
        run({ startedAt: "2026-12-16T09:00:00Z", outcome: "failed", error: "Timed out after 30s" }),
        run({
          job: "slack-inbox",
          startedAt: "2026-12-16T09:01:00Z",
          outcome: "failed",
          error: "Timed out after 45s",
        }),
        run({ startedAt: "2026-12-16T09:02:00Z", outcome: "failed", error: "Permission denied" }),
      ],
      "2026-12-16T00:00:00Z",
    );
    expect(groups.map((group) => [group.count, group.jobs])).toEqual([
      [2, ["gmail-inbox", "slack-inbox"]],
      [1, ["gmail-inbox"]],
    ]);
    expect(groups[0]?.latest.job).toBe("slack-inbox");
  });
});
