/**
 * LazOS's side of the Board. A card that reaches Done closes its linked To-do and drafts a "done"
 * message to whoever asked, which waits in Replies for the person. After each finished build,
 * review or QA turn a read-only goal judge says done, continue, needs you or blocked; the server
 * counts turns and trips a breaker that stops runaway loops until the person resets it.
 */
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  type ReplyStatus,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import {
  agentFor,
  type BoardCard,
  type BoardFile,
  type BoardRun,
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
  passWithoutJudge,
  readJudgeOutput,
  recordJudgeFailure,
  recordVerdict,
} from "@t3tools/shared/lazosBoardLink";
import { itemOf, todayStatus } from "@t3tools/shared/lazosToday";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";

import * as BoardService from "../board/BoardService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as AskService from "./AskService.ts";
import { buildContinueMessage, buildJudgeBrief } from "./boardJudgePrompts.ts";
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
/** A judge claimed in the file with no thread here (the server restarted) counts as failed. */
const STALE_JUDGE_MS = JUDGE_WAIT_MS + 60_000;
/** A "done" draft in these states is still the person's to send; another would repeat it. */
const UNSENT: ReadonlyArray<ReplyStatus> = ["open", "snoozed", "approved", "sending", "failed"];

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

  const stamp = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  /** Applies `change` to the card as it is now; `null` leaves the file alone. */
  const updateCard = (id: string, change: (card: BoardCard) => BoardCard | null) =>
    board.update((file) => {
      const card = file.cards[id];
      const next = card === undefined || card.deletedAt !== undefined ? null : change(card);
      return next === null ? file : { ...file, cards: { ...file.cards, [id]: next } };
    });

  /** Whether the card's last "done" draft still waits on the person. */
  const draftWaiting = Effect.fn("BoardLinkService.draftWaiting")(function* (card: BoardCard) {
    if (card.doneErrandId === undefined) return false;
    const errand = (yield* ask.read).errands[card.doneErrandId];
    if (errand === undefined || errand.closed !== undefined) return false;
    const reply = (yield* replies.read).replies[errand.replyId];
    return reply !== undefined && UNSENT.includes(reply.status);
  });

  /** Closes the To-do and drafts the message; returns what to record on the card. */
  const handleDone = Effect.fn("BoardLinkService.handleDone")(function* (
    card: BoardCard,
    todoId: string,
  ) {
    const now = yield* stamp;
    const item = itemOf(yield* today.read, todoId);
    if (item === undefined) return { doneNote: "The linked To-do no longer exists" };
    const status = todayStatus(item, now);
    if (status === "open" || status === "snoozed")
      yield* today
        .resolve({ action: "done", id: item.id })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("LazOS could not close a card's To-do", { cardId: card.id, cause }),
          ),
        );
    if (yield* draftWaiting(card)) return {};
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
   * A card in Done with a To-do is handled once; leaving Done re-arms it, so reaching Done again
   * closes the To-do again (after an undo) and drafts again unless the last draft still waits.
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
      const claimedAt = yield* stamp;
      let claimed = false;
      yield* updateCard(card.id, (latest) => {
        if (latest.column !== "done" || latest.todoClosedAt !== undefined) return null;
        claimed = true;
        const { doneNote: _note, ...rest } = latest;
        return { ...rest, todoClosedAt: claimedAt, updatedAt: claimedAt };
      });
      if (!claimed) continue;
      const result = yield* handleDone(card, todoId).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("LazOS could not finish a card's Done", {
            cardId: card.id,
            cause,
          }).pipe(Effect.as({ doneNote: "LazOS couldn't close the To-do or draft the message" })),
        ),
      );
      const now = yield* stamp;
      yield* updateCard(card.id, (latest) => ({ ...latest, ...result, updatedAt: now }));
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

  const release = (cardId: string, judgeThreadId: string) =>
    updateCard(cardId, (latest) => {
      if (latest.judge?.judgeThreadId !== judgeThreadId) return null;
      const { judgeThreadId: _t, startedAt: _s, ...rest } = latest.judge;
      return { ...latest, judge: rest };
    });

  /** One judge turn: launch, wait for its verdict, then record it (and send the step on). */
  const judge = Effect.fn("BoardLinkService.judge")(
    function* (card: BoardCard, run: BoardRun, runId: string, key: string, judgeThreadId: string) {
      const instanceId = yield* judgeInstance(card, run);
      if (instanceId === undefined) {
        const now = yield* stamp;
        yield* updateCard(card.id, (latest) =>
          latest.judge?.judgeThreadId === judgeThreadId
            ? passWithoutJudge(latest, key, "No Claude provider to judge with", now)
            : null,
        );
        return;
      }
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
      if (output === null) return yield* fail(card.id, key, judgeThreadId);
      if (output.verdict === "continue") {
        const current = (yield* board.read).cards[card.id];
        if (current?.judge?.judgeThreadId !== judgeThreadId) return;
        // The person wrote in the step thread meanwhile: their turn speaks for itself.
        const step = yield* threads.getThreadShell(ThreadId.make(run.threadId));
        // Paused meanwhile, or the person wrote in the step thread: the verdict is dropped, and a
        // later pass judges whatever turn is there then.
        if (step?.latestRunId !== runId || (yield* control.paused))
          return yield* release(card.id, judgeThreadId);
        yield* threads.sendToThread({
          projectId: ProjectId.make(card.projectId),
          threadId: ThreadId.make(run.threadId),
          commandId: CommandId.make(`lazos:continue:${judgeThreadId}`),
          messageId: MessageId.make(`message:lazos-continue:${judgeThreadId}`),
          text: buildContinueMessage(output.reason),
          attachments: [],
          mode: "queue",
          createdBy: "system",
          creationSource: "server",
        });
      }
      const now = yield* stamp;
      yield* updateCard(
        card.id,
        (latest) => recordVerdict(latest, key, judgeThreadId, output, now)?.card ?? null,
      );
    },
    (effect, card, _run, _runId, key, judgeThreadId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("the Board's goal judge failed", { cardId: card.id, cause }).pipe(
            Effect.andThen(fail(card.id, key, judgeThreadId)),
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
    const now = yield* stamp;
    const judgeSince = file.judgeSince;
    if (judgeSince === undefined) {
      yield* board.update((current) =>
        current.judgeSince === undefined ? { ...current, judgeSince: now } : current,
      );
      return;
    }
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
          yield* fail(card.id, key, current.judgeThreadId);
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
    const file = yield* board.read;
    yield* donePass(file);
    // Paused, finished turns wait unjudged and nothing is sent on.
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
