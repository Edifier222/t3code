import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  BOARD_FILE_NAME,
  type BoardFile,
  emptyBoard,
  mergeBoards,
  parseBoardFile,
  serializeBoardFile,
} from "./boardModel";

const REFRESH_MS = 5_000;
/** A hidden window still checks, just less often. */
const HIDDEN_REFRESH_MS = 30_000;

export type BoardLoad =
  | { readonly state: "loading" }
  | { readonly state: "unavailable" }
  | { readonly state: "unreadable"; readonly path: string }
  | { readonly state: "ready"; readonly board: BoardFile; readonly path: string };

async function readBoard(
  environmentId: EnvironmentId,
  root: string,
  fileName: string,
): Promise<BoardFile | null | "failed"> {
  const result = await executeAtomQuery(
    appAtomRegistry,
    projectEnvironment.readFile({
      environmentId,
      input: { cwd: root, relativePath: fileName, allowMissing: true },
    }),
    // The query keeps its last answer for a while; every poll and pre-write read needs the disk.
    { refresh: true, reportDefect: false, reportFailure: false },
  );
  if (result._tag !== "Success") return "failed";
  if (result.value.exists === false) return emptyBoard();
  if (result.value.truncated) return null;
  return parseBoardFile(result.value.contents);
}

/** Older servers do not send the path; theirs sits next to the scratch folder. */
export function boardFilePath(
  scratchRoot: string | null,
  serverBoardPath: string | null | undefined,
): string | null {
  if (scratchRoot === null) return null;
  return (
    serverBoardPath ?? `${scratchRoot.replace(/[\\/][^\\/]+[\\/]?$/, "")}/kanban/${BOARD_FILE_NAME}`
  );
}

interface Loaded {
  readonly key: string;
  readonly board: BoardFile | null;
  readonly text: string;
}

/**
 * The board lives as one JSON file on the primary machine (`~/.t3/kanban/board.json`), where that
 * server runs its agent pipeline. This hook only shows and edits cards.
 */
export function useBoard() {
  const environmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId);
  const scratchRoot = availableScratchWorkspaceRoot(
    environment?.connection.phase,
    environment?.serverConfig,
  );
  const boardPath = boardFilePath(scratchRoot, environment?.serverConfig?.boardPath);
  const root = boardPath === null ? null : boardPath.replace(/[\\/][^\\/]+$/, "");
  const fileName = boardPath === null ? BOARD_FILE_NAME : boardPath.slice((root?.length ?? 0) + 1);
  const key = environmentId !== null && root !== null ? `${environmentId}\n${root}` : null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const writeFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the file also changes outside this client (the server pipeline, agents, other devices), so it is polled.
  useEffect(() => {
    if (environmentId === null || root === null) return;
    const readKey = `${environmentId}\n${root}`;
    let cancelled = false;
    let lastRead = 0;
    const refresh = async () => {
      const hidden = document.visibilityState === "hidden";
      if (hidden && Date.now() - lastRead < HIDDEN_REFRESH_MS) return;
      lastRead = Date.now();
      await queue.current;
      const board = await readBoard(environmentId, root, fileName);
      if (cancelled || board === "failed") return;
      // An unchanged file keeps the same object, so the board does not re-render.
      const text = board === null ? "" : serializeBoardFile(board);
      setLoaded((current) =>
        current?.key === readKey && current.text === text ? current : { key: readKey, board, text },
      );
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [environmentId, root, fileName]);

  const path = boardPath ?? "";
  const load: BoardLoad =
    key === null
      ? { state: environment === null ? "loading" : "unavailable" }
      : loaded === null || loaded.key !== key
        ? { state: "loading" }
        : loaded.board === null
          ? { state: "unreadable", path }
          : { state: "ready", board: loaded.board, path };

  /** The latest file merged with what this client holds, without writing anything. */
  const read = async (): Promise<BoardFile | null> => {
    if (environmentId === null || root === null) return null;
    await queue.current;
    const onDisk = await readBoard(environmentId, root, fileName);
    if (onDisk === null || onDisk === "failed") return null;
    const local = load.state === "ready" ? load.board : null;
    return local ? mergeBoards(onDisk, local) : onDisk;
  };

  /** Applies `change` on top of the latest file, so edits made elsewhere are kept. */
  const update = (change: (board: BoardFile) => BoardFile): Promise<boolean> => {
    if (environmentId === null || root === null || key === null) return Promise.resolve(false);
    const local = load.state === "ready" ? load.board : null;
    const run = queue.current.then(async () => {
      const onDisk = await readBoard(environmentId, root, fileName);
      if (onDisk === null || onDisk === "failed") return false;
      const next = change(local ? mergeBoards(onDisk, local) : onDisk);
      setLoaded({ key, board: next, text: serializeBoardFile(next) });
      const result = await writeFile({
        environmentId,
        input: { cwd: root, relativePath: fileName, contents: serializeBoardFile(next) },
      });
      return result._tag === "Success";
    });
    queue.current = run.catch(() => false);
    return run;
  };

  return { load, update, read, environmentId };
}
