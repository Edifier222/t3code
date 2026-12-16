import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  BOARD_FILE_PATH,
  type BoardFile,
  emptyBoard,
  mergeBoards,
  parseBoardFile,
  serializeBoardFile,
} from "./boardModel";

const REFRESH_MS = 5_000;

export type BoardLoad =
  | { readonly state: "loading" }
  | { readonly state: "unavailable" }
  | { readonly state: "unreadable"; readonly path: string }
  | { readonly state: "ready"; readonly board: BoardFile; readonly path: string };

async function readBoard(
  environmentId: EnvironmentId,
  root: string,
): Promise<BoardFile | null | "failed"> {
  const result = await executeAtomQuery(
    appAtomRegistry,
    projectEnvironment.readFile({
      environmentId,
      input: { cwd: root, relativePath: BOARD_FILE_PATH, allowMissing: true },
    }),
    { reportDefect: false, reportFailure: false },
  );
  if (result._tag !== "Success") return "failed";
  if (result.value.exists === false) return emptyBoard();
  if (result.value.truncated) return null;
  return parseBoardFile(result.value.contents);
}

interface Loaded {
  readonly key: string;
  readonly board: BoardFile | null;
}

/**
 * The board lives as one JSON file in the primary machine's T3 folder (`~/.t3/kanban`), next to
 * the scratch folder. Not inside it: storage cleanup may delete scratch folders no thread uses.
 */
export function useBoard() {
  const environmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId);
  const scratchRoot = availableScratchWorkspaceRoot(
    environment?.connection.phase,
    environment?.serverConfig,
  );
  const root = scratchRoot === null ? null : scratchRoot.replace(/[\\/][^\\/]+[\\/]?$/, "");
  const key = environmentId !== null && root !== null ? `${environmentId}\n${root}` : null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const writeFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the file also changes outside this client (the /kanban skill, other devices), so it is polled.
  useEffect(() => {
    if (environmentId === null || root === null) return;
    const readKey = `${environmentId}\n${root}`;
    let cancelled = false;
    const refresh = async () => {
      if (document.visibilityState === "hidden") return;
      await queue.current;
      const board = await readBoard(environmentId, root);
      if (!cancelled && board !== "failed") setLoaded({ key: readKey, board });
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [environmentId, root]);

  const path = root === null ? "" : `${root}/${BOARD_FILE_PATH}`;
  const load: BoardLoad =
    key === null
      ? { state: environment === null ? "loading" : "unavailable" }
      : loaded === null || loaded.key !== key
        ? { state: "loading" }
        : loaded.board === null
          ? { state: "unreadable", path }
          : { state: "ready", board: loaded.board, path };

  /** Applies `change` on top of the latest file, so edits made elsewhere are kept. */
  const update = (change: (board: BoardFile) => BoardFile): Promise<boolean> => {
    if (environmentId === null || root === null || key === null) return Promise.resolve(false);
    const local = load.state === "ready" ? load.board : null;
    const run = queue.current.then(async () => {
      const onDisk = await readBoard(environmentId, root);
      if (onDisk === null || onDisk === "failed") return false;
      const next = change(local ? mergeBoards(onDisk, local) : onDisk);
      setLoaded({ key, board: next });
      const result = await writeFile({
        environmentId,
        input: { cwd: root, relativePath: BOARD_FILE_PATH, contents: serializeBoardFile(next) },
      });
      return result._tag === "Success";
    });
    queue.current = run.catch(() => false);
    return run;
  };

  return { load, update, environmentId };
}
