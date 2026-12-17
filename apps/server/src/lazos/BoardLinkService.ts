/**
 * LazOS's side of the Board. A card reaching Done closes its To-do and drafts a "done" message
 * that waits in Replies. When the person turns it on, a read-only goal judge rules on each finished
 * build, review or QA turn, and a breaker stops runaway loops until the person resets it.
 */
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  type ReplyStatus,
  RunId,
  ThreadId,
  type TodayItem,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import {
  agentFor,
  type BoardCard,
  type BoardFile,
  type BoardRun,
  activeJudgeSince,
  judgedTurn,
  latestRun,
  liveCards,
  JUDGE_MODEL,
} from "@t3tools/shared/board";
import {
  claimJudge,
  doneErrandInput,
  doneRecipient,
  JUDGE_OUTPUT_SCHEMA,
  type JudgeOutput,
  readJudgeOutput,
  recordJudgeFailure,
  recordJudgeOutage,
  recordVerdict,
} from "@t3tools/shared/lazosBoardLink";
import { itemOf, todayStatus } from "@t3tools/shared/lazosToday";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";

import * as BoardService from "../board/BoardService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as AskService from "./AskService.ts";
import { buildJudgeBrief, CONTINUE_MESSAGE } from "./boardJudgePrompts.ts";
import * as BrainService from "./BrainService.ts";
import * as LazosAgentsService from "./LazosAgentsService.ts";
import * as LazosControlService from "./LazosControlService.ts";
import * as RepliesService from "./RepliesService.ts";
import * as TodayService from "./TodayService.ts";

export class BoardLinkService extends Context.Service<
  BoardLinkService,
  { readonly start: () => Effect.Effect<void, never, Scope.Scope> }
>()("t3/lazos/BoardLinkService") {}

const TICK = Duration.seconds(5);
/** Judges are short Haiku turns; this many at once is plenty. */
const MAX_JUDGES = 2;
const JUDGE_WAIT_MS = 10 * 60_000;
/** A judge claimed in the file with no thread here (the server restarted) counts as an outage. */
const STALE_JUDGE_MS = JUDGE_WAIT_MS + 60_000;
/** A "done" draft in these states is still the person's to send; another would repeat it. */
const UNSENT: ReadonlyArray<ReplyStatus> = ["open", "snoozed", "approved", "sending", "failed"];

/** Fields only this service writes. */
type Owned = Pick<BoardCard, "todoClosedAt" | "doneErrandId" | "doneNote" | "judge">;
interface JournalEntry {
  readonly at: string;
  readonly owned: Owned;
}
/** Long enough to outlast a client's read-then-write of the whole file. */
const JOURNAL_MS = 60_000;

const ownedOf = ({ todoClosedAt, doneErrandId, doneNote, judge }: BoardCard): Owned => ({
  ...(todoClosedAt === undefined ? {} : { todoClosedAt }),
  ...(doneErrandId === undefined ? {} : { doneErrandId }),
  ...(doneNote === undefined ? {} : { doneNote }),
  ...(judge === undefined ? {} : { judge }),
});

const canonical = (owned: Owned) =>
  JSON.stringify([
    owned.todoClosedAt ?? null,
    owned.doneErrandId ?? null,
    owned.doneNote ?? null,
    owned.judge === undefined
      ? null
      : Object.entries(owned.judge).sort(([a], [b]) => (a < b ? -1 : 1)),
  ]);

/**
 * Web clients write the whole file from what they read a moment ago, so one can undo a write of
 * ours that landed in between. Our last write wins back, except over the person's later reset.
 */
const restore = (card: BoardCard, entry: JournalEntry | undefined): BoardCard => {
  if (entry === undefined) return card;
  const { todoClosedAt: _t, doneErrandId: _e, doneNote: _n, judge, ...rest } = card;
  const { judge: ours, ...done } = entry.owned;
  const kept = card.judgeResetAt !== undefined && card.judgeResetAt >= entry.at ? judge : ours;
  return { ...rest, ...done, ...(kept === undefined ? {} : { judge: kept }) };
};

type JudgeOutcome =
  | { readonly kind: "verdict"; readonly output: JudgeOutput }
  | { readonly kind: "failure" }
  | { readonly kind: "outage"; readonly reason: string };

const outage = (reason: string): JudgeOutcome => ({ kind: "outage", reason });

const make = Effect.gen(function* () {
  const board = yield* BoardService.BoardService;
  const today = yield* TodayService.TodayService;
  const ask = yield* AskService.AskService;
  const replies = yield* RepliesService.RepliesService;
  const brain = yield* BrainService.BrainService;
  const agents = yield* LazosAgentsService.LazosAgentsService;
  const control = yield* LazosControlService.LazosControlService;
  const launcher = yield* ThreadLaunchService.ThreadLaunchService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const judging = yield* Ref.make<ReadonlySet<string>>(new Set());
  const journal = yield* Ref.make<ReadonlyMap<string, JournalEntry>>(new Map());
  const writing = yield* Semaphore.make(1);

  const stamp = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  /**
   * Applies `change` to the card as it is now, with our own fields put back first; `null` changes
   * nothing but that. Returns the card as written.
   */
  const updateCard = Effect.fn("BoardLinkService.updateCard")(
    function* (id: string, change: (card: BoardCard) => BoardCard | null) {
      const now = yield* stamp;
      const entry = (yield* Ref.get(journal)).get(id);
      let written: BoardCard | null = null;
      yield* board.update((file) => {
        written = null;
        const card = file.cards[id];
        if (card === undefined || card.deletedAt !== undefined) return file;
        const restored = restore(card, entry);
        const next =
          change(restored) ??
          (canonical(ownedOf(restored)) === canonical(ownedOf(card)) ? null : restored);
        if (next === null) return file;
        written = { ...next, updatedAt: now };
        return { ...file, cards: { ...file.cards, [id]: written } };
      });
      const card: BoardCard | null = written;
      if (card !== null)
        yield* Ref.update(journal, (current) =>
          new Map(current).set(id, { at: now, owned: ownedOf(card) }),
        );
      return card;
    },
    (effect) => writing.withPermits(1)(effect),
  );

  /** Puts back what a client's stale write undid, and forgets writes old enough to be safe. */
  const reconcile = Effect.gen(function* () {
    const cutoff = DateTime.formatIso(
      DateTime.subtract(yield* DateTime.now, { milliseconds: JOURNAL_MS }),
    );
    const entries = yield* Ref.updateAndGet(
      journal,
      (current) => new Map([...current].filter(([, entry]) => entry.at >= cutoff)),
    );
    if (entries.size === 0) return;
    const file = yield* board.read;
    for (const [id, entry] of entries) {
      const card = file.cards[id];
      if (card === undefined) continue;
      if (canonical(ownedOf(restore(card, entry))) !== canonical(ownedOf(card)))
        yield* updateCard(id, () => null);
    }
  });

  /** The card's earlier "done" draft that still waits on the person, if any. */
  const waitingDraft = Effect.fn("BoardLinkService.waitingDraft")(function* (cardId: string) {
    const threadId = `board:${cardId}`;
    const drafts = (yield* replies.read).replies;
    return Object.values((yield* ask.read).errands).find((errand) => {
      const status = drafts[errand.replyId]?.status;
      return (
        errand.threadId === threadId &&
        errand.closed === undefined &&
        status !== undefined &&
        UNSENT.includes(status)
      );
    })?.id;
  });

  /** The card's "done" draft: the one an earlier, interrupted pass made, or a new one. */
  const draftDone = Effect.fn("BoardLinkService.draftDone")(function* (
    card: BoardCard,
    item: TodayItem,
  ) {
    const waiting = yield* waitingDraft(card.id);
    if (waiting !== undefined) return { doneErrandId: waiting };
    const entities = yield* Effect.forEach(item.brainLinks ?? [], (id) =>
      brain.get(id).pipe(
        Effect.map((entity) => [entity]),
        Effect.orElseSucceed(() => []),
      ),
    ).pipe(Effect.map((found) => found.flat()));
    const recipient = doneRecipient(item, entities);
    if (recipient === null)
      return { doneNote: "No one to tell: the To-do names no person LazOS can message" };
    return yield* ask
      .createErrand(doneErrandInput(item, recipient), `board:${card.id}`, [
        `Board card done: ${card.title}`,
      ])
      .pipe(
        Effect.map(({ errand }) => ({ doneErrandId: errand.id })),
        Effect.catchTags({
          AskRequestError: (error) =>
            Effect.succeed({ doneNote: `No "done" draft: ${error.detail}` }),
        }),
      );
  });

  /**
   * Drafts the message (or finds the draft an earlier, interrupted pass made), then closes the
   * To-do; returns what to record on the card.
   */
  const handleDone = Effect.fn("BoardLinkService.handleDone")(function* (
    card: BoardCard,
    todoId: string,
  ) {
    const now = yield* stamp;
    const item = itemOf(yield* today.read, todoId);
    if (item === undefined) return { doneNote: "The linked To-do no longer exists" };
    const drafted = yield* draftDone(card, item);
    const status = todayStatus(item, now);
    if (status === "open" || status === "snoozed")
      yield* today
        .resolve({ action: "done", id: item.id })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("LazOS could not close a card's To-do", { cardId: card.id, cause }),
          ),
        );
    return drafted;
  });

  /**
   * A card in Done with a To-do is handled once and marked only afterwards, so an interrupted
   * pass runs again and finds its own draft. Leaving Done re-arms it: reaching Done again closes
   * the To-do again (after an undo) and drafts again unless the last draft still waits.
   */
  const donePass = Effect.fn("BoardLinkService.donePass")(function* (file: BoardFile) {
    const environmentId = yield* environment.getEnvironmentId;
    for (const card of liveCards(file)) {
      if (card.environmentId !== environmentId) continue;
      if (card.todoClosedAt !== undefined && card.column !== "done") {
        yield* updateCard(card.id, (latest) => {
          if (latest.column === "done" || latest.todoClosedAt === undefined) return null;
          const { todoClosedAt: _at, ...rest } = latest;
          return rest;
        });
        continue;
      }
      const todoId = card.todoId;
      if (card.column !== "done" || todoId === undefined || card.todoClosedAt !== undefined)
        continue;
      const result = yield* handleDone(card, todoId).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS could not finish a card's Done; it tries again", {
            cardId: card.id,
            cause,
          }).pipe(Effect.as(null)),
        ),
      );
      if (result === null) continue;
      const now = yield* stamp;
      yield* updateCard(card.id, (latest) => {
        if (latest.column !== "done" || latest.todoId !== todoId) return null;
        if (latest.todoClosedAt !== undefined) return null;
        const { doneNote: _note, doneErrandId: _errand, ...rest } = latest;
        return { ...rest, ...result, todoClosedAt: now };
      });
    }
  });

  /** The Claude instance to judge with: the step's own when it is Claude, else any. */
  const judgeInstance = Effect.fn("BoardLinkService.judgeInstance")(function* (
    card: BoardCard,
    run: BoardRun,
  ) {
    const claude = (yield* providers.getProviders).filter(
      (provider) => provider.driver === "claudeAgent" && provider.enabled,
    );
    const own = agentFor(card, run.role)?.instanceId;
    return (claude.find((provider) => provider.instanceId === own) ?? claude[0])?.instanceId;
  });

  const lastReply = Effect.fn("BoardLinkService.lastReply")(function* (
    run: BoardRun,
    runId: string,
  ) {
    const { messages } = yield* threads.getThreadRecords(
      ThreadId.make(run.threadId),
      ["messages"],
      {
        messageRoles: ["assistant"],
        messageRunIds: [RunId.make(runId)],
      },
    );
    return messages.at(-1)?.text ?? "";
  });

  const fail = (cardId: string, key: string, judgeThreadId: string) =>
    stamp.pipe(
      Effect.flatMap((now) =>
        updateCard(cardId, (latest) => recordJudgeFailure(latest, key, judgeThreadId, now)),
      ),
    );

  /** Never the step's fault: counted apart, and after a few the turn passes unjudged. */
  const recordOutage = Effect.fn("BoardLinkService.recordOutage")(function* (
    cardId: string,
    key: string,
    judgeThreadId: string,
    reason: string,
  ) {
    const now = yield* stamp;
    let passed = false;
    yield* updateCard(cardId, (latest) => {
      const recorded = recordJudgeOutage(latest, key, judgeThreadId, reason, now);
      passed = recorded?.passed ?? false;
      return recorded?.card ?? null;
    });
    if (passed) yield* board.update((file) => ({ ...file, judgeUnavailable: { at: now, reason } }));
  });

  /** Drops a "continue" that was never sent, so a later pass judges that turn again. */
  const unrecord = (cardId: string, key: string) =>
    updateCard(cardId, (latest) => {
      if (latest.judge?.key !== key || latest.judge.verdict !== "continue") return null;
      const { verdict: _v, reason: _r, ...rest } = latest.judge;
      return { ...latest, judge: rest };
    });

  /** One judge run, sorted into a verdict, the judge's own failure, or an outage. */
  const runJudge = Effect.fn("BoardLinkService.runJudge")(
    function* (card: BoardCard, run: BoardRun, runId: string, judgeThreadId: string) {
      const instanceId = yield* judgeInstance(card, run);
      if (instanceId === undefined) return outage("No Claude provider to judge with");
      const projectId = ProjectId.make(yield* agents.boardJudgeProject);
      const reply = yield* lastReply(run, runId);
      yield* launcher.launch({
        commandId: CommandId.make(`lazos:judge:${judgeThreadId}`),
        threadId: ThreadId.make(judgeThreadId),
        projectId,
        title: `Judge: ${card.title}`,
        titleRenamed: true,
        modelSelection: { instanceId: ProviderInstanceId.make(instanceId), model: JUDGE_MODEL },
        runtimeMode: "approval-required",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: {
          messageId: MessageId.make(`message:lazos:${judgeThreadId}`),
          text: buildJudgeBrief(card, run.role, reply),
          attachments: [],
          outputSchema: JUDGE_OUTPUT_SCHEMA,
        },
        createdBy: "system",
        creationSource: "server",
      });
      yield* control.recordLaunch({
        threadId: judgeThreadId,
        at: yield* stamp,
        cause: "board-judge",
        subject: card.title,
      });
      const waited = yield* threads.waitForThread({
        projectId,
        threadId: ThreadId.make(judgeThreadId),
        timeoutMs: JUDGE_WAIT_MS,
        untilOutput: true,
      });
      const output = readJudgeOutput(waited.run?.output?.value);
      if (output !== null) return { kind: "verdict", output } satisfies JudgeOutcome;
      // A run that finished with unusable output is the judge's failure; one that never finished
      // is a login, model or provider problem.
      if (waited.run?.status === "completed") return { kind: "failure" } satisfies JudgeOutcome;
      return outage(
        waited.timedOut ? "The goal judge didn't answer in time" : "The goal judge's run failed",
      );
    },
    (effect, card) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("the Board's goal judge couldn't run", { cardId: card.id, cause }).pipe(
            Effect.as(outage("The goal judge couldn't start")),
          ),
        ),
      ),
  );

  /** Sends the step on only while its turn is still the one judged and the judge still applies. */
  const sendOn = Effect.fn("BoardLinkService.sendOn")(function* (
    card: BoardCard,
    run: BoardRun,
    key: string,
    judgeThreadId: string,
  ) {
    const file = yield* board.read;
    const current = file.cards[card.id];
    const step = yield* threads.getThreadShell(ThreadId.make(run.threadId));
    const judgeSince = activeJudgeSince(file, yield* control.paused);
    const due =
      current !== undefined &&
      current.deletedAt === undefined &&
      current.judge?.key === key &&
      current.judge.verdict === "continue" &&
      current.judge.tripped === undefined &&
      step != null &&
      judgedTurn(current, BoardService.toThreadState(step), judgeSince) === key;
    if (!due) return yield* unrecord(card.id, key);
    yield* threads
      .sendToThread({
        projectId: ProjectId.make(card.projectId),
        threadId: ThreadId.make(run.threadId),
        commandId: CommandId.make(`lazos:continue:${judgeThreadId}`),
        messageId: MessageId.make(`message:lazos-continue:${judgeThreadId}`),
        text: CONTINUE_MESSAGE,
        attachments: [],
        mode: "queue",
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS could not send a Board step on", {
            cardId: card.id,
            cause,
          }).pipe(Effect.andThen(unrecord(card.id, key))),
        ),
      );
  });

  /** One judge turn: run it, record the verdict, and only then send the step on. */
  const judge = Effect.fn("BoardLinkService.judge")(
    function* (card: BoardCard, run: BoardRun, runId: string, key: string, judgeThreadId: string) {
      const outcome = yield* runJudge(card, run, runId, judgeThreadId);
      if (outcome.kind === "failure") return yield* fail(card.id, key, judgeThreadId);
      if (outcome.kind === "outage")
        return yield* recordOutage(card.id, key, judgeThreadId, outcome.reason);
      const now = yield* stamp;
      let continueThread = false;
      const recorded = yield* updateCard(card.id, (latest) => {
        const result = recordVerdict(latest, key, judgeThreadId, outcome.output, now);
        continueThread = result?.continueThread ?? false;
        return result?.card ?? null;
      });
      yield* board.update((file) => {
        if (file.judgeUnavailable === undefined) return file;
        const { judgeUnavailable: _gone, ...rest } = file;
        return rest;
      });
      if (recorded !== null && continueThread) yield* sendOn(card, run, key, judgeThreadId);
    },
    (effect, card, _run, _runId, key, judgeThreadId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("the Board's goal judge failed", { cardId: card.id, cause }).pipe(
            Effect.andThen(recordOutage(card.id, key, judgeThreadId, "The goal judge failed")),
          ),
        ),
        Effect.ensuring(
          Ref.update(judging, (current) => {
            const next = new Set(current);
            next.delete(judgeThreadId);
            return next;
          }),
        ),
        Effect.ignore({ log: true }),
      ),
  );

  const judgePass = Effect.fn("BoardLinkService.judgePass")(function* (file: BoardFile) {
    const judgeSince = activeJudgeSince(file);
    if (judgeSince === undefined) return;
    const now = yield* stamp;
    const environmentId = yield* environment.getEnvironmentId;
    const cards = liveCards(file).filter((card) => card.environmentId === environmentId);
    const ids = cards.flatMap((card) => {
      const run = latestRun(card);
      return run === null ? [] : [ThreadId.make(run.threadId)];
    });
    if (ids.length === 0) return;
    const snapshot = yield* threads.getShellSnapshot({ threadIds: ids });
    const states = new Map(
      [...snapshot.threads, ...snapshot.archivedThreads].map((shell) => [
        shell.id as string,
        BoardService.toThreadState(shell),
      ]),
    );
    for (const card of cards) {
      const run = latestRun(card);
      const state = run === null ? undefined : states.get(run.threadId);
      const key = judgedTurn(card, state, judgeSince);
      if (run === null || state?.runId == null || key === null) continue;
      const current = card.judge;
      if (current?.tripped !== undefined) continue;
      if (current?.key === key && current.verdict !== undefined) continue;
      const inFlight = yield* Ref.get(judging);
      if (current?.key === key && current.judgeThreadId !== undefined) {
        if (inFlight.has(current.judgeThreadId)) continue;
        if (Date.parse(now) - Date.parse(current.startedAt ?? now) > STALE_JUDGE_MS)
          yield* recordOutage(
            card.id,
            key,
            current.judgeThreadId,
            "The goal judge was interrupted",
          );
        continue;
      }
      if (inFlight.size >= MAX_JUDGES) return;
      const judgeThreadId = `thread:lazos-judge:${yield* randomUuidV4}`;
      let launch = false;
      yield* updateCard(card.id, (latest) => {
        if (latest.judge?.tripped !== undefined || latest.judge?.judgeThreadId !== undefined)
          return null;
        const next = claimJudge(latest, key, judgeThreadId, now);
        launch = next.judge?.judgeThreadId === judgeThreadId;
        return next;
      });
      if (!launch) continue;
      yield* Ref.update(judging, (set) => new Set([...set, judgeThreadId]));
      yield* Effect.forkDetach(judge(card, run, state.runId, key, judgeThreadId));
    }
  });

  const tick = Effect.gen(function* () {
    yield* reconcile;
    const file = yield* board.read;
    yield* donePass(file);
    // Paused, nothing is judged or sent on; the Board moves finished turns on as it would unjudged.
    if (yield* control.paused) return;
    yield* judgePass(file);
  });

  const start: BoardLinkService["Service"]["start"] = () =>
    forkParked(
      Effect.forever(
        tick.pipe(
          Effect.catchCause((cause) => Effect.logWarning("the LazOS Board pass failed", { cause })),
          Effect.andThen(Effect.sleep(TICK)),
        ),
      ),
    );

  return BoardLinkService.of({ start });
});

export const layer = Layer.effect(BoardLinkService, make);
