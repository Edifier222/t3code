// oxlint-disable effecttsgo/node-builtin-import -- the gate is a real shell script, run in a temp dir.
import { describe, expect, it } from "@effect/vitest";
import { parseRunsFile } from "@t3tools/shared/lazosRuns";
import * as DateTime from "effect/DateTime";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  buildGateScript,
  missedIntervalSlots,
  nextMeetingPrep,
  PRECHECK_OUT,
  PRECHECK_PENDING,
  PRECHECK_SHA,
  scheduledRunMessageIds,
  slotsBetween,
  sumTurnUsage,
} from "./schedulerUpkeep.ts";

describe("buildGateScript", () => {
  const setup = (precheck: boolean) => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lazos-gate-"));
    const paths = {
      dir,
      runs: NodePath.join(dir, "runs.jsonl"),
      hold: NodePath.join(dir, "hold"),
      paused: NodePath.join(dir, "paused"),
      input: NodePath.join(dir, "input.txt"),
      script: NodePath.join(dir, "gate.sh"),
    };
    NodeFS.writeFileSync(
      paths.script,
      buildGateScript({
        job: "github-prs",
        runsPath: paths.runs,
        holdPath: paths.hold,
        pausedPath: paths.paused,
        ...(precheck ? { precheck: { command: `cat '${paths.input}'`, dir } } : {}),
      }),
    );
    const gate = () => NodeChildProcess.spawnSync("/bin/sh", [paths.script], { cwd: dir }).status;
    const ledger = () =>
      NodeFS.existsSync(paths.runs) ? parseRunsFile(NodeFS.readFileSync(paths.runs, "utf8")) : [];
    return { paths, gate, ledger };
  };

  it("passes without a hold, and skips while a usage-limit hold lasts", () => {
    const { paths, gate, ledger } = setup(false);
    expect(gate()).toBe(0);
    NodeFS.writeFileSync(paths.hold, "4102444800");
    expect(gate()).toBe(1);
    expect(ledger()).toMatchObject([{ job: "github-prs", outcome: "skipped", skipReason: "hold" }]);
    NodeFS.writeFileSync(paths.hold, "1");
    expect(gate()).toBe(0);
  });

  it("skips every run while all agents are paused, before its precheck", () => {
    const { paths, gate, ledger } = setup(true);
    NodeFS.writeFileSync(paths.input, "pr-1 SUCCESS\n");
    NodeFS.writeFileSync(paths.paused, "2026-12-16T09:00:00.000Z");
    expect(gate()).toBe(1);
    expect(ledger()).toMatchObject([
      { job: "github-prs", outcome: "skipped", skipReason: "paused" },
    ]);
    expect(NodeFS.existsSync(NodePath.join(paths.dir, PRECHECK_OUT))).toBe(false);
    NodeFS.rmSync(paths.paused);
    expect(gate()).toBe(0);
  });

  it("skips when the precheck output matches what the last successful run saw", () => {
    const { paths, gate, ledger } = setup(true);
    NodeFS.writeFileSync(paths.input, "pr-1 SUCCESS\n");
    expect(gate()).toBe(0);
    expect(NodeFS.readFileSync(NodePath.join(paths.dir, PRECHECK_OUT), "utf8")).toBe(
      "pr-1 SUCCESS",
    );
    // Not acknowledged yet: a failed run leaves the input to run again.
    expect(gate()).toBe(0);
    NodeFS.renameSync(
      NodePath.join(paths.dir, PRECHECK_PENDING),
      NodePath.join(paths.dir, PRECHECK_SHA),
    );
    expect(gate()).toBe(1);
    expect(ledger()).toMatchObject([{ outcome: "skipped", skipReason: "precheck" }]);
    NodeFS.writeFileSync(paths.input, "pr-1 FAILURE\n");
    expect(gate()).toBe(0);
  });

  it("records a failing precheck command as a failed run and skips", () => {
    const { gate, ledger } = setup(true);
    expect(gate()).toBe(1);
    expect(ledger()).toMatchObject([
      { outcome: "failed", error: "The precheck command exited with 1." },
    ]);
  });
});

describe("missed slots", () => {
  it("counts interval slots a late run stood in for", () => {
    expect(missedIntervalSlots(0, 4_000, 5_000)).toBe(0);
    expect(missedIntervalSlots(0, 5 * 60_000 * 12 + 30_000, 5 * 60_000)).toBe(12);
    expect(missedIntervalSlots(10_000, 0, 5_000)).toBe(0);
  });

  it("counts fixed-time slots between the last run and the skip", () => {
    const zoned = (iso: string) => DateTime.makeZonedUnsafe(iso, { timeZone: "UTC" });
    expect(
      slotsBetween(
        { type: "fixed_time", timeOfDay: "09:00" },
        zoned("2026-12-13T09:00:00Z"),
        zoned("2026-12-16T09:30:00Z"),
      ),
    ).toBe(3);
  });
});

describe("run lookup and usage", () => {
  it("names the scheduler's message ids for a run", () => {
    expect(scheduledRunMessageIds("t1", "2026-12-16T09:00:00.000Z")).toEqual([
      "scheduled-task-message:t1:1797411600000:scheduled",
      "scheduled-task-message:t1:1797411600000:manual",
    ]);
  });

  it("sums the tokens a run's turns reported", () => {
    expect(sumTurnUsage([{}, {}])).toBeNull();
    expect(
      sumTurnUsage([
        { turnTokenUsage: { inputTokens: 100, outputTokens: 5 } },
        { tokenUsage: { inputTokens: 20 } },
      ]),
    ).toEqual({ inputTokens: 120, outputTokens: 5 });
  });
});

describe("nextMeetingPrep", () => {
  it("places prep 15 minutes before the next meeting still far enough ahead", () => {
    const now = Date.parse("2026-12-16T09:50:00Z");
    expect(
      nextMeetingPrep(
        [
          { id: "b", title: "Later", startsAt: "2026-12-16T11:00:00Z" },
          { id: "a", title: "Too soon", startsAt: "2026-12-16T10:00:00Z" },
          { id: "c", title: "Next", startsAt: "2026-12-16T10:30:00Z" },
        ],
        now,
      ),
    ).toEqual({
      meeting: { id: "c", title: "Next", startsAt: "2026-12-16T10:30:00Z" },
      runAt: "2026-12-16T10:15:00.000Z",
    });
    expect(nextMeetingPrep([], now)).toBeNull();
  });
});
