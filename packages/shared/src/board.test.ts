import { describe, expect, it } from "vite-plus/test";

import {
  activeJudgeSince,
  agentFor,
  autoMove,
  autoStart,
  awaitsVerdict,
  resetJudge,
  buildAgentBrief,
  MAX_BUILD_ATTEMPTS,
  type BoardCard,
  emptyBoard,
  mergeBoards,
  moveCard,
  parseBoardFile,
  stampBlockedTurn,
  serializeBoardFile,
  threadToOpen,
  type BoardThreadState,
} from "./board.ts";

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

const thread = (status: string, patch: Partial<BoardThreadState> = {}): BoardThreadState => ({
  status,
  runId: "r1",
  needsInput: false,
  worktreePath: null,
  branch: null,
  title: "Thread",
  ...patch,
});

describe("autoMove", () => {
  it("moves a finished build to Review once, so a card moved back stays put", () => {
    const move = autoMove(card(), thread("completed"));
    expect(move?.column).toBe("review");
    expect(
      autoMove(card({ column: "in_progress", autoKey: move?.autoKey ?? "" }), thread("completed")),
    ).toBeNull();
  });

  it("never pulls a card back from a later column", () => {
    expect(autoMove(card({ column: "done" }), thread("completed"))).toBeNull();
    expect(autoMove(card({ column: "qa" }), thread("failed"))).toBeNull();
  });

  it("sends a failed build to Blocked", () => {
    expect(autoMove(card(), thread("failed"))?.column).toBe("blocked");
  });

  it("walks a finished step to the next column and stops in QA", () => {
    const run = (role: "build" | "review" | "qa") => [
      { role, environmentId: "env", threadId: "t1", startedAt: "2026-12-16T00:00:00Z" },
    ];
    const done = thread("completed");
    expect(autoMove(card({ runs: run("build") }), done)?.column).toBe("review");
    expect(autoMove(card({ column: "review", runs: run("review") }), done)?.column).toBe("qa");
    expect(autoMove(card({ column: "qa", runs: run("qa") }), done)).toBeNull();
  });
});

describe("autoStart", () => {
  it("starts investigation for a new card in To do, never in Backlog", () => {
    expect(autoStart(card({ column: "todo", runs: [] }), undefined)).toBe("investigate");
    expect(autoStart(card({ column: "backlog", runs: [] }), undefined)).toBeNull();
  });

  it("starts the column's step only after the previous step finished", () => {
    const moved = card({ column: "review" });
    expect(autoStart(moved, thread("completed"))).toBe("review");
    expect(autoStart(moved, thread("running"))).toBeNull();
    expect(autoStart(moved, thread("completed", { needsInput: true }))).toBeNull();
    expect(autoStart(card(), thread("completed"))).toBeNull();
  });

  it("keeps a card in investigation until the person gives the go-ahead", () => {
    const chatting = card({
      column: "todo",
      runs: [
        {
          role: "investigate",
          environmentId: "env",
          threadId: "t1",
          startedAt: "2026-12-16T00:00:00Z",
        },
      ],
    });
    expect(autoMove(chatting, thread("completed"))).toBeNull();
    expect(autoStart(chatting, thread("completed"))).toBeNull();
    const building = { ...chatting, column: "in_progress" as const };
    expect(autoStart(building, thread("completed", { needsInput: true }))).toBe("build");
    expect(autoStart(building, thread("running"))).toBeNull();
  });

  it("reviews PM cards, then stops in Review without a QA step", () => {
    expect(autoStart(card({ column: "review", kind: "pm" }), thread("completed"))).toBe("review");
    const reviewed = card({
      column: "review",
      kind: "pm",
      runs: [
        { role: "build", environmentId: "env", threadId: "t1", startedAt: "2026-12-16T00:00:00Z" },
        { role: "review", environmentId: "env", threadId: "t2", startedAt: "2026-12-16T00:01:00Z" },
      ],
    });
    expect(autoMove(reviewed, thread("completed"))).toBeNull();
    expect(autoStart({ ...reviewed, column: "qa" }, thread("completed"))).toBeNull();
  });
});

describe("team behaviour", () => {
  const build = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      role: "build" as const,
      environmentId: "env",
      threadId: `b${i}`,
      startedAt: "2026-12-16T00:00:00Z",
    }));
  const reviewRun = {
    role: "review" as const,
    environmentId: "env",
    threadId: "r1",
    startedAt: "2026-12-16T00:00:00Z",
  };

  it("runs each step on its own model, falling back to the card's agent", () => {
    const qa = { instanceId: "claudeAgent", model: "claude-sonnet-5-5", effort: "low" };
    const withOverride = card({ stepAgents: { qa } });
    expect(agentFor(withOverride, "qa")).toEqual(qa);
    expect(agentFor(withOverride, "build")).toEqual({
      instanceId: "claudeAgent",
      model: "claude-haiku-5-5",
      effort: "low",
    });
    expect(agentFor(card({ agent: null }), "build")).toBeNull();
  });

  it("restarts the build when review sends the card back, up to the build limit", () => {
    const sentBack = card({ column: "in_progress", runs: [...build(1), reviewRun] });
    expect(autoStart(sentBack, thread("completed"))).toBe("build");
    const exhausted = card({
      column: "in_progress",
      runs: [...build(MAX_BUILD_ATTEMPTS), reviewRun],
    });
    expect(autoStart(exhausted, thread("completed"))).toBeNull();
  });

  it("does not move a card the reviewer already sent back", () => {
    const sentBack = card({ column: "in_progress", runs: [...build(1), reviewRun] });
    expect(autoMove(sentBack, thread("completed"))).toBeNull();
  });

  it("tells review and QA how to send work back, and to block at the limit", () => {
    const once = buildAgentBrief(card({ runs: build(1) }), "review");
    expect(once).toContain("card `c1` and column `in_progress`");
    const atLimit = buildAgentBrief(card({ runs: build(MAX_BUILD_ATTEMPTS) }), "qa");
    expect(atLimit).toContain("card `c1` and column `blocked`");
    expect(buildAgentBrief(card({ runs: [] }), "investigate")).toContain(
      "card `c1` and column `in_progress`",
    );
  });
});

describe("review fixes", () => {
  const runOf = (role: "build" | "review" | "qa", i = 0) => ({
    role,
    environmentId: "env",
    threadId: `${role}${i}`,
    startedAt: "2026-12-16T00:00:00Z",
  });

  it("leaves cards untouched since the upgrade alone", () => {
    const old = card({ column: "todo", runs: [], updatedAt: "2026-12-01T00:00:00Z" });
    expect(autoStart(old, undefined, "2026-12-10T00:00:00Z")).toBeNull();
    expect(
      autoStart({ ...old, updatedAt: "2026-12-11T00:00:00Z" }, undefined, "2026-12-10T00:00:00Z"),
    ).toBe("investigate");
  });

  it("blocks a sent-back card whose reviewer failed or that hit the build limit", () => {
    const failed = card({ column: "in_progress", runs: [runOf("build"), runOf("review")] });
    expect(autoMove(failed, thread("failed"))?.column).toBe("blocked");
    const capped = card({
      column: "in_progress",
      runs: [runOf("build", 0), runOf("build", 1), runOf("build", 2), runOf("qa")],
    });
    expect(autoMove(capped, thread("completed"))?.column).toBe("blocked");
    // QA finishing in its own column records nothing, so the later send-back still blocks.
    const passed = { ...capped, column: "qa" as const };
    expect(autoMove(passed, thread("completed"))).toBeNull();
  });

  it("does not hand off to the build while the investigation thread is unknown", () => {
    const handedOff = card({
      column: "in_progress",
      runs: [{ role: "investigate", environmentId: "env", threadId: "i", startedAt: "x" }],
    });
    expect(autoStart(handedOff, undefined)).toBeNull();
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

describe("stopping and restarting steps", () => {
  it("keeps a stopped step in its column, and moves it on once a resumed turn finishes", () => {
    expect(autoMove(card(), thread("interrupted"))).toBeNull();
    expect(autoStart(card(), thread("interrupted"))).toBeNull();
    expect(autoMove(card(), thread("completed", { runId: "r2" }))?.column).toBe("review");
  });

  it("restarts a failed step when the person moves the card back from Blocked", () => {
    const failed = card();
    const move = autoMove(failed, thread("failed"));
    expect(move?.column).toBe("blocked");
    const movedBack = { ...failed, autoKey: move?.autoKey ?? "" };
    expect(autoMove(movedBack, thread("failed"))).toBeNull();
    expect(autoStart(movedBack, thread("failed"))).toBe("build");
  });

  it("runs the column's step again on request, once the current one is not busy", () => {
    const asked = card({ column: "review", rerunAt: "2026-12-16T01:00:00Z" });
    expect(autoStart(asked, thread("running"))).toBeNull();
    expect(autoStart(asked, thread("completed"))).toBe("review");
    expect(autoStart({ ...asked, column: "backlog" }, thread("completed"))).toBeNull();
  });
});

describe("unblocking on the person's reply", () => {
  const blocked = (patch: Partial<BoardCard> = {}) =>
    card({ column: "blocked", blockedReason: "Pick one", ...patch });

  it("remembers the turn a card was blocked on, once", () => {
    const stamped = stampBlockedTurn(blocked(), thread("running"));
    expect(stamped.blockedTurn).toBe("t1:r1:working");
    expect(stampBlockedTurn(stamped, thread("running", { runId: "r2" }))).toBe(stamped);
    expect(stampBlockedTurn(card(), thread("running")).blockedTurn).toBeUndefined();
    expect(stampBlockedTurn(blocked(), undefined).blockedTurn).toBeUndefined();
  });

  it("moves the card back to its step when the person's reply starts a new turn", () => {
    const waiting = stampBlockedTurn(blocked(), thread("completed"));
    expect(autoMove(waiting, thread("completed"))).toBeNull();
    expect(autoMove(waiting, thread("running", { runId: "r2" }))?.column).toBe("in_progress");
  });

  it("moves on through the step when the reply's turn already finished", () => {
    const waiting = stampBlockedTurn(blocked(), thread("completed"));
    const replied = thread("completed", { runId: "r2" });
    const back = autoMove(waiting, replied);
    expect(back?.column).toBe("in_progress");
    const inStep = moveCard(waiting, back?.column ?? "blocked", "2026-12-18T00:00:00Z");
    expect(autoMove({ ...inStep, autoKey: back?.autoKey ?? "" }, replied)?.column).toBe("review");
  });

  it("moves back when the person answers a question the blocked turn waited on", () => {
    const asking = stampBlockedTurn(blocked(), thread("running", { needsInput: true }));
    expect(autoMove(asking, thread("running"))?.column).toBe("in_progress");
  });

  it("keeps the card blocked while the blocking turn itself carries on or fails", () => {
    const working = stampBlockedTurn(blocked(), thread("running"));
    expect(autoMove(working, thread("completed"))).toBeNull();
    expect(autoMove(blocked(), thread("running", { runId: "r2" }))).toBeNull();
    const failed = stampBlockedTurn(blocked(), thread("failed"));
    expect(autoMove(failed, thread("failed", { runId: "r2" }))).toBeNull();
  });

  it("forgets the blocked turn when the card leaves Blocked", () => {
    const waiting = stampBlockedTurn(blocked(), thread("completed"));
    expect(moveCard(waiting, "in_progress", "2026-12-18T00:00:00Z").blockedTurn).toBeUndefined();
    const edited = { ...waiting, column: "todo" as const };
    expect(stampBlockedTurn(edited, thread("completed")).blockedTurn).toBeUndefined();
  });

  it("tells step agents to block only on the person, who unblocks by replying", () => {
    expect(buildAgentBrief(card(), "build")).toContain("moves back on its own");
  });
});

describe("clicking a card", () => {
  const investigation = {
    role: "investigate" as const,
    environmentId: "env",
    threadId: "t0",
    startedAt: "2026-12-15T00:00:00Z",
  };

  it("opens the thread that waits on the person", () => {
    expect(threadToOpen(card(), thread("waiting"))?.threadId).toBe("t1");
    expect(threadToOpen(card(), thread("running", { needsInput: true }))?.threadId).toBe("t1");
    expect(threadToOpen(card(), thread("interrupted"))?.threadId).toBe("t1");
  });

  it("opens a finished investigation, where the agent waits for a reply", () => {
    const investigating = card({ column: "todo", runs: [investigation] });
    expect(threadToOpen(investigating, thread("completed"))?.threadId).toBe("t0");
    const sentOn = card({ column: "in_progress", runs: [investigation] });
    expect(threadToOpen(sentOn, thread("completed"))).toBeNull();
    expect(threadToOpen({ ...sentOn, column: "done" }, thread("completed"))).toBeNull();
  });

  it("opens the step that stopped a blocked card", () => {
    expect(threadToOpen(card({ column: "blocked" }), thread("failed"))?.threadId).toBe("t1");
  });

  it("opens the editor when nothing waits on the person in a thread", () => {
    expect(threadToOpen(card(), thread("running"))).toBeNull();
    expect(threadToOpen(card(), thread("completed"))).toBeNull();
    expect(threadToOpen(card({ column: "blocked", runs: [] }), undefined)).toBeNull();
    expect(threadToOpen(card({ column: "blocked" }), undefined)).toBeNull();
  });

  it("opens the editor past the build limit, where the choice is where the card goes", () => {
    const build = card().runs[0]!;
    const limited = card({
      column: "blocked",
      runs: Array.from({ length: MAX_BUILD_ATTEMPTS }, (_, i) => ({ ...build, threadId: `t${i}` })),
    });
    expect(threadToOpen(limited, thread("completed"))).toBeNull();
  });
});

describe("goal judge gate", () => {
  const since = "2026-12-01T00:00:00Z";
  const done = thread("completed");

  it("holds a finished judged turn until the judge says done", () => {
    expect(awaitsVerdict(card(), done, since)).toBe(true);
    expect(autoMove(card(), done, since)).toBeNull();
    const judged = card({
      judge: { key: "t1:r1", verdict: "done", turns: 1, stalls: 0, failures: 0 },
    });
    expect(autoMove(judged, done, since)?.column).toBe("review");
    const waiting = card({
      judge: { key: "t1:r1", verdict: "needs_you", turns: 1, stalls: 0, failures: 0 },
    });
    expect(autoMove(waiting, done, since)).toBeNull();
  });

  it("leaves turns from before the judge, investigation and moved cards alone", () => {
    expect(awaitsVerdict(card(), done, undefined)).toBe(false);
    expect(awaitsVerdict(card(), done, "2027-01-01T00:00:00Z")).toBe(false);
    expect(awaitsVerdict(card({ column: "review" }), done, since)).toBe(false);
    const chat = card({
      column: "todo",
      runs: [{ role: "investigate", environmentId: "env", threadId: "t1", startedAt: since }],
    });
    expect(awaitsVerdict(chat, done, since)).toBe(false);
  });

  it("starts nothing on a tripped card until the person resets it or turns the judge off", () => {
    const tripped = card({
      column: "review",
      judge: { key: "t1:r1", turns: 12, stalls: 0, failures: 0, tripped: "Turn budget spent" },
    });
    expect(autoStart(tripped, done, undefined, since)).toBeNull();
    expect(autoStart(resetJudge(tripped, "2026-12-17T00:00:00Z"), done, undefined, since)).toBe(
      "review",
    );
    expect(autoStart(tripped, done)).toBe("review");
  });

  it("applies only while the judge is on and agents aren't paused", () => {
    const board = { version: 1 as const, judgeSince: since, cards: {} };
    expect(activeJudgeSince(board)).toBeUndefined();
    expect(activeJudgeSince({ ...board, judgeEnabled: true })).toBe(since);
    expect(activeJudgeSince({ ...board, judgeEnabled: true }, true)).toBeUndefined();
  });
});
