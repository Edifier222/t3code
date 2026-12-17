import type { BoardCard, BoardFile } from "@t3tools/shared/board";
import { type ApprovalEntry, parseGatesFile } from "@t3tools/shared/lazosControl";
import type { RepliesFile, Reply } from "@t3tools/shared/replies";
import { describe, expect, it } from "vite-plus/test";

import {
  catchUpItems,
  type HomeSources,
  type HomeTask,
  type HomeThread,
  needsYouCount,
  needsYouItems,
  runningItems,
} from "./lazosHome.ts";

const NOW = "2026-12-16T12:00:00.000Z";

const thread = (id: string, patch: Partial<HomeThread> = {}): HomeThread =>
  ({
    environmentId: "env",
    id,
    projectId: "project",
    title: `Thread ${id}`,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingUserInputAt: null,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    hasActionableProposedPlan: false,
    runtime: null,
    latestRun: null,
    blockedOnThreadWait: false,
    remoteWorking: false,
    pendingBackgroundTasks: [],
    worktreePath: null,
    branch: null,
    archivedAt: null,
    deletedAt: null,
    updatedAt: "2026-12-16T10:00:00.000Z",
    ...patch,
  }) as HomeThread;

const runtime = (status: string, patch: Record<string, unknown> = {}) =>
  ({
    status,
    activeRunId: null,
    providerInstanceId: "claude",
    providerName: null,
    lastError: null,
    updatedAt: "2026-12-16T11:00:00.000Z",
    ...patch,
  }) as unknown as HomeThread["runtime"];

const reply = (id: string, patch: Partial<Reply> = {}): Reply => ({
  id,
  source: "gmail",
  sourceRef: `thread-${id}`,
  from: { name: `Sender ${id}`, address: `${id}@example.com` },
  where: "Acme",
  receivedAt: "2026-12-16T09:00:00.000Z",
  tab: "teams",
  kind: "reply",
  wants: "An answer",
  body: "Hi",
  draft: "Hello",
  why: [],
  remindIfNoReply: false,
  status: "open",
  createdAt: "2026-12-16T09:00:00.000Z",
  updatedAt: "2026-12-16T09:00:00.000Z",
  ...patch,
});

const card = (id: string, patch: Partial<BoardCard> = {}): BoardCard => ({
  id,
  title: `Card ${id}`,
  details: "",
  column: "backlog",
  kind: "eng",
  priority: "normal",
  environmentId: "env",
  projectId: "project",
  ticket: "",
  agent: null,
  effort: "",
  plan: false,
  baseBranch: "",
  runtimeMode: "approval-required",
  runs: [],
  autoKey: "",
  createdAt: "2026-12-16T08:00:00.000Z",
  updatedAt: "2026-12-16T08:00:00.000Z",
  ...patch,
});

const repliesFile = (...replies: Reply[]): RepliesFile => ({
  version: 1,
  replies: Object.fromEntries(replies.map((entry) => [entry.id, entry])),
});
const boardFile = (...cards: BoardCard[]): BoardFile => ({
  version: 1,
  cards: Object.fromEntries(cards.map((entry) => [entry.id, entry])),
});

const sources = (patch: Partial<HomeSources>): HomeSources => ({
  now: NOW,
  threads: [],
  replies: null,
  board: null,
  tasks: [],
  runs: null,
  gates: null,
  approvals: null,
  launches: null,
  ...patch,
});

describe("needsYouItems", () => {
  it("puts agents stopped on the user first, then problems, then drafts, newest first in each", () => {
    const items = needsYouItems(
      sources({
        threads: [
          thread("old", {
            hasPendingApprovals: true,
            runtime: runtime("waiting", { updatedAt: "2026-12-16T09:00:00.000Z" }),
          }),
          thread("new", {
            hasPendingUserInput: true,
            pendingUserInputAt: "2026-12-16T11:30:00.000Z",
          }),
        ],
        replies: repliesFile(
          reply("draft"),
          reply("failed", { status: "failed", updatedAt: "2026-12-16T11:59:00.000Z" }),
        ),
        board: boardFile(card("stuck", { column: "blocked", blockedReason: "No repo" })),
      }),
      new Set(),
    );
    expect(items.map((item) => item.key)).toEqual([
      "thread:env\nnew:input",
      "thread:env\nold:approval",
      "send-failed:failed",
      `card:stuck:2026-12-16T08:00:00.000Z:blocked`,
      "drafts",
    ]);
  });

  it("lists a send thread's approval once, as the send it belongs to", () => {
    const items = needsYouItems(
      sources({
        threads: [thread("send", { hasPendingApprovals: true })],
        replies: repliesFile(
          reply("r", { status: "sending", sendThreadId: "send", sendStartedAt: NOW }),
        ),
      }),
      new Set(),
    );
    expect(items.map((item) => item.kind)).toEqual(["send-approval"]);
  });

  it("shows a Board step's question as the thread, not again as the card", () => {
    const run = { role: "build" as const, environmentId: "env", threadId: "t", startedAt: NOW };
    const items = needsYouItems(
      sources({
        threads: [thread("t", { hasPendingApprovals: true })],
        board: boardFile(card("c", { column: "in_progress", runs: [run] })),
      }),
      new Set(),
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "thread", card: { id: "c" } });
  });

  it("lets FYI items be marked done but never an item that needs an answer", () => {
    const input = sources({
      threads: [
        thread("limited", { runtime: runtime("failed", { lastErrorClass: "usage_limit" }) }),
        thread("asks", { hasPendingApprovals: true }),
      ],
    });
    const keys = needsYouItems(input, new Set()).map((item) => item.key);
    expect(needsYouItems(input, new Set(keys)).map((item) => item.kind)).toEqual(["thread"]);
  });

  it("brings a done card back when it changes", () => {
    const blocked = card("c", { column: "blocked" });
    const done = new Set(
      needsYouItems(sources({ board: boardFile(blocked) }), new Set()).map((item) => item.key),
    );
    const changed = { ...blocked, updatedAt: "2026-12-16T11:00:00.000Z" };
    expect(needsYouItems(sources({ board: boardFile(changed) }), done)).toHaveLength(1);
  });

  it("flags a scheduled job after three failures in a row, and again after a new failure", () => {
    const failed = (startedAt: string) =>
      ({ job: "gmail-inbox", startedAt, outcome: "failed", error: "Timed out" }) as const;
    const runs = [
      failed("2026-12-16T09:00:00.000Z"),
      failed("2026-12-16T09:05:00.000Z"),
      failed("2026-12-16T09:10:00.000Z"),
    ];
    expect(needsYouItems(sources({ runs: runs.slice(0, 2) }), new Set())).toEqual([]);
    const [item] = needsYouItems(sources({ runs }), new Set());
    expect(item?.kind).toBe("job-failing");
    const done = new Set([item!.key]);
    expect(needsYouItems(sources({ runs }), done)).toEqual([]);
    expect(
      needsYouItems(sources({ runs: [...runs, failed("2026-12-16T09:15:00.000Z")] }), done),
    ).toHaveLength(1);
  });

  it("leaves out archived threads and FYI replies, and counts each draft for the badge", () => {
    const items = needsYouItems(
      sources({
        threads: [thread("gone", { hasPendingApprovals: true, archivedAt: NOW })],
        replies: repliesFile(reply("a"), reply("b"), reply("fyi", { kind: "fyi" })),
      }),
      new Set(),
    );
    expect(items.map((item) => item.kind)).toEqual(["drafts"]);
    expect(needsYouCount(items)).toBe(2);
  });

  it("holds Brain proposals until the person reviews them, counting each", () => {
    const proposal = (id: string, proposedAt: string) => ({
      id,
      proposedAt,
      proposedBy: "thread-1",
      why: "From a signature",
      change: { type: "fact", entityId: "person:a", text: "Leads ops" } as const,
    });
    const items = needsYouItems(
      sources({
        brainProposals: [proposal("p1", "2026-12-16T08:00:00.000Z"), proposal("p2", NOW)],
      }),
      new Set(["brain-proposals"]),
    );
    expect(items.map((item) => [item.kind, item.at])).toEqual([["brain-proposals", NOW]]);
    expect(needsYouCount(items)).toBe(2);
    expect(needsYouItems(sources({ brainProposals: [] }), new Set())).toEqual([]);
  });

  it("holds proposed style rules for review and shows a recall drop until marked done", () => {
    const rule = (id: string, status: "proposed" | "approved") => ({
      id,
      source: "gmail" as const,
      tag: "shorter" as const,
      text: "Keep drafts shorter.",
      status,
      proposedAt: NOW,
      examples: [],
      words: [],
    });
    const learning = {
      file: {
        version: 1 as const,
        rules: [rule("gmail:shorter", "proposed"), rule("slack:shorter", "approved")],
        tidy: { enabled: true },
        curator: { enabled: false },
        recall: [],
      },
      metric: { sent: 0, sentEdited: 0, dismissed: 0, noReply: 0, notSent: 0, uneditedShare: null },
      recallDrop: {
        from: { day: "2026-12-15", recall: 1, cases: 20 },
        to: { day: "2026-12-16", recall: 0.9, cases: 20 },
      },
    };
    const items = needsYouItems(sources({ learning }), new Set(["recall-drop:2026-12-16"]));
    expect(items.map((item) => item.kind)).toEqual(["rule-proposals"]);
    expect(needsYouCount(items)).toBe(1);
    expect(needsYouItems(sources({ learning }), new Set()).map((item) => item.kind)).toContain(
      "recall-drop",
    );
  });

  it("holds proposed To-dos and Follow-ups until the person accepts or dismisses them", () => {
    const proposed = (id: string, createdAt: string) => ({
      id,
      kind: "todo" as const,
      title: `Item ${id}`,
      status: "proposed" as const,
      inferred: true,
      createdAt,
      updatedAt: createdAt,
    });
    const items = needsYouItems(
      sources({
        todayProposals: [proposed("t1", "2026-12-16T08:00:00.000Z"), proposed("t2", NOW)],
      }),
      new Set(["today-proposals"]),
    );
    expect(items.map((item) => [item.kind, item.at])).toEqual([["today-proposals", NOW]]);
    expect(needsYouCount(items)).toBe(2);
  });

  it("holds Project proposals, and brings back late work and sprint flags the server marked yours", () => {
    const record = (id: string, patch: object) => ({
      id,
      kind: "problem" as const,
      state: "open" as const,
      evidence: [],
      options: [],
      proposals: [],
      createdAt: NOW,
      updatedAt: NOW,
      ...patch,
    });
    const flag = {
      issue: "TNS-2",
      summary: "Rules audit",
      status: "To Do",
      flag: "unassigned" as const,
      why: "Nobody owns it",
    };
    const items = needsYouItems(
      sources({
        projects: {
          today: "2026-12-16",
          projects: [
            {
              title: "Chargebacks",
              keys: [],
              ownerSide: "team",
              daysLate: 4,
              needsYou: true,
              record: record("project:chargebacks", {
                due: "2026-12-10",
                proposals: [
                  {
                    key: "a",
                    kind: "status",
                    text: "On track",
                    why: "Jira",
                    proposedBy: "t",
                    at: NOW,
                    state: "proposed",
                  },
                  {
                    key: "b",
                    kind: "status",
                    text: "Old",
                    why: "Jira",
                    proposedBy: "t",
                    at: NOW,
                    state: "dismissed",
                  },
                ],
              }),
            },
            {
              title: "Quiet",
              keys: [],
              ownerSide: "team",
              daysLate: 2,
              needsYou: false,
              record: record("project:quiet", {}),
            },
          ],
          watches: [
            {
              watch: {
                id: "jira-sprint:TNS",
                kind: "jira-sprint",
                jiraProject: "TNS",
                label: "T&S",
                dismissed: [],
                createdAt: NOW,
              },
              yours: [flag],
              team: [],
              watching: [],
              dismissed: [],
            },
          ],
        },
      }),
      new Set(["project-late:project:chargebacks:2026-12-10"]),
    );
    expect(items.map((item) => item.kind).sort()).toEqual(["project-proposals", "watch-flags"]);
    expect(needsYouCount(items)).toBe(2);
  });

  it("holds an answered errand until it is closed, and draft answers until reviewed", () => {
    const errand = (id: string, patch: object) => ({
      id,
      ask: `Errand ${id}`,
      channel: "slack" as const,
      to: { name: "Alleah", address: "U0ALLEAH" },
      replyId: `errand:${id}`,
      notify: true,
      threadId: "thread:ask",
      createdAt: NOW,
      updatedAt: NOW,
      ...patch,
    });
    const answer = (id: string, status: "draft" | "kept") => ({
      id,
      question: `Question ${id}`,
      answer: "Answer",
      sources: [],
      confidence: "low" as const,
      status,
      threadId: "thread:ask",
      createdAt: NOW,
      updatedAt: NOW,
    });
    const ask = {
      version: 1 as const,
      errands: {
        e1: errand("e1", { answerReplyId: "slack:D1:1", repliedAt: NOW }),
        e2: errand("e2", { answerReplyId: "slack:D1:2", repliedAt: NOW, closed: "done" }),
        e3: errand("e3", {}),
      },
      answers: { a1: answer("a1", "draft"), a2: answer("a2", "draft"), a3: answer("a3", "kept") },
      sopThreads: {},
    };
    const items = needsYouItems(sources({ ask }), new Set(["errand-replied:e1", "answers"]));
    expect(items.map((item) => item.key)).toEqual(["errand-replied:e1", "answers"]);
    expect(needsYouCount(items)).toBe(3);
  });
});

describe("promotion suggestions", () => {
  it("asks once a non-message kind was approved five times in a row, never for a message", () => {
    const approvals = (kind: string): ApprovalEntry[] =>
      Array.from({ length: 5 }, (_, index) => ({
        kind,
        outcome: "approved" as const,
        at: `2026-12-16T0${index}:00:00.000Z`,
      }));
    const gates = parseGatesFile(JSON.stringify({ rules: { "mark-read": "approve" } }));
    const items = needsYouItems(
      sources({ gates, approvals: [...approvals("mark-read"), ...approvals("email")] }),
      new Set(),
    );
    expect(items.map((item) => item.key)).toEqual(["promotion:mark-read:2026-12-16T04:00:00.000Z"]);
  });
});

describe("runningItems", () => {
  it("names each working thread by what started it", () => {
    const run = { role: "build" as const, environmentId: "env", threadId: "b", startedAt: NOW };
    const task: HomeTask = {
      id: "task" as HomeTask["id"],
      title: "Read Gmail",
      threadId: null,
      lastRunAt: "2026-12-16T11:50:00.000Z",
      lastRunStatus: "running",
      lastRunError: null,
    };
    const items = runningItems(
      sources({
        threads: [
          thread("b", {
            runtime: runtime("running", { activityStartedAt: "2026-12-16T11:00:00.000Z" }),
          }),
          thread("idle"),
          thread("s", {
            runtime: runtime("running", { activityStartedAt: "2026-12-16T11:55:00.000Z" }),
          }),
        ],
        replies: repliesFile(reply("r", { status: "sending", sendThreadId: "s" })),
        board: boardFile(card("c", { column: "in_progress", runs: [run] })),
        tasks: [task],
      }),
    );
    expect(items.map((item) => [item.source, item.title])).toEqual([
      ["send", "Sender r"],
      ["scheduled", "Read Gmail"],
      ["board", "Card c"],
    ]);
  });

  it("says why each LazOS thread runs", () => {
    const items = runningItems(
      sources({
        threads: [
          thread("s", { runtime: runtime("running") }),
          thread("t", { runtime: runtime("running") }),
        ],
        replies: repliesFile(
          reply("r", {
            status: "sending",
            sendThreadId: "s",
            approvedAt: "2026-12-16T11:58:00.000Z",
          }),
        ),
        launches: [
          {
            threadId: "t",
            at: "2026-12-16T11:00:00.000Z",
            cause: "catch-up",
            subject: "Read Gmail",
          },
        ],
      }),
    );
    expect(
      items.map((item) => [item.thread?.id, item.launch?.cause, item.launch?.approvedAt]),
    ).toEqual(
      expect.arrayContaining([
        ["s", "reply-send", "2026-12-16T11:58:00.000Z"],
        ["t", "catch-up", undefined],
      ]),
    );
  });
});

describe("catchUpItems", () => {
  it("lists what finished after the last visit, newest first", () => {
    const since = "2026-12-16T10:00:00.000Z";
    const items = catchUpItems(
      sources({
        replies: repliesFile(
          reply("sent", { status: "sent", sentAt: "2026-12-16T11:00:00.000Z" }),
          reply("earlier", { status: "sent", sentAt: "2026-12-16T09:00:00.000Z" }),
        ),
        board: boardFile(card("done", { column: "done", updatedAt: "2026-12-16T10:30:00.000Z" })),
        tasks: [
          {
            id: "t" as HomeTask["id"],
            title: "Read Slack",
            threadId: null,
            lastRunAt: "2026-12-16T11:30:00.000Z",
            lastRunStatus: "failed",
            lastRunError: "Slack is down",
          },
        ],
      }),
      since,
    );
    expect(items.map((item) => item.key)).toEqual(["task:t", "reply:sent", "card:done"]);
  });
});
