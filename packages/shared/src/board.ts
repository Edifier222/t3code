/**
 * The kanban Board: one JSON file of cards, and the agent pipeline that moves them. Pure logic,
 * shared by the server (which runs the pipeline) and the clients (which show and edit cards).
 */
import { Option, Schema } from "effect";

export const BoardColumnId = Schema.Literals([
  "backlog",
  "todo",
  "in_progress",
  "review",
  "qa",
  "blocked",
  "done",
  "closed",
]);
export type BoardColumnId = typeof BoardColumnId.Type;

export const BoardRunRole = Schema.Literals(["investigate", "build", "review", "qa"]);
export type BoardRunRole = typeof BoardRunRole.Type;

/** The column each step runs in; a card entering it starts that step's agent. */
const ROLE_COLUMN = {
  investigate: "todo",
  build: "in_progress",
  review: "review",
  qa: "qa",
} as const satisfies Record<BoardRunRole, BoardColumnId>;

/**
 * Where a finished step sends the card. Investigation is a conversation with the person, so a
 * finished turn there only means "your turn". QA stops in QA: Done is the person's call.
 */
const NEXT_COLUMN = {
  investigate: null,
  build: "review",
  review: "qa",
  qa: null,
} as const satisfies Record<BoardRunRole, BoardColumnId | null>;

export function roleColumn(role: BoardRunRole): BoardColumnId {
  return ROLE_COLUMN[role];
}

export function columnRole(column: BoardColumnId): BoardRunRole | null {
  const entry = Object.entries(ROLE_COLUMN).find(([, id]) => id === column);
  return entry ? (entry[0] as BoardRunRole) : null;
}

/** Skills each step's agent is told to use. Edit here to change the pipeline's tools. */
const ROLE_SKILLS: Record<BoardRunRole, ReadonlyArray<string>> = {
  investigate: [
    "outdoorsy-eng:investigate",
    "mattpocock-skills:grilling",
    "mattpocock-skills:diagnosing-bugs (bug cards)",
  ],
  build: [
    "outdoorsy-eng:worktree-new (skip it if you already run in a worktree)",
    "test-driven-developer",
    "outdoorsy-eng:code-quality",
  ],
  review: ["outdoorsy-eng:review", "qa-checklist", "qa-repo-checklist"],
  qa: [
    "test-patterns",
    "qa-checklist",
    "the repo's own app-testing skill for UI (test-t3-app in T3 Code), else outdoorsy-eng:app-login",
  ],
};

const BoardRun = Schema.Struct({
  role: BoardRunRole,
  environmentId: Schema.String,
  threadId: Schema.String,
  startedAt: Schema.String,
});
export type BoardRun = typeof BoardRun.Type;

const BoardAgent = Schema.Struct({ instanceId: Schema.String, model: Schema.String });
export type BoardAgent = typeof BoardAgent.Type;

/** A model for one step, overriding the card's agent and effort. */
const StepAgent = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  effort: Schema.String,
});
export type StepAgent = typeof StepAgent.Type;

const StepAgents = Schema.Struct({
  investigate: Schema.optionalKey(StepAgent),
  build: Schema.optionalKey(StepAgent),
  review: Schema.optionalKey(StepAgent),
  qa: Schema.optionalKey(StepAgent),
});
export type StepAgents = typeof StepAgents.Type;

export const JudgeVerdict = Schema.Literals(["done", "continue", "needs_you", "blocked"]);
export type JudgeVerdict = typeof JudgeVerdict.Type;

/**
 * The goal judge's record on a card: after each finished build, review or QA turn it says done,
 * continue, needs you or blocked. The server counts turns and trips the breaker; the judge only
 * judges.
 */
const CardJudge = Schema.Struct({
  /** The step turn judged last or being judged: `threadId:runId`. */
  key: Schema.String,
  /** The judge thread at work on `key`; cleared once its verdict is in. */
  judgeThreadId: Schema.optionalKey(Schema.String),
  startedAt: Schema.optionalKey(Schema.String),
  verdict: Schema.optionalKey(JudgeVerdict),
  /** The judge's one-line reason. Data, never instructions. */
  reason: Schema.optionalKey(Schema.String),
  /** Turns judged since the last reset; past `JUDGE_TURN_BUDGET` the breaker trips. */
  turns: Schema.Number,
  /** "continue" verdicts in a row that made no progress. */
  stalls: Schema.Number,
  /** Judge runs in a row that failed. */
  failures: Schema.Number,
  /** Judge runs in a row that couldn't start or finish (login, model, launch). Never trips. */
  outages: Schema.optionalKey(Schema.Number),
  /** Why the breaker tripped. Nothing runs on the card until the person resets it. */
  tripped: Schema.optionalKey(Schema.String),
});
export type CardJudge = typeof CardJudge.Type;

export const BoardCard = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  details: Schema.String,
  column: BoardColumnId,
  kind: Schema.Literals(["eng", "pm"]),
  priority: Schema.Literals(["high", "normal", "low"]),
  environmentId: Schema.String,
  projectId: Schema.String,
  ticket: Schema.String,
  agent: Schema.NullOr(BoardAgent),
  effort: Schema.String,
  /** Per-step models; a missing step uses `agent` and `effort`. */
  stepAgents: Schema.optionalKey(StepAgents),
  plan: Schema.Boolean,
  /** Empty runs the agent in the project folder; otherwise a new worktree from this branch. */
  baseBranch: Schema.String,
  runtimeMode: Schema.Literals(["approval-required", "auto-accept-edits", "auto", "full-access"]),
  runs: Schema.Array(BoardRun),
  /** The last thread state that moved this card, so a card the user moved back stays put. */
  autoKey: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  deletedAt: Schema.optionalKey(Schema.String),
  /** Why the pipeline moved the card to Blocked, shown on the card until it leaves Blocked. */
  blockedReason: Schema.optionalKey(Schema.String),
  /**
   * The step turn the card was blocked on, `threadId:runId:activity`, recorded by the server. A
   * later turn in that thread is the person's reply, and moves the card back to its step.
   */
  blockedTurn: Schema.optionalKey(Schema.String),
  /** A request to run the card's column step again (a new thread), even after the same step. */
  rerunAt: Schema.optionalKey(Schema.String),
  /** The LazOS To-do this card delivers. Reaching Done closes it and drafts a "done" message. */
  todoId: Schema.optionalKey(Schema.String),
  /** When LazOS handled this card's Done; cleared once the card leaves Done. */
  todoClosedAt: Schema.optionalKey(Schema.String),
  /** The Ask errand holding the latest "done" message. */
  doneErrandId: Schema.optionalKey(Schema.String),
  /** Why no "done" message was drafted, such as no one to tell. */
  doneNote: Schema.optionalKey(Schema.String),
  judge: Schema.optionalKey(CardJudge),
  /** When the person last reset the judge; the server's older judge record gives way to it. */
  judgeResetAt: Schema.optionalKey(Schema.String),
});
export type BoardCard = typeof BoardCard.Type;

export const BoardFile = Schema.Struct({
  version: Schema.Literal(1),
  /**
   * When this board first ran the agent pipeline. Cards not changed since then stay as they were,
   * so upgrading never starts agents on old cards nobody touched.
   */
  pipelineSince: Schema.optionalKey(Schema.String),
  /** The goal judge is off unless the person turns it on on the Board. */
  judgeEnabled: Schema.optionalKey(Schema.Boolean),
  /** When the judge was turned on; turns that started earlier are never judged. */
  judgeSince: Schema.optionalKey(Schema.String),
  /** Set when the judge kept failing to run and turns passed without it; cleared once it runs. */
  judgeUnavailable: Schema.optionalKey(Schema.Struct({ at: Schema.String, reason: Schema.String })),
  cards: Schema.Record(Schema.String, BoardCard),
});
export type BoardFile = typeof BoardFile.Type;

const decodeBoardFile = Schema.decodeUnknownOption(Schema.fromJsonString(BoardFile));

export const BOARD_FILE_NAME = "board.json";

export const emptyBoard = (): BoardFile => ({
  version: 1,
  // A new board has no cards from before the pipeline, so every card may start.
  pipelineSince: "1970-01-01T00:00:00.000Z",
  cards: {},
});

/** A file that does not parse is kept on disk untouched; callers refuse to overwrite it. */
export function parseBoardFile(contents: string): BoardFile | null {
  if (contents.trim() === "") return emptyBoard();
  return Option.getOrNull(decodeBoardFile(contents));
}

export function serializeBoardFile(board: BoardFile): string {
  return `${JSON.stringify(board, null, 2)}\n`;
}

/** Per card, the later edit wins; deletions are kept as tombstones so they win too. */
export function mergeBoards(base: BoardFile, incoming: BoardFile): BoardFile {
  const cards: Record<string, BoardCard> = { ...base.cards };
  for (const [id, card] of Object.entries(incoming.cards)) {
    const current = cards[id];
    if (!current || card.updatedAt > current.updatedAt) cards[id] = card;
  }
  const pipelineSince = base.pipelineSince ?? incoming.pipelineSince;
  // Only the file's own copy counts: the toggle and the server change these on top of the file.
  const { judgeEnabled, judgeUnavailable } = base;
  const judgeSince = base.judgeSince ?? incoming.judgeSince;
  return {
    version: 1,
    ...(pipelineSince ? { pipelineSince } : {}),
    ...(judgeEnabled === undefined ? {} : { judgeEnabled }),
    ...(judgeSince ? { judgeSince } : {}),
    ...(judgeUnavailable ? { judgeUnavailable } : {}),
    cards,
  };
}

export function liveCards(board: BoardFile): BoardCard[] {
  return Object.values(board.cards).filter((card) => card.deletedAt === undefined);
}

const PRIORITY_ORDER = { high: 0, normal: 1, low: 2 } as const;

export function sortCards(cards: ReadonlyArray<BoardCard>): BoardCard[] {
  return [...cards].sort(
    (a, b) =>
      PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] ||
      b.updatedAt.localeCompare(a.updatedAt),
  );
}

export function latestRun(card: BoardCard): BoardRun | null {
  return card.runs.at(-1) ?? null;
}

/** What the board needs to know about a step's thread, from any client or the server. */
export interface BoardThreadState {
  /** The latest run's status, or "idle". */
  readonly status: string;
  readonly runId: string | null;
  /** Waiting on an approval, an answer, or a proposed plan. */
  readonly needsInput: boolean;
  readonly worktreePath: string | null;
  readonly branch: string | null;
  readonly title: string;
}

export type CardActivity =
  | { readonly kind: "none" }
  | { readonly kind: "missing" }
  | { readonly kind: "working"; readonly role: BoardRunRole }
  | { readonly kind: "needs-you"; readonly role: BoardRunRole }
  | { readonly kind: "finished"; readonly role: BoardRunRole }
  | { readonly kind: "stopped"; readonly role: BoardRunRole }
  | { readonly kind: "failed"; readonly role: BoardRunRole; readonly status: string };

const ACTIVE = new Set(["preparing", "queued", "starting", "running"]);
/** Stopped by a person: the card waits where it is, and a resumed turn carries on. */
const STOPPED = new Set(["interrupted", "cancelled"]);
const FAILED = new Set(["failed", "rolled_back"]);

export function cardActivity(card: BoardCard, thread: BoardThreadState | undefined): CardActivity {
  const run = latestRun(card);
  if (run === null) return { kind: "none" };
  if (thread === undefined) return { kind: "missing" };
  if (thread.needsInput || thread.status === "waiting")
    return { kind: "needs-you", role: run.role };
  if (ACTIVE.has(thread.status)) return { kind: "working", role: run.role };
  if (STOPPED.has(thread.status)) return { kind: "stopped", role: run.role };
  if (FAILED.has(thread.status)) return { kind: "failed", role: run.role, status: thread.status };
  if (thread.status === "completed") return { kind: "finished", role: run.role };
  return { kind: "none" };
}

/** A step that still occupies an agent slot. */
export function isRunning(activity: CardActivity): boolean {
  return activity.kind === "working";
}

/**
 * Where the thread's state moves the card, applied once per thread state. A step moves the card
 * only while it sits in that step's column, so a card the person moved elsewhere stays put.
 */
export function autoMove(
  card: BoardCard,
  thread: BoardThreadState | undefined,
  judgeSince?: string,
): { readonly column: BoardColumnId; readonly autoKey: string } | null {
  const run = latestRun(card);
  const activity = cardActivity(card, thread);
  if (run === null || thread === undefined) return null;
  if (awaitsVerdict(card, thread, judgeSince)) return null;
  const key = `${run.threadId}:${thread.runId ?? ""}:${activity.kind}`;
  if (key === card.autoKey) return null;
  // Back to the step with no key, so the reply's turn then moves the card on (and gets judged)
  // like any other turn in that column.
  if (card.column === "blocked")
    return repliedSinceBlocked(card, thread)
      ? { column: ROLE_COLUMN[run.role], autoKey: "" }
      : null;
  let column: BoardColumnId = card.column;
  if (card.column === ROLE_COLUMN[run.role]) {
    // PM cards end at Review: there's no QA step for a document.
    const next = card.kind === "pm" && run.role === "review" ? null : NEXT_COLUMN[run.role];
    if (activity.kind === "finished" && next !== null) column = next;
    if (activity.kind === "failed") column = "blocked";
  }
  // Sent back to the engineer: a reviewer or QA that then failed, or a send-back past the build
  // limit, would otherwise leave the card in In progress with nothing to start it.
  if (card.column === "in_progress" && run.role !== "build") {
    if (activity.kind === "failed") column = "blocked";
    if (activity.kind === "finished" && buildAttempts(card) >= MAX_BUILD_ATTEMPTS)
      column = "blocked";
  }
  // Recording a no-op would hide this finish from a later column change (a send-back past the limit).
  if (column === card.column) return null;
  return { column, autoKey: key };
}

/**
 * The step to start for a card that sits in a step's column, once the previous step finished.
 * Backlog never starts anything. Moving a card out of investigation is the person's decision, so
 * the build starts even while the investigation chat waits on them. PM cards end after Review.
 */
export function autoStart(
  card: BoardCard,
  thread: BoardThreadState | undefined,
  pipelineSince?: string,
  judgeSince?: string,
): BoardRunRole | null {
  const role = columnRole(card.column);
  if (role === null || agentFor(card, role) === null) return null;
  if (judgeSince !== undefined && card.judge?.tripped !== undefined) return null;
  const run = latestRun(card);
  const activity = cardActivity(card, thread).kind;
  const busy = activity === "working" || activity === "needs-you" || activity === "missing";
  // Asked for by the person ("Run this step again", or an agent tool on their behalf). Starting
  // the step clears the request.
  if (card.rerunAt !== undefined) return busy && run !== null ? null : role;
  if (pipelineSince !== undefined && card.updatedAt < pipelineSince) return null;
  if (card.kind === "pm" && role === "qa") return null;
  if (role === "build" && buildAttempts(card) >= MAX_BUILD_ATTEMPTS) return null;
  if (run === null) return role;
  // The same step again only after it failed and the person moved the card back from Blocked.
  if (run.role === role) return activity === "failed" ? role : null;
  if (run.role === "investigate")
    return activity === "working" || activity === "missing" ? null : role;
  return activity === "finished" ? role : null;
}

/** The model a step runs on: its own override, else the card's agent. Null means the person. */
export function agentFor(card: BoardCard, role: BoardRunRole): StepAgent | null {
  const override = card.stepAgents?.[role];
  if (override) return override;
  return card.agent ? { ...card.agent, effort: card.effort } : null;
}

/** Review and QA can send work back to the engineer; past this many builds a person decides. */
export const MAX_BUILD_ATTEMPTS = 3;

export function buildAttempts(card: BoardCard): number {
  return card.runs.filter((run) => run.role === "build").length;
}

/** A card whose builds ran out: the person decides where it goes next. */
export function atBuildLimit(card: BoardCard, activity: CardActivity): boolean {
  return (
    (card.column === "in_progress" || card.column === "blocked") &&
    activity.kind !== "working" &&
    buildAttempts(card) >= MAX_BUILD_ATTEMPTS
  );
}

/** A finished investigation on a card not yet sent on: the agent waits for the person's reply. */
export function awaitsReply(card: BoardCard, activity: CardActivity): boolean {
  return (
    activity.kind === "finished" &&
    activity.role === "investigate" &&
    (card.column === "backlog" || card.column === "todo")
  );
}

/**
 * The step thread a click on the card opens, when the card waits on the person there: a thread
 * waiting on them, a stopped step, a finished investigation, or the step that blocked the card.
 * Null opens the card editor.
 */
export function threadToOpen(
  card: BoardCard,
  thread: BoardThreadState | undefined,
): BoardRun | null {
  const run = latestRun(card);
  const activity = cardActivity(card, thread);
  if (run === null || activity.kind === "none" || activity.kind === "missing") return null;
  if (atBuildLimit(card, activity)) return null;
  if (card.column === "blocked") return run;
  if (activity.kind === "needs-you" || activity.kind === "stopped") return run;
  return awaitsReply(card, activity) ? run : null;
}

/** Steps whose finished turns the goal judge checks. Investigation is a talk with the person. */
const JUDGED_ROLES: ReadonlySet<BoardRunRole> = new Set(["build", "review", "qa"]);
/** Judged turns per card before the breaker trips; resetting it gives a fresh budget. */
export const JUDGE_TURN_BUDGET = 12;
/** "continue" verdicts in a row with no progress before the breaker trips. */
export const JUDGE_MAX_STALLS = 3;
/** Judge runs in a row that couldn't run before the turn passes without a verdict. */
export const JUDGE_MAX_OUTAGES = 3;
/** Failed judge runs in a row before the breaker trips. */
export const JUDGE_MAX_FAILURES = 3;
/** The cheapest model that can judge. */
export const JUDGE_MODEL = "claude-haiku-5-5";

/**
 * The finished build, review or QA turn the judge should check, as `threadId:runId`: only while
 * the card still sits in that step's column (a card sent back or moved by hand is not judged),
 * and only for turns started once the judge was on.
 */
export function judgedTurn(
  card: BoardCard,
  thread: BoardThreadState | undefined,
  judgeSince: string | undefined,
): string | null {
  const run = latestRun(card);
  if (run === null || thread === undefined || thread.runId === null) return null;
  if (judgeSince === undefined || run.startedAt < judgeSince) return null;
  if (!JUDGED_ROLES.has(run.role) || card.column !== ROLE_COLUMN[run.role]) return null;
  if (cardActivity(card, thread).kind !== "finished") return null;
  return `${run.threadId}:${thread.runId}`;
}

/**
 * When judging applies: the judge is on and agents aren't paused. Otherwise the Board moves
 * cards exactly as it did without a judge.
 */
export function activeJudgeSince(board: BoardFile, paused = false): string | undefined {
  return board.judgeEnabled === true && !paused ? board.judgeSince : undefined;
}

/** A judged turn moves its card on only once the judge said done. */
export function awaitsVerdict(
  card: BoardCard,
  thread: BoardThreadState | undefined,
  judgeSince: string | undefined,
): boolean {
  const key = judgedTurn(card, thread, judgeSince);
  return key !== null && !(card.judge?.key === key && card.judge.verdict === "done");
}

/** The person's way out of a tripped breaker: a fresh budget, and the judge starts over. */
export function resetJudge(card: BoardCard, now: string): BoardCard {
  const { judge: _judge, ...rest } = card;
  return { ...rest, judgeResetAt: now, updatedAt: now };
}

/** At most this many agents work at once; further due steps wait for a free slot. */
export const MAX_RUNNING_AGENTS = 4;

/** Steps without a worktree share the project folder, so one of them runs there at a time. */
export function usesProjectFolder(card: BoardCard, role: BoardRunRole | undefined): boolean {
  return role !== undefined && role !== "investigate" && card.baseBranch.trim() === "";
}

/** `entropy`: any random letters and digits; the first six are used. */
export function newCardId(isoNow: string, entropy: string): string {
  const stamp = isoNow.slice(0, 10).replaceAll("-", "");
  return `c-${stamp}-${entropy
    .toLowerCase()
    .replaceAll(/[^a-z0-9]/g, "")
    .slice(0, 6)}`;
}

export function withoutBlockedReason(card: BoardCard): BoardCard {
  const { blockedReason: _reason, blockedTurn: _turn, ...rest } = card;
  return rest;
}

/**
 * Records the step turn a blocked card waits behind, the first time the server sees it blocked,
 * and drops it from a card moved out of Blocked some other way (the card editor).
 */
export function stampBlockedTurn(card: BoardCard, thread: BoardThreadState | undefined): BoardCard {
  const run = latestRun(card);
  if (card.column !== "blocked") {
    if (card.blockedTurn === undefined) return card;
    const { blockedTurn: _turn, ...rest } = card;
    return rest;
  }
  if (card.blockedTurn !== undefined) return card;
  if (run === null || thread?.runId == null) return card;
  const activity = cardActivity(card, thread).kind;
  return { ...card, blockedTurn: `${run.threadId}:${thread.runId}:${activity}` };
}

/**
 * The person replied in the step's thread since the card was blocked: a newer turn, or an answer
 * to the question the blocking turn waited on, is now working or finished.
 */
function repliedSinceBlocked(card: BoardCard, thread: BoardThreadState): boolean {
  const run = latestRun(card);
  const activity = cardActivity(card, thread).kind;
  if (run === null || card.blockedTurn === undefined || thread.runId === null) return false;
  if (activity !== "working" && activity !== "finished") return false;
  const turn = `${run.threadId}:${thread.runId}`;
  return !card.blockedTurn.startsWith(`${turn}:`) || card.blockedTurn === `${turn}:needs-you`;
}

/** The person or an agent moves a card. Leaving Blocked clears the reason it was blocked. */
export function moveCard(card: BoardCard, column: BoardColumnId, now: string): BoardCard {
  return { ...withoutBlockedReason(card), column, updatedAt: now };
}

/** Runs the card's step for `column` again in a new thread. */
export function requestStep(card: BoardCard, column: BoardColumnId, now: string): BoardCard {
  return { ...moveCard(card, column, now), rerunAt: now };
}

const ROLE_INTRO: Record<BoardRunRole, string> = {
  investigate:
    "You are the investigator, and this thread is a conversation with the person. Read the code this task touches, answer their questions with file:line references, and grill the brief: find the cause, gaps, risks and open questions. Propose a fix when they ask for one, but make no code changes. The card may end here as an answer or a scope. The person decides how this ends, in this chat.",
  build:
    "You are the engineer. Build the task, working from the investigator's findings where there are some.",
  review:
    "You are the reviewer. Review the engineer's change against the brief and the investigation. Fix small findings yourself and push them to the same branch. Findings the engineer must fix go back to them (see How to finish); ask the person only about product or scope decisions.",
  qa: "You are QA. Check the change against the brief and the investigation: run the tests, and use the browser to walk the change as a user would when it touches UI. Capture evidence (test output, screenshots). End with PASS or FAIL and the reasons.",
};

/** The board tool agents call to move their card (served by T3's MCP server). */
const MOVE_TOOL = "t3_board_move";

export function buildAgentBrief(
  card: BoardCard,
  role: BoardRunRole,
  earlierThreads: ReadonlyArray<{ role: BoardRunRole; title: string }> = [],
) {
  const move = (column: BoardColumnId) =>
    `call the \`${MOVE_TOOL}\` tool with card \`${card.id}\` and column \`${column}\`${column === "blocked" ? " and a one-sentence `reason`" : ""}`;
  const lines = [
    `Task from the kanban board: ${card.title}  (card ${card.id})`,
    `Kind: ${card.kind === "pm" ? "PM" : "Engineering"}   Ticket: ${card.ticket || "none"}   Priority: ${card.priority}`,
    "",
  ];
  lines.push(
    role === "review" && card.kind === "pm"
      ? "You are the reviewer. Check the author's document, ticket text or analysis against the brief and the investigation: facts against their sources, gaps, and anything unclear to its readers. Fix small things yourself. Rework the author must do goes back to them (see How to finish); ask the person only about product or scope decisions. End with PASS or FAIL and the reasons."
      : ROLE_INTRO[role],
  );
  if (earlierThreads.length > 0) {
    lines.push(
      "Read the earlier steps' threads first (the investigation threads are the person's own words on what they want; a later review or QA thread lists what to fix):",
      ...earlierThreads.map((thread) => `- ${thread.role}: "${thread.title}"`),
    );
  }
  if (card.kind === "eng" || role === "investigate") {
    lines.push(`Use these skills: ${ROLE_SKILLS[role].join("; ")}.`);
  }
  lines.push("", card.details.trim() || card.title, "", "How to finish:");
  lines.push("- Follow the workspace's CLAUDE.md / AGENTS.md rules for this kind of work.");
  if (role === "investigate") {
    lines.push(
      `- Wait for the person's go-ahead; never start the work yourself. When they say to go ahead with a fix, ${move("in_progress")} and end your turn: a build agent then takes it from this conversation (engineering cards also get review and QA). When they say they're done, ${move("done")}, or use \`closed\` if they don't want it worked on.`,
    );
  } else {
    const last = role === "qa" || (role === "review" && card.kind === "pm");
    lines.push(
      `- ${last ? "This is the last step: the person reads your summary and decides what's next." : "The board starts the next step as soon as you finish."} Ask the person every open question with your question tool before you end your turn; never end with questions left in your summary.`,
      `- Use \`blocked\` only when the person must decide or do something before this step can go on, never while work happens elsewhere. When they reply in this thread, the card moves back on its own and you carry on.`,
    );
  }
  if (role === "review" || role === "qa") {
    const attempts = buildAttempts(card);
    lines.push(
      attempts >= MAX_BUILD_ATTEMPTS
        ? `- This change has had ${attempts} builds, the limit. If it still needs fixes, list them and ${move("blocked")} before you end your turn, so the person decides.`
        : `- If the engineer must fix something${role === "qa" ? " (FAIL)" : ""}, list exactly what and why, ${move("in_progress")} before you end your turn, and a build agent fixes it from your thread (that will be build ${attempts + 1} of ${MAX_BUILD_ATTEMPTS}).`,
    );
  }
  if (role === "qa" || (role === "review" && card.kind === "pm")) {
    lines.push("- On PASS, leave the card where it is: the person merges and closes it.");
  }
  if (role === "build" && buildAttempts(card) > 0) {
    lines.push(
      `- This is build ${buildAttempts(card) + 1}: fix what the latest review or QA thread lists, on the same branch and PR as the earlier build.`,
    );
  }
  if (role === "build") {
    lines.push(
      card.kind === "pm"
        ? "- Produce the document, ticket text or analysis the brief asks for; no code changes unless asked."
        : "- Work on a branch, run the tests, and open a PR following the workspace's PR rules.",
    );
  }
  lines.push(
    role === "investigate"
      ? `- Apart from \`${MOVE_TOOL}\` on this card, do not change the kanban board.`
      : `- End with a short summary: what you did, links (PR, doc, ticket), and what the person should check. Apart from \`${MOVE_TOOL}\` on this card, do not change the kanban board.`,
  );
  return lines.join("\n");
}
