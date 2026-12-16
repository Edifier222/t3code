import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { describe, expect, it } from "vite-plus/test";

import {
  autoMove,
  type BoardCard,
  emptyBoard,
  mergeBoards,
  parseBoardFile,
  serializeBoardFile,
} from "./boardModel";

const card = (patch: Partial<BoardCard> = {}): BoardCard => ({
  id: "c1",
  title: "Task",
  details: "",
  column: "in_progress",
  kind: "eng",
  priority: "normal",
  environmentId: "env",
  projectId: "p1",
  ticket: "",
  agent: { instanceId: "claudeAgent", model: "claude-haiku-5-5" },
  effort: "low",
  plan: false,
  baseBranch: "",
  runtimeMode: "auto",
  runs: [
    { role: "build", environmentId: "env", threadId: "t1", startedAt: "2026-12-16T00:00:00Z" },
  ],
  autoKey: "",
  createdAt: "2026-12-16T00:00:00Z",
  updatedAt: "2026-12-16T00:00:00Z",
  ...patch,
});

const thread = (status: string): EnvironmentThreadShell =>
  ({
    runtime: { status },
    latestRun: { runId: "r1", status },
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
  }) as unknown as EnvironmentThreadShell;

describe("autoMove", () => {
  it("moves a finished build to Review once, so a card moved back stays put", () => {
    const move = autoMove(card(), thread("completed"));
    expect(move?.column).toBe("review");
    expect(
      autoMove(card({ column: "in_progress", autoKey: move?.autoKey ?? "" }), thread("completed")),
    ).toBeNull();
  });

  it("never pulls a card back from a later column", () => {
    expect(autoMove(card({ column: "done" }), thread("completed"))?.column).toBe("done");
    expect(autoMove(card({ column: "qa" }), thread("failed"))?.column).toBe("qa");
  });

  it("sends a failed build to Blocked", () => {
    expect(autoMove(card(), thread("failed"))?.column).toBe("blocked");
  });
});

describe("board file", () => {
  it("keeps the later edit of each card and round-trips through JSON", () => {
    const older = { ...emptyBoard(), cards: { c1: card({ title: "old" }) } };
    const newer = {
      ...emptyBoard(),
      cards: { c1: card({ title: "new", updatedAt: "2026-12-16T01:00:00Z" }) },
    };
    const merged = mergeBoards(newer, older);
    expect(merged.cards.c1?.title).toBe("new");
    expect(parseBoardFile(serializeBoardFile(merged))).toEqual(merged);
    expect(parseBoardFile("{ not json")).toBeNull();
  });
});
