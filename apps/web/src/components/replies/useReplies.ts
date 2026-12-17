import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import { executeAtomQuery, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import {
  sendingReady as sourceSendingReady,
  sourceSetUp,
  LAZOS_CONFIG_FILE_NAME,
  parseLazosConfig,
  parseRepliesFile,
  type RepliesFile,
  type Reply,
  type ReplyPolishRequest,
  type ReplyResolution,
  type ReplySource,
  serializeRepliesFile,
} from "@t3tools/shared/replies";
import { Atom } from "effect/reactivity";
import { useEffect, useRef, useState } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { lazosReplies } from "~/state/lazosReplies";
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

export async function readText(
  environmentId: EnvironmentId,
  root: string,
  fileName: string,
): Promise<string | null | "failed"> {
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
  if (result.value.exists === false) return "";
  if (result.value.truncated) return null;
  return result.value.contents;
}

interface Loaded {
  readonly key: string;
  readonly file: RepliesFile | null;
  readonly text: string;
  readonly sendingReady: SendingReady;
  readonly setUp: SendingReady;
}

/** Whether each source's sending is set up and enabled. */
export type SendingReady = Readonly<Record<ReplySource, boolean>>;
const NOT_READY: SendingReady = { gmail: false, slack: false };
/** Unknown until the config is read: the server still refuses a send with no source. */
const SET_UP_UNKNOWN: SendingReady = { gmail: true, slack: true };

export interface ResolveOutcome {
  readonly saved: boolean;
  /** Why the server left a reply as it was, one line each. */
  readonly refused: ReadonlyArray<string>;
}

const NOT_PERMITTED = Atom.make(false).pipe(Atom.withLabel("web-replies-resolve:none"));

/**
 * Replies live as one JSON file on the primary machine (`<base>/lazos/replies.json`), which agents
 * fill through the server's replies tools. The page polls it, with the LazOS config beside it, and
 * records the user's decisions through the server, which also writes the file as it sends.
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
  const resolveCommand = useAtomCommand(lazosReplies.resolve, { reportFailure: false });
  const polishCommand = useAtomCommand(lazosReplies.polish, { reportFailure: false });
  const canResolve = useAtomValue(
    environmentId === null ? NOT_PERMITTED : lazosReplies.resolve.permissionAtom(environmentId),
  );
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
      const [contents, config] = await Promise.all([
        readText(environmentId, root, fileName),
        readText(environmentId, root, LAZOS_CONFIG_FILE_NAME),
      ]);
      if (cancelled || contents === "failed") return;
      const file = contents === null ? null : parseRepliesFile(contents);
      const lazos = typeof config === "string" ? parseLazosConfig(config) : null;
      const gmail = sourceSendingReady(lazos, "gmail");
      const slack = sourceSendingReady(lazos, "slack");
      const setUp =
        config === "failed"
          ? SET_UP_UNKNOWN
          : { gmail: sourceSetUp(lazos, "gmail"), slack: sourceSetUp(lazos, "slack") };
      // An unchanged file keeps the same object, so the page does not re-render.
      const text = file === null ? "" : serializeRepliesFile(file);
      setLoaded((current) =>
        current?.key === readKey &&
        current.text === text &&
        current.sendingReady.gmail === gmail &&
        current.sendingReady.slack === slack &&
        current.setUp.gmail === setUp.gmail &&
        current.setUp.slack === setUp.slack
          ? current
          : { key: readKey, file, text, sendingReady: { gmail, slack }, setUp },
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

  const showReplies = (replies: ReadonlyArray<Reply>) =>
    setLoaded((current) => {
      if (current?.key !== key || current.file === null) return current;
      const file = {
        ...current.file,
        replies: {
          ...current.file.replies,
          ...Object.fromEntries(replies.map((reply) => [reply.id, reply])),
        },
      };
      return { ...current, file, text: serializeRepliesFile(file) };
    });

  /** Applies the same decision to each reply on the server, then shows its answer at once. */
  const resolve = (
    ids: ReadonlyArray<string>,
    resolution: ReplyResolution,
  ): Promise<ResolveOutcome> => {
    if (environmentId === null || key === null)
      return Promise.resolve({ saved: false, refused: [] });
    const run = queue.current.then(async () => {
      const result = await resolveCommand({ environmentId, input: { ids, resolution } });
      if (result._tag !== "Success") return { saved: false, refused: [] };
      const { replies, refused } = result.value;
      showReplies(replies);
      return { saved: true, refused };
    });
    queue.current = run.catch(() => undefined);
    return run;
  };

  /**
   * Starts a Polish or Revise on the server. The new draft lands in the file when the agent is
   * done, and the next poll shows it. Returns why it didn't start, or `null`.
   */
  const polish = (id: string, request: ReplyPolishRequest): Promise<string | null> => {
    if (environmentId === null || key === null) return Promise.resolve("");
    const run = queue.current.then(async () => {
      const result = await polishCommand({ environmentId, input: { id, request } });
      if (result._tag !== "Success") {
        const failure = squashAtomCommandFailure(result);
        return failure instanceof Error ? failure.message : "";
      }
      showReplies([result.value]);
      return null;
    });
    queue.current = run.catch(() => undefined);
    return run;
  };

  const sendingReady = loaded?.key === key ? loaded.sendingReady : NOT_READY;
  /** Whether each source was set up at all: with none, Send only keeps the draft. */
  const setUp = loaded?.key === key ? loaded.setUp : SET_UP_UNKNOWN;
  return { load, resolve, polish, canResolve, sendingReady, setUp };
}
