import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { msg } from "gt-react";

import { useThreadShells } from "~/state/entities";
import {
  type BoardCard,
  type BoardRun,
  type BoardRunRole,
  latestRun,
  requestStep,
  roleColumn,
  threadState,
} from "./boardModel";
import { useBoard } from "./useBoard";

const threadKey = (environmentId: string, threadId: string) => `${environmentId}\n${threadId}`;

export const ROLE_LABEL = {
  investigate: msg("Investigation"),
  build: msg("Build"),
  review: msg("Review"),
  qa: msg("QA"),
} as const satisfies Record<BoardRunRole, unknown>;

/**
 * The Board page's view of the board file. The primary server runs the pipeline (moving cards,
 * starting steps), so it keeps working with no window open; this only shows and edits cards.
 */
export function useBoardPipeline() {
  const board = useBoard();
  const threads = useThreadShells();

  const threadsByKey = new Map<string, EnvironmentThreadShell>();
  for (const thread of threads)
    threadsByKey.set(threadKey(thread.environmentId, thread.id), thread);
  const runThread = (run: BoardRun) => threadsByKey.get(threadKey(run.environmentId, run.threadId));
  const threadFor = (card: BoardCard) => {
    const run = latestRun(card);
    return run ? runThread(run) : undefined;
  };

  // Until the server stamps the board, nothing starts: old cards must not launch agents.
  const pipelineSince =
    board.load.state === "ready" ? (board.load.board.pipelineSince ?? "￿") : "￿";

  /** Asks the server to run `role` again in a new thread; it starts within a few seconds. */
  const runStep = (card: BoardCard, role: BoardRunRole) => {
    const now = new Date().toISOString();
    return board.update((current) => {
      const latest = current.cards[card.id];
      if (!latest) return current;
      return {
        ...current,
        cards: { ...current.cards, [card.id]: requestStep(latest, roleColumn(role), now) },
      };
    });
  };

  return {
    ...board,
    threadFor,
    runThread,
    stateFor: (card: BoardCard) => threadState(threadFor(card)),
    runState: (run: BoardRun) => threadState(runThread(run)),
    pipelineSince,
    runStep,
  };
}
