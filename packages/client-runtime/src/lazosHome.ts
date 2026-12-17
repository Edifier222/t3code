import type { EnvironmentThreadShell } from "./state/shell.ts";
import { resolveThreadListStatus } from "./state/threadStatus.ts";
import type { ScheduledTask } from "@t3tools/contracts";
import {
  activeJudgeSince,
  awaitsVerdict,
  type BoardCard,
  type BoardFile,
  type BoardThreadState,
  buildAttempts,
  cardActivity,
  latestRun,
  liveCards,
  MAX_BUILD_ATTEMPTS,
} from "@t3tools/shared/board";
import {
  failingJobs,
  type JobSummary,
  type LazosRunEntry,
  summarizeJobs,
} from "@t3tools/shared/lazosRuns";
import {
  type ApprovalEntry,
  type Gates,
  type LaunchEntry,
  launchesByThread,
  type PromotionSuggestion,
  promotionSuggestions,
  type WebCheckProblem,
} from "@t3tools/shared/lazosControl";
import type { BrainProposal } from "@t3tools/shared/lazosBrain";
import type { LazosLearningView, LearningRule } from "@t3tools/shared/lazosLearning";
import type { TodayItem } from "@t3tools/shared/lazosToday";
import {
  flagKey,
  type ProjectProposal,
  type ProjectsView,
  type ProjectView,
  type WatchView,
} from "@t3tools/shared/lazosProjects";
import {
  type Answer,
  type AskFile,
  draftAnswers,
  type Errand,
  repliedErrands,
} from "@t3tools/shared/lazosAsk";
import { type RepliesFile, type Reply, repliesWithStatus } from "@t3tools/shared/replies";

/** What the Board shows about a card's thread; Home reads the same fields. */
export function threadState(
  thread:
    | Pick<
        EnvironmentThreadShell,
        | "runtime"
        | "latestRun"
        | "hasPendingApprovals"
        | "hasPendingUserInput"
        | "hasActionableProposedPlan"
        | "worktreePath"
        | "branch"
        | "title"
      >
    | undefined,
): BoardThreadState | undefined {
  if (thread === undefined) return undefined;
  return {
    status: thread.runtime?.status ?? thread.latestRun?.status ?? "idle",
    runId: thread.latestRun?.runId ?? null,
    needsInput:
      thread.hasPendingApprovals || thread.hasPendingUserInput || thread.hasActionableProposedPlan,
    worktreePath: thread.worktreePath ?? null,
    branch: thread.branch ?? null,
    title: thread.title,
  };
}

/** The thread fields Home reads; the full shell satisfies it. */
export type HomeThread = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "projectId"
  | "title"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingUserInputAt"
  | "pendingSubagentRequest"
  | "pendingGuestMessageCount"
  | "hasActionableProposedPlan"
  | "runtime"
  | "latestRun"
  | "blockedOnThreadWait"
  | "connectionPhase"
  | "remoteWorking"
  | "pendingBackgroundTasks"
  | "worktreePath"
  | "branch"
  | "archivedAt"
  | "deletedAt"
  | "updatedAt"
>;

export type HomeTask = Pick<
  ScheduledTask,
  "id" | "title" | "threadId" | "lastRunAt" | "lastRunStatus" | "lastRunError"
>;

export const threadKey = (environmentId: string, threadId: string) =>
  `${environmentId}\n${threadId}`;

/** What a thread waits on: an approval, an answer, a plan to review, or a guest's message. */
export type ThreadAsk = "approval" | "input" | "plan" | "guest";

export type CardReason = "blocked" | "your-turn" | "build-limit" | "needs-you" | "judge";

export type NeedsYouItem =
  | {
      readonly kind: "thread";
      readonly key: string;
      readonly at: string;
      readonly ask: ThreadAsk;
      readonly thread: HomeThread;
      /** The Board card this thread is a step of. */
      readonly card: BoardCard | null;
    }
  | {
      readonly kind: "send-approval";
      readonly key: string;
      readonly at: string;
      readonly reply: Reply;
      readonly threadId: string;
    }
  | {
      readonly kind: "send-failed";
      readonly key: string;
      readonly at: string;
      readonly reply: Reply;
    }
  | {
      readonly kind: "drafts";
      readonly key: string;
      readonly at: string;
      /** Newest first. */
      readonly replies: ReadonlyArray<Reply>;
    }
  | {
      readonly kind: "card";
      readonly key: string;
      readonly at: string;
      readonly reason: CardReason;
      readonly card: BoardCard;
      readonly thread: HomeThread | null;
    }
  | {
      readonly kind: "job-failing";
      readonly key: string;
      readonly at: string;
      readonly summary: JobSummary;
    }
  | {
      readonly kind: "promotion";
      readonly key: string;
      readonly at: string;
      readonly suggestion: PromotionSuggestion;
    }
  | {
      readonly kind: "brain-proposals";
      readonly key: string;
      readonly at: string;
      /** Oldest first, the order they wait in. */
      readonly proposals: ReadonlyArray<BrainProposal>;
    }
  | {
      readonly kind: "rule-proposals";
      readonly key: string;
      readonly at: string;
      /** Oldest first, the order they wait in. */
      readonly rules: ReadonlyArray<LearningRule>;
    }
  | {
      readonly kind: "recall-drop";
      readonly key: string;
      readonly at: string;
      readonly drop: NonNullable<LazosLearningView["recallDrop"]>;
    }
  | {
      readonly kind: "today-proposals";
      readonly key: string;
      readonly at: string;
      /** Oldest first, the order they wait in. */
      readonly proposals: ReadonlyArray<TodayItem>;
    }
  | {
      readonly kind: "project-proposals";
      readonly key: string;
      readonly at: string;
      /** Oldest first, the order they wait in. */
      readonly proposals: ReadonlyArray<{
        readonly title: string;
        readonly proposal: ProjectProposal;
      }>;
    }
  | {
      readonly kind: "project-late";
      readonly key: string;
      readonly at: string;
      readonly project: ProjectView;
    }
  | {
      readonly kind: "watch-flags";
      readonly key: string;
      readonly at: string;
      readonly watch: WatchView;
    }
  | {
      readonly kind: "errand-replied";
      readonly key: string;
      readonly at: string;
      readonly errand: Errand;
    }
  | {
      readonly kind: "answers";
      readonly key: string;
      readonly at: string;
      /** Newest first. */
      readonly answers: ReadonlyArray<Answer>;
    }
  | {
      readonly kind: "judge-unavailable";
      readonly key: string;
      readonly at: string;
      readonly reason: string;
    }
  | {
      readonly kind: "web-check";
      readonly key: string;
      readonly at: string;
      readonly reason: string;
    }
  | {
      readonly kind: "usage-limit";
      readonly key: string;
      readonly at: string;
      /** The earliest known reset, if any thread reported one. */
      readonly resetAt: string | null;
      readonly threads: ReadonlyArray<HomeThread>;
    };

/**
 * Items that wait on an answer stay until it is given; the rest are FYI and can be marked done.
 * A done FYI item comes back when it changes, because its key carries what changed.
 */
export function needsAnswer(item: NeedsYouItem): boolean {
  return (
    item.kind !== "card" &&
    item.kind !== "usage-limit" &&
    item.kind !== "job-failing" &&
    item.kind !== "judge-unavailable" &&
    item.kind !== "web-check" &&
    item.kind !== "project-late" &&
    item.kind !== "watch-flags" &&
    item.kind !== "recall-drop"
  );
}

/** 0: an agent is stopped on you. 1: something broke or waits on your call. 2: drafts. */
function urgency(item: NeedsYouItem): number {
  switch (item.kind) {
    case "thread":
    case "send-approval":
      return 0;
    case "send-failed":
    case "card":
    case "usage-limit":
    case "job-failing":
    case "judge-unavailable":
    case "web-check":
    case "promotion":
    case "errand-replied":
    case "project-late":
    case "watch-flags":
    case "recall-drop":
      return 1;
    case "drafts":
    case "brain-proposals":
    case "rule-proposals":
    case "today-proposals":
    case "project-proposals":
    case "answers":
      return 2;
  }
}

const instant = (iso: string | null | undefined) => {
  const parsed = Date.parse(iso ?? "");
  return Number.isNaN(parsed) ? 0 : parsed;
};

/** Most urgent first, then newest. */
export function sortNeedsYou(items: ReadonlyArray<NeedsYouItem>): NeedsYouItem[] {
  return [...items].sort((a, b) => urgency(a) - urgency(b) || instant(b.at) - instant(a.at));
}

const isLive = (thread: HomeThread) => thread.archivedAt === null && thread.deletedAt === null;

function threadAsk(thread: HomeThread): ThreadAsk | null {
  const status = resolveThreadListStatus(thread);
  if (status === "approval") return "approval";
  if (status === "input") return "input";
  if (status === "request") return "guest";
  if (thread.hasActionableProposedPlan) return "plan";
  return null;
}

export interface HomeSources {
  readonly now: string;
  readonly threads: ReadonlyArray<HomeThread>;
  /** `null` while the file is loading or unreadable. */
  readonly replies: RepliesFile | null;
  readonly board: BoardFile | null;
  readonly tasks: ReadonlyArray<HomeTask>;
  /** The LazOS run ledger; `null` while it is loading or unreadable. */
  readonly runs: ReadonlyArray<LazosRunEntry> | null;
  /** The gates in force; `null` while loading. */
  readonly gates: Gates | null;
  readonly approvals: ReadonlyArray<ApprovalEntry> | null;
  /** Why each LazOS thread was started. */
  readonly launches: ReadonlyArray<LaunchEntry> | null;
  /** Brain changes agents proposed, waiting in `_inbox/`; `null` while loading. */
  readonly brainProposals?: ReadonlyArray<BrainProposal> | null;
  /** Style rules and recall scores; `null` while loading. */
  readonly learning?: LazosLearningView | null;
  /** To-dos and Follow-ups agents proposed, waiting for the person; `null` while loading. */
  readonly todayProposals?: ReadonlyArray<TodayItem> | null;
  /** Errands and research answers from the Ask thread; `null` while loading. */
  readonly ask?: AskFile | null;
  /** Projects and sprint Watches, lateness counted on the server's day; `null` while loading. */
  readonly projects?: ProjectsView | null;
  /** Why the agents' browsing is blocked, from `web-check.json`; `null` when it works. */
  readonly webCheck?: WebCheckProblem | null;
}

/** Why a LazOS thread ran: its launch entry, or for an older send, the approval on the reply. */
function launchOf(
  byThread: ReadonlyMap<string, LaunchEntry>,
  threadId: string | null | undefined,
  fallback?: { readonly taskId?: string; readonly reply?: Reply },
): LaunchEntry | null {
  const entry = threadId == null ? undefined : byThread.get(threadId);
  if (entry !== undefined && (fallback?.taskId === undefined || entry.taskId === fallback.taskId))
    return entry;
  const reply = fallback?.reply;
  if (reply?.approvedAt === undefined || reply.sendThreadId === undefined) return null;
  return {
    threadId: reply.sendThreadId,
    at: reply.sendStartedAt ?? reply.approvedAt,
    cause: reply.saveAsDraft === true ? "slack-draft" : "reply-send",
    approvedBy: "you",
    approvedAt: reply.approvedAt,
    subject: reply.from.name,
  };
}

function cardsByThread(board: BoardFile | null): Map<string, BoardCard> {
  const byThread = new Map<string, BoardCard>();
  for (const card of board === null ? [] : liveCards(board)) {
    const run = latestRun(card);
    if (run !== null) byThread.set(threadKey(run.environmentId, run.threadId), card);
  }
  return byThread;
}

/** Every thing waiting on the user, most urgent and newest first. Done FYI items are left out. */
export function needsYouItems(sources: HomeSources, done: ReadonlySet<string>): NeedsYouItem[] {
  const { now, replies, board } = sources;
  const threads = sources.threads.filter(isLive);
  const threadsByKey = new Map(
    threads.map((thread) => [threadKey(thread.environmentId, thread.id), thread]),
  );
  const cardOf = cardsByThread(board);
  const items: NeedsYouItem[] = [];

  // Sends the person approved whose send thread now asks for the company's OK.
  const sendThreads = new Set<string>();
  for (const reply of replies === null ? [] : repliesWithStatus(replies, "sending", now)) {
    if (reply.sendThreadId === undefined) continue;
    // A send thread runs on the primary machine, the only one with a replies file.
    const thread = threads.find((entry) => entry.id === reply.sendThreadId);
    if (thread === undefined || !thread.hasPendingApprovals) continue;
    sendThreads.add(threadKey(thread.environmentId, thread.id));
    items.push({
      kind: "send-approval",
      key: `send-approval:${reply.id}:${reply.sendThreadId}`,
      at: reply.sendStartedAt ?? reply.updatedAt,
      reply,
      threadId: reply.sendThreadId,
    });
  }

  const askingThreads = new Set<string>();
  for (const thread of threads) {
    const key = threadKey(thread.environmentId, thread.id);
    if (sendThreads.has(key)) continue;
    const ask = threadAsk(thread);
    if (ask === null) continue;
    askingThreads.add(key);
    items.push({
      kind: "thread",
      key: `thread:${key}:${ask}`,
      at:
        (ask === "input" ? thread.pendingUserInputAt : null) ??
        thread.runtime?.updatedAt ??
        thread.updatedAt,
      ask,
      thread,
      card: cardOf.get(key) ?? null,
    });
  }

  if (replies !== null) {
    for (const reply of repliesWithStatus(replies, "failed", now))
      items.push({
        kind: "send-failed",
        key: `send-failed:${reply.id}`,
        at: reply.updatedAt,
        reply,
      });
    const drafts = repliesWithStatus(replies, "open", now).filter(
      (reply) => reply.kind === "reply",
    );
    const newest = drafts[0];
    if (newest !== undefined)
      items.push({ kind: "drafts", key: "drafts", at: newest.receivedAt, replies: drafts });
  }

  const judgeSince = board === null ? undefined : activeJudgeSince(board);
  // Turns passed unjudged because the judge couldn't run; it stays until the judge runs again.
  const unavailable = board?.judgeEnabled === true ? board.judgeUnavailable : undefined;
  if (unavailable !== undefined)
    items.push({
      kind: "judge-unavailable",
      key: `judge-unavailable:${unavailable.at}`,
      at: unavailable.at,
      reason: unavailable.reason,
    });

  // The agents' URL check failed its self-test, so the server blocked their browsing.
  if (sources.webCheck != null)
    items.push({
      kind: "web-check",
      key: `web-check:${sources.webCheck.at}`,
      at: sources.webCheck.at,
      reason: sources.webCheck.reason,
    });

  for (const card of board === null ? [] : liveCards(board)) {
    const run = latestRun(card);
    const runKey = run === null ? null : threadKey(run.environmentId, run.threadId);
    // A step thread already listed for its own question says it better.
    if (runKey !== null && askingThreads.has(runKey)) continue;
    const thread = runKey === null ? null : (threadsByKey.get(runKey) ?? null);
    const reason = cardReason(card, thread, judgeSince);
    if (reason === null) continue;
    items.push({
      kind: "card",
      key: `card:${card.id}:${card.updatedAt}:${reason}`,
      at: card.updatedAt,
      reason,
      card,
      thread,
    });
  }

  const limited = threads.filter(
    (thread) =>
      thread.runtime?.status === "failed" && thread.runtime.lastErrorClass === "usage_limit",
  );
  if (limited.length > 0) {
    const resets = limited
      .map((thread) => thread.runtime?.usageLimitResetAt ?? null)
      .filter((at): at is string => at !== null && instant(at) > 0)
      .sort((a, b) => instant(a) - instant(b));
    const runs = limited
      .map(
        (thread) =>
          `${threadKey(thread.environmentId, thread.id)}:${thread.latestRun?.runId ?? ""}`,
      )
      .sort();
    items.push({
      kind: "usage-limit",
      key: `usage-limit:${runs.join(",")}`,
      at: limited
        .map((thread) => thread.runtime?.updatedAt ?? thread.updatedAt)
        .sort((a, b) => instant(b) - instant(a))[0]!,
      resetAt: resets[0] ?? null,
      threads: limited,
    });
  }

  // A job that keeps failing; a new failure brings a done item back.
  for (const summary of failingJobs(summarizeJobs(sources.runs ?? [], now, now))) {
    const failure = summary.lastFailure;
    if (failure === null) continue;
    items.push({
      kind: "job-failing",
      key: `job-failing:${summary.job}:${failure.startedAt}`,
      at: failure.endedAt ?? failure.startedAt,
      summary,
    });
  }

  // A gate kind approved often enough without change; the person accepts or dismisses it.
  if (sources.gates !== null)
    for (const suggestion of promotionSuggestions(sources.approvals ?? [], sources.gates))
      items.push({
        kind: "promotion",
        key: `promotion:${suggestion.kind}:${suggestion.lastAt}`,
        at: suggestion.lastAt,
        suggestion,
      });

  // Nothing an agent proposes reaches the Brain until the person reviews it.
  const proposals = sources.brainProposals ?? [];
  if (proposals.length > 0)
    items.push({
      kind: "brain-proposals",
      key: "brain-proposals",
      at: proposals
        .map((proposal) => proposal.proposedAt)
        .sort((a, b) => instant(b) - instant(a))[0]!,
      proposals,
    });

  // A style rule shapes drafts only once the person approves it.
  const learning = sources.learning ?? null;
  const proposedRules = (learning?.file.rules ?? [])
    .filter((rule) => rule.status === "proposed")
    .sort((a, b) => instant(a.proposedAt) - instant(b.proposedAt));
  if (proposedRules.length > 0)
    items.push({
      kind: "rule-proposals",
      key: "rule-proposals",
      at: proposedRules[proposedRules.length - 1]!.proposedAt,
      rules: proposedRules,
    });
  // The Brain answered fewer recall questions after its tidy than the time before.
  if (learning?.recallDrop != null)
    items.push({
      kind: "recall-drop",
      key: `recall-drop:${learning.recallDrop.to.day}`,
      at: `${learning.recallDrop.to.day}T00:00:00.000Z`,
      drop: learning.recallDrop,
    });

  // An agent's To-do or Follow-up reaches the person's list only when they accept it.
  const todayProposals = sources.todayProposals ?? [];
  if (todayProposals.length > 0)
    items.push({
      kind: "today-proposals",
      key: "today-proposals",
      at: todayProposals.map((item) => item.createdAt).sort((a, b) => instant(b) - instant(a))[0]!,
      proposals: todayProposals,
    });

  // What agents proposed on Projects changes nothing until the person decides.
  const projects = sources.projects ?? null;
  const projectProposals = (projects?.projects ?? [])
    .flatMap((project) =>
      project.record.state !== "open"
        ? []
        : project.record.proposals
            .filter((proposal) => proposal.state === "proposed")
            .map((proposal) => ({ title: project.title, proposal })),
    )
    .sort((a, b) => instant(a.proposal.at) - instant(b.proposal.at));
  if (projectProposals.length > 0)
    items.push({
      kind: "project-proposals",
      key: "project-proposals",
      at: projectProposals[projectProposals.length - 1]!.proposal.at,
      proposals: projectProposals,
    });
  // Late work is back with the person; a direct report's only past the grace days.
  for (const project of projects?.projects ?? [])
    if (project.needsYou)
      items.push({
        kind: "project-late",
        key: `project-late:${project.record.id}:${project.record.due ?? ""}`,
        at: project.record.updatedAt,
        project,
      });
  // A watched sprint's flags that need the person; a new flag brings a done item back.
  for (const watch of projects?.watches ?? [])
    if (watch.yours.length > 0)
      items.push({
        kind: "watch-flags",
        key: `watch-flags:${watch.watch.id}:${watch.yours.map(flagKey).sort().join(",")}`,
        at: watch.watch.report?.readAt ?? watch.watch.createdAt,
        watch,
      });

  // An errand's answer arrived: it stays until the person marks the errand done on Ask.
  const ask = sources.ask ?? null;
  for (const errand of ask === null ? [] : repliedErrands(ask))
    items.push({
      kind: "errand-replied",
      key: `errand-replied:${errand.id}`,
      at: errand.repliedAt ?? errand.updatedAt,
      errand,
    });
  const answers = ask === null ? [] : draftAnswers(ask);
  if (answers.length > 0)
    items.push({ kind: "answers", key: "answers", at: answers[0]!.createdAt, answers });

  return sortNeedsYou(items.filter((item) => needsAnswer(item) || !done.has(item.key)));
}

function cardReason(
  card: BoardCard,
  thread: HomeThread | null,
  judgeSince: string | undefined,
): CardReason | null {
  const state = thread === null ? undefined : threadState(thread);
  const activity = cardActivity(card, state);
  if (card.column === "blocked") return "blocked";
  // The goal judge read the step's last reply as a question or a decision for the person.
  if (card.judge?.verdict === "needs_you" && awaitsVerdict(card, state, judgeSince)) return "judge";
  if (
    card.column === "in_progress" &&
    activity.kind !== "working" &&
    buildAttempts(card) >= MAX_BUILD_ATTEMPTS
  )
    return "build-limit";
  if (activity.kind === "needs-you") return "needs-you";
  if (activity.kind === "finished" && activity.role === "investigate" && card.column === "todo")
    return "your-turn";
  return null;
}

/** The badge count: each draft counts, as each waits on its own answer. */
export function needsYouCount(items: ReadonlyArray<NeedsYouItem>): number {
  return items.reduce(
    (sum, item) =>
      sum +
      (item.kind === "drafts"
        ? item.replies.length
        : item.kind === "brain-proposals" ||
            item.kind === "today-proposals" ||
            item.kind === "project-proposals"
          ? item.proposals.length
          : item.kind === "answers"
            ? item.answers.length
            : item.kind === "rule-proposals"
              ? item.rules.length
              : 1),
    0,
  );
}

export type RunningItem = {
  readonly key: string;
  readonly startedAt: string;
  readonly title: string;
  readonly thread: HomeThread | null;
  /** Why LazOS started it, when it did. */
  readonly launch: LaunchEntry | null;
} & (
  | { readonly source: "board"; readonly card: BoardCard }
  | { readonly source: "send"; readonly reply: Reply }
  | { readonly source: "scheduled"; readonly task: HomeTask }
  | { readonly source: "thread" }
);

/** Agent threads at work now, and scheduled runs, newest first. */
export function runningItems(sources: HomeSources): RunningItem[] {
  const { now, replies, board, tasks } = sources;
  const cardOf = cardsByThread(board);
  const sendOf = new Map<string, Reply>();
  for (const reply of replies === null ? [] : repliesWithStatus(replies, "sending", now))
    if (reply.sendThreadId !== undefined) sendOf.set(reply.sendThreadId, reply);
  const taskOf = new Map<string, HomeTask>();
  for (const task of tasks) if (task.threadId !== null) taskOf.set(task.threadId, task);
  const launches = launchesByThread(sources.launches ?? []);

  const items: RunningItem[] = [];
  const seenTasks = new Set<string>();
  for (const thread of sources.threads) {
    if (!isLive(thread)) continue;
    const status = resolveThreadListStatus(thread);
    if (status !== "working" && status !== "preparing") continue;
    const key = threadKey(thread.environmentId, thread.id);
    const startedAt =
      thread.runtime?.activityStartedAt ??
      thread.latestRun?.startedAt ??
      thread.latestRun?.requestedAt ??
      thread.updatedAt;
    const card = cardOf.get(key);
    const reply = sendOf.get(thread.id);
    const task = taskOf.get(thread.id);
    const launch = launchOf(launches, thread.id, {
      ...(task === undefined ? {} : { taskId: task.id }),
      ...(reply === undefined ? {} : { reply }),
    });
    const base = { key, startedAt, thread, launch };
    if (card !== undefined) items.push({ ...base, title: card.title, source: "board", card });
    else if (reply !== undefined)
      items.push({ ...base, title: reply.from.name, source: "send", reply });
    else if (task !== undefined) {
      seenTasks.add(task.id);
      items.push({ ...base, title: task.title, source: "scheduled", task });
    } else items.push({ ...base, title: thread.title, source: "thread" });
  }
  for (const task of tasks) {
    if (task.lastRunStatus !== "running" || seenTasks.has(task.id)) continue;
    items.push({
      key: `task:${task.id}`,
      startedAt: task.lastRunAt ?? now,
      title: task.title,
      thread: null,
      launch: null,
      source: "scheduled",
      task,
    });
  }
  return items.sort((a, b) => instant(b.startedAt) - instant(a.startedAt));
}

export type CatchUpItem =
  | {
      readonly kind: "reply-sent";
      readonly key: string;
      readonly at: string;
      readonly reply: Reply;
      readonly launch: LaunchEntry | null;
    }
  | {
      readonly kind: "card-done";
      readonly key: string;
      readonly at: string;
      readonly card: BoardCard;
    }
  | {
      readonly kind: "run";
      readonly key: string;
      readonly at: string;
      readonly task: HomeTask;
      readonly ok: boolean;
      readonly launch: LaunchEntry | null;
    };

export const CATCH_UP_LIMIT = 20;

/** What finished after `since`, newest first, at most `CATCH_UP_LIMIT`. */
export function catchUpItems(sources: HomeSources, since: string): CatchUpItem[] {
  const after = (at: string | null | undefined) => instant(at) > instant(since);
  const items: CatchUpItem[] = [];
  const launches = launchesByThread(sources.launches ?? []);
  for (const reply of sources.replies === null
    ? []
    : repliesWithStatus(sources.replies, "sent", sources.now))
    if (after(reply.sentAt))
      items.push({
        kind: "reply-sent",
        key: `reply:${reply.id}`,
        at: reply.sentAt!,
        reply,
        launch: launchOf(launches, reply.sendThreadId, { reply }),
      });
  for (const card of sources.board === null ? [] : liveCards(sources.board))
    if (card.column === "done" && after(card.updatedAt))
      items.push({ kind: "card-done", key: `card:${card.id}`, at: card.updatedAt, card });
  for (const task of sources.tasks)
    if (
      (task.lastRunStatus === "succeeded" || task.lastRunStatus === "failed") &&
      after(task.lastRunAt)
    )
      items.push({
        kind: "run",
        key: `task:${task.id}`,
        at: task.lastRunAt!,
        task,
        ok: task.lastRunStatus === "succeeded",
        launch: launchOf(launches, task.threadId, { taskId: task.id }),
      });
  return items.sort((a, b) => instant(b.at) - instant(a.at)).slice(0, CATCH_UP_LIMIT);
}
