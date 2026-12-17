import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import { parseBoardFile } from "@t3tools/shared/board";
import {
  APPROVALS_FILE_NAME,
  GATES_FILE_NAME,
  LAUNCHES_FILE_NAME,
  parseApprovalsFile,
  parseGatesFile,
  parseLaunchesFile,
  parseWebCheckFile,
  WEB_CHECK_FILE_NAME,
} from "@t3tools/shared/lazosControl";
import { parseRunsFile, RUNS_FILE_NAME } from "@t3tools/shared/lazosRuns";
import { pendingProposals } from "@t3tools/shared/lazosToday";
import { parseRepliesFile } from "@t3tools/shared/replies";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useThreadShells } from "~/state/entities";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { lazosBrain } from "~/state/lazosBrain";
import { lazosToday } from "~/state/lazosToday";
import { lazosAsk } from "~/state/lazosAsk";
import { lazosProjects } from "~/state/lazosProjects";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { boardFilePath } from "../board/useBoard";
import { type HomeSources, needsYouItems } from "@t3tools/client-runtime/lazos-home";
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
  const repliesPath = connected ? (environment?.serverConfig?.repliesPath ?? null) : null;
  // The ledgers and gates sit next to the replies file in the server's LazOS folder.
  const lazosPath = (fileName: string) =>
    repliesPath === null ? null : repliesPath.replace(/[^\\/]+$/, fileName);
  const runsText = usePolledFile(environmentId, lazosPath(RUNS_FILE_NAME));
  const gatesPath = lazosPath(GATES_FILE_NAME);
  const gatesText = usePolledFile(environmentId, gatesPath);
  const approvalsText = usePolledFile(environmentId, lazosPath(APPROVALS_FILE_NAME));
  const launchesText = usePolledFile(environmentId, lazosPath(LAUNCHES_FILE_NAME));
  const webCheckText = usePolledFile(environmentId, lazosPath(WEB_CHECK_FILE_NAME));
  const repliesText = usePolledFile(environmentId, repliesPath);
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
  const brainInbox = useEnvironmentQuery(
    connected && environmentId !== null ? lazosBrain.inbox({ environmentId, input: {} }) : null,
  );
  const learning = useEnvironmentQuery(
    connected && environmentId !== null ? lazosBrain.learning({ environmentId, input: {} }) : null,
  );
  const today = useEnvironmentQuery(
    connected && environmentId !== null ? lazosToday.get({ environmentId, input: {} }) : null,
  );
  const ask = useEnvironmentQuery(
    connected && environmentId !== null ? lazosAsk.get({ environmentId, input: {} }) : null,
  );
  const projects = useEnvironmentQuery(
    connected && environmentId !== null ? lazosProjects.get({ environmentId, input: {} }) : null,
  );
  const now = `${useNowMinute()}:00.000Z`;
  const [doneKeys, setDoneKeys] = useLocalStorage(DONE_KEY, NO_DONE, DoneKeys);

  const sources: HomeSources = {
    now,
    threads,
    replies: typeof repliesText === "string" ? parseRepliesFile(repliesText) : null,
    board: typeof boardText === "string" ? parseBoardFile(boardText) : null,
    tasks: tasksQuery.data?.tasks ?? [],
    runs: typeof runsText === "string" ? parseRunsFile(runsText) : null,
    gates: typeof gatesText === "string" ? parseGatesFile(gatesText) : null,
    approvals: typeof approvalsText === "string" ? parseApprovalsFile(approvalsText) : null,
    launches: typeof launchesText === "string" ? parseLaunchesFile(launchesText) : null,
    brainProposals: brainInbox.data?.proposals ?? null,
    learning: learning.data,
    todayProposals: today.data === null ? null : pendingProposals(today.data),
    ask: ask.data,
    projects: projects.data,
    webCheck: typeof webCheckText === "string" ? parseWebCheckFile(webCheckText) : null,
  };
  const done = new Set(doneKeys);
  const markDone = (key: string) =>
    setDoneKeys((current) => [...current.filter((entry) => entry !== key), key].slice(-DONE_LIMIT));

  return {
    environmentId,
    sources,
    gatesPath,
    needsYou: needsYouItems(sources, done),
    markDone,
    repliesUnreadable:
      repliesText === null || (typeof repliesText === "string" && sources.replies === null),
    boardUnreadable:
      boardText === null || (typeof boardText === "string" && sources.board === null),
    tasksError: tasksQuery.error,
  };
}
