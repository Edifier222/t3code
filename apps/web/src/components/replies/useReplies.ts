import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  emptyReplies,
  parseRepliesFile,
  type RepliesFile,
  type ReplyResolution,
  resolveReply,
  serializeRepliesFile,
} from "@t3tools/shared/replies";
import { useEffect, useRef, useState } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";

const REFRESH_MS = 10_000;
/** A hidden window still checks, just less often. */
const HIDDEN_REFRESH_MS = 60_000;

export type RepliesLoad =
  | { readonly state: "loading" }
  | { readonly state: "unavailable" }
  | { readonly state: "unreadable"; readonly path: string }
  | { readonly state: "ready"; readonly file: RepliesFile; readonly path: string };

async function readReplies(
  environmentId: EnvironmentId,
  root: string,
  fileName: string,
): Promise<RepliesFile | null | "failed"> {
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
  if (result.value.exists === false) return emptyReplies();
  if (result.value.truncated) return null;
  return parseRepliesFile(result.value.contents);
}

interface Loaded {
  readonly key: string;
  readonly file: RepliesFile | null;
  readonly text: string;
}

/**
 * Replies live as one JSON file on the primary machine (`<base>/lazos/replies.json`), which agents
 * fill through the server's replies tools. The page reads it and records the user's decisions.
 */
export function useReplies() {
  const environmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId);
  const connected =
    availableScratchWorkspaceRoot(environment?.connection.phase, environment?.serverConfig) !==
    null;
  const repliesPath = connected ? (environment?.serverConfig?.repliesPath ?? null) : null;
  const root = repliesPath === null ? null : repliesPath.replace(/[\\/][^\\/]+$/, "");
  const fileName = repliesPath === null ? "" : repliesPath.slice((root?.length ?? 0) + 1);
  const key = environmentId !== null && root !== null ? `${environmentId}\n${root}` : null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const writeFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- agents and other devices change the file outside this client, so it is polled.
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
      const file = await readReplies(environmentId, root, fileName);
      if (cancelled || file === "failed") return;
      // An unchanged file keeps the same object, so the page does not re-render.
      const text = file === null ? "" : serializeRepliesFile(file);
      setLoaded((current) =>
        current?.key === readKey && current.text === text ? current : { key: readKey, file, text },
      );
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [environmentId, root, fileName]);

  const path = repliesPath ?? "";
  const load: RepliesLoad =
    key === null
      ? { state: environment === null ? "loading" : "unavailable" }
      : loaded === null || loaded.key !== key
        ? { state: "loading" }
        : loaded.file === null
          ? { state: "unreadable", path }
          : { state: "ready", file: loaded.file, path };

  /** Applies the same decision to each reply, on top of the file as it is on disk now. */
  const resolve = (ids: ReadonlyArray<string>, resolution: ReplyResolution): Promise<boolean> => {
    if (environmentId === null || root === null || key === null) return Promise.resolve(false);
    const run = queue.current.then(async () => {
      const onDisk = await readReplies(environmentId, root, fileName);
      if (onDisk === null || onDisk === "failed") return false;
      const now = new Date().toISOString();
      const replies = { ...onDisk.replies };
      for (const id of ids) {
        const reply = replies[id];
        const next = reply === undefined ? null : resolveReply(reply, resolution, now);
        if (next !== null && typeof next !== "string") replies[id] = next;
      }
      const next = { ...onDisk, replies };
      const text = serializeRepliesFile(next);
      setLoaded({ key, file: next, text });
      const result = await writeFile({
        environmentId,
        input: { cwd: root, relativePath: fileName, contents: text },
      });
      return result._tag === "Success";
    });
    queue.current = run.catch(() => false);
    return run;
  };

  return { load, resolve };
}
