import { useAtomValue } from "@effect/atom-react";
import { type HomeSources, needsYouItems } from "@t3tools/client-runtime/lazos-home";
import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import { createLazosAskAtoms } from "@t3tools/client-runtime/state/lazosAsk";
import { createLazosBrainAtoms } from "@t3tools/client-runtime/state/lazosBrain";
import { createLazosChiefAtoms } from "@t3tools/client-runtime/state/lazosChief";
import { createLazosProjectsAtoms } from "@t3tools/client-runtime/state/lazosProjects";
import { createLazosRecordAtoms } from "@t3tools/client-runtime/state/lazosRecord";
import { createLazosRepliesAtoms } from "@t3tools/client-runtime/state/lazosReplies";
import { createLazosTodayAtoms } from "@t3tools/client-runtime/state/lazosToday";
import type { EnvironmentId, ServerConfig } from "@t3tools/contracts";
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
import { Atom } from "effect/reactivity";
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { connectionAtomRuntime } from "../../connection/runtime";
import { useNowMinuteMs } from "../../lib/clock";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironments } from "../../state/environments";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";

export const lazosReplies = createLazosRepliesAtoms(connectionAtomRuntime);
export const lazosToday = createLazosTodayAtoms(connectionAtomRuntime);
export const lazosBrain = createLazosBrainAtoms(connectionAtomRuntime);
export const lazosAsk = createLazosAskAtoms(connectionAtomRuntime);
export const lazosProjects = createLazosProjectsAtoms(connectionAtomRuntime);
export const lazosRecord = createLazosRecordAtoms(connectionAtomRuntime);
export const lazosChief = createLazosChiefAtoms(connectionAtomRuntime);

export const NOT_PERMITTED = Atom.make(false).pipe(Atom.withLabel("mobile-lazos:not-permitted"));

export interface LazosServer {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
  readonly config: ServerConfig;
  /** `<lazosDir>/<fileName>`: the ledgers sit next to `replies.json`. */
  readonly path: (fileName: string) => string;
  readonly repliesPath: string;
  readonly scratchRoot: string | null;
}

/**
 * The environment running LazOS: the first one whose server reports a LazOS folder. A phone
 * usually connects to one Mac, so there is nothing to pick.
 */
export function useLazosServer(): LazosServer | null {
  const configs = useAtomValue(environmentServerConfigsAtom);
  const { environments } = useEnvironments();
  for (const environment of environments) {
    const config = configs.get(environment.environmentId);
    const repliesPath = config?.repliesPath;
    if (config === undefined || repliesPath === undefined) continue;
    const scratchRoot = availableScratchWorkspaceRoot(environment.connection.phase, config);
    return {
      environmentId: environment.environmentId,
      label: environment.label,
      connected: scratchRoot !== null,
      config,
      repliesPath,
      scratchRoot,
      path: (fileName) => repliesPath.replace(/[^\\/]+$/, fileName),
    };
  }
  return null;
}

const REFRESH_MS = 15_000;
/** In the background the poll goes on, less often, so alerts still find new items. */
const BACKGROUND_REFRESH_MS = 60_000;

/** `undefined` until the first read; `null` when the file is too large to read whole. */
type Snapshot = string | null | undefined;

export async function readLazosText(
  environmentId: EnvironmentId,
  path: string,
): Promise<string | null | "failed"> {
  const root = path.replace(/[\\/][^\\/]+$/, "");
  const result = await executeAtomQuery(
    appAtomRegistry,
    projectEnvironment.readFile({
      environmentId,
      input: { cwd: root, relativePath: path.slice(root.length + 1), allowMissing: true },
    }),
    { refresh: true, reportDefect: false, reportFailure: false },
  );
  if (result._tag !== "Success") return "failed";
  if (result.value.exists === false) return "";
  if (result.value.truncated) return null;
  return result.value.contents;
}

interface Store {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => Snapshot;
  readonly refresh: () => Promise<void>;
}

const stores = new Map<string, Store>();

/** One poll per file however many screens read it; it pauses while the app is in the background. */
function storeFor(environmentId: EnvironmentId, path: string): Store {
  const key = `${environmentId}\n${path}`;
  const existing = stores.get(key);
  if (existing !== undefined) return existing;
  const listeners = new Set<() => void>();
  let snapshot: Snapshot = undefined;
  let timer: ReturnType<typeof setInterval> | null = null;
  let lastRead = 0;
  const refresh = async () => {
    if (AppState.currentState === "background" && Date.now() - lastRead < BACKGROUND_REFRESH_MS)
      return;
    lastRead = Date.now();
    const contents = await readLazosText(environmentId, path);
    // A failed read keeps the last good copy.
    if (contents === "failed" || contents === snapshot) return;
    snapshot = contents;
    for (const listener of listeners) listener();
  };
  const store: Store = {
    subscribe: (listener) => {
      listeners.add(listener);
      if (timer === null) {
        void refresh();
        timer = setInterval(() => void refresh(), REFRESH_MS);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && timer !== null) {
          clearInterval(timer);
          timer = null;
        }
      };
    },
    getSnapshot: () => snapshot,
    refresh: () => {
      lastRead = 0;
      return refresh();
    },
  };
  stores.set(key, store);
  return store;
}

const NO_FILE: Store = {
  subscribe: () => () => undefined,
  getSnapshot: () => undefined,
  refresh: () => Promise.resolve(),
};

export function refreshLazosFile(environmentId: EnvironmentId, path: string): Promise<void> {
  return stores.get(`${environmentId}\n${path}`)?.refresh() ?? Promise.resolve();
}

export function useLazosFile(environmentId: EnvironmentId | null, path: string | null): Snapshot {
  const store = environmentId === null || path === null ? NO_FILE : storeFor(environmentId, path);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

const BOARD_FILE_NAME = "board.json";

/** The Board file: the server's configured path, or `kanban/board.json` beside the scratch root. */
function boardPath(server: LazosServer): string | null {
  if (server.scratchRoot === null) return null;
  return (
    server.config.boardPath ??
    `${server.scratchRoot.replace(/[\\/][^\\/]+[\\/]?$/, "")}/kanban/${BOARD_FILE_NAME}`
  );
}

const doneKeysAtom = Atom.make<ReadonlyArray<string>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-lazos:done-keys"),
);

/** What Home reads on the phone, from the same files and RPCs as the web Home. */
export function useLazosHome() {
  const server = useLazosServer();
  const connected = server?.connected === true;
  const environmentId = connected ? server.environmentId : null;
  const file = (fileName: string) => (server === null ? null : server.path(fileName));
  const repliesText = useLazosFile(environmentId, server?.repliesPath ?? null);
  const runsText = useLazosFile(environmentId, file(RUNS_FILE_NAME));
  const gatesText = useLazosFile(environmentId, file(GATES_FILE_NAME));
  const approvalsText = useLazosFile(environmentId, file(APPROVALS_FILE_NAME));
  const launchesText = useLazosFile(environmentId, file(LAUNCHES_FILE_NAME));
  const webCheckText = useLazosFile(environmentId, file(WEB_CHECK_FILE_NAME));
  const boardText = useLazosFile(environmentId, server === null ? null : boardPath(server));
  const threads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const target = environmentId === null ? null : { environmentId, input: {} };
  const brainInbox = useEnvironmentQuery(target === null ? null : lazosBrain.inbox(target));
  const learning = useEnvironmentQuery(target === null ? null : lazosBrain.learning(target));
  const today = useEnvironmentQuery(target === null ? null : lazosToday.get(target));
  const ask = useEnvironmentQuery(target === null ? null : lazosAsk.get(target));
  const projects = useEnvironmentQuery(target === null ? null : lazosProjects.get(target));
  const now = new Date(useNowMinuteMs()).toISOString();
  const doneKeys = useAtomValue(doneKeysAtom);

  const sources: HomeSources = {
    now,
    threads,
    replies: typeof repliesText === "string" ? parseRepliesFile(repliesText) : null,
    board: typeof boardText === "string" ? parseBoardFile(boardText) : null,
    tasks: [],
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
  return {
    server,
    sources,
    needsYou: needsYouItems(sources, new Set(doneKeys)),
    markDone: (key: string) =>
      appAtomRegistry.set(doneKeysAtom, [...doneKeys.filter((entry) => entry !== key), key]),
    repliesUnreadable:
      repliesText === null || (typeof repliesText === "string" && sources.replies === null),
  };
}
