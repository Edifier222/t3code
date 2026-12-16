import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import { parseBoardFile } from "@t3tools/shared/board";
import { parseRepliesFile } from "@t3tools/shared/replies";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useThreadShells } from "~/state/entities";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { boardFilePath } from "../board/useBoard";
import { type HomeSources, needsYouItems } from "./homeModel";
import { usePolledFile } from "./polledFile";

const DONE_KEY = "lazos:home:done";
const DoneKeys = Schema.Array(Schema.String);
const NO_DONE: ReadonlyArray<string> = [];
/** Old done keys are dropped once this many pile up; a key only matters while its item shows. */
const DONE_LIMIT = 200;

/**
 * What Home reads: the thread shells every client already holds, and the replies and Board files
 * on the primary machine. Scheduled tasks are a live subscription, so only Home asks for them.
 */
export function useHomeSources({ withTasks }: { readonly withTasks: boolean }) {
  const environmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId);
  const scratchRoot = availableScratchWorkspaceRoot(
    environment?.connection.phase,
    environment?.serverConfig,
  );
  const connected = scratchRoot !== null;
  const repliesText = usePolledFile(
    environmentId,
    connected ? (environment?.serverConfig?.repliesPath ?? null) : null,
  );
  const boardText = usePolledFile(
    environmentId,
    boardFilePath(scratchRoot, environment?.serverConfig?.boardPath),
  );
  const threads = useThreadShells();
  const tasksQuery = useEnvironmentQuery(
    withTasks && connected && environmentId !== null
      ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} })
      : null,
  );
  const now = `${useNowMinute()}:00.000Z`;
  const [doneKeys, setDoneKeys] = useLocalStorage(DONE_KEY, NO_DONE, DoneKeys);

  const sources: HomeSources = {
    now,
    threads,
    replies: typeof repliesText === "string" ? parseRepliesFile(repliesText) : null,
    board: typeof boardText === "string" ? parseBoardFile(boardText) : null,
    tasks: tasksQuery.data?.tasks ?? [],
  };
  const done = new Set(doneKeys);
  const markDone = (key: string) =>
    setDoneKeys((current) => [...current.filter((entry) => entry !== key), key].slice(-DONE_LIMIT));

  return {
    environmentId,
    sources,
    needsYou: needsYouItems(sources, done),
    markDone,
    repliesUnreadable:
      repliesText === null || (typeof repliesText === "string" && sources.replies === null),
    boardUnreadable:
      boardText === null || (typeof boardText === "string" && sources.board === null),
    tasksError: tasksQuery.error,
  };
}
