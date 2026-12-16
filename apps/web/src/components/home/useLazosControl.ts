import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { LazosControlInput, LazosControlResult } from "@t3tools/contracts";
import { GATES_FILE_NAME, PAUSED_FILE_NAME, pausedSince } from "@t3tools/shared/lazosControl";
import { Atom } from "effect/reactivity";

import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { lazosReplies } from "~/state/lazosReplies";
import { useAtomCommand } from "~/state/use-atom-command";
import { refreshPolledFile, usePolledFile } from "./polledFile";

const NOT_PERMITTED = Atom.make(false).pipe(Atom.withLabel("web-lazos-control:none"));

export type ControlOutcome =
  | { readonly ok: true; readonly value: LazosControlResult }
  | { readonly ok: false; readonly error: string };

/**
 * Gates, Pause all agents and backups go through the server, which owns those files and the
 * agents' rules. After a change, the files it touched are read again at once.
 */
export function useLazosControl() {
  const environmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId);
  const repliesPath = environment?.serverConfig?.repliesPath ?? null;
  const lazosPath = (fileName: string) =>
    repliesPath === null ? null : repliesPath.replace(/[^\\/]+$/, fileName);
  const pausedPath = lazosPath(PAUSED_FILE_NAME);
  const gatesPath = lazosPath(GATES_FILE_NAME);
  const pausedText = usePolledFile(environmentId, pausedPath);
  const command = useAtomCommand(lazosReplies.control, { reportFailure: false });
  const canControl = useAtomValue(
    environmentId === null ? NOT_PERMITTED : lazosReplies.control.permissionAtom(environmentId),
  );

  const run = async (
    input: LazosControlInput,
    refresh: ReadonlyArray<string | null>,
  ): Promise<ControlOutcome> => {
    if (environmentId === null) return { ok: false, error: "" };
    const result = await command({ environmentId, input });
    if (result._tag !== "Success") {
      const failure = squashAtomCommandFailure(result);
      return { ok: false, error: failure instanceof Error ? failure.message : "" };
    }
    await Promise.all(
      refresh.flatMap((path) => (path === null ? [] : [refreshPolledFile(environmentId, path)])),
    );
    return { ok: true, value: result.value };
  };

  return {
    available: repliesPath !== null && canControl,
    gatesPath,
    /** When the person paused all agents, or `null`; `undefined` until the first read. */
    pausedSince: pausedText === undefined ? undefined : pausedSince(pausedText),
    setPaused: (paused: boolean) => run({ action: "setPaused", paused }, [pausedPath]),
    run,
  };
}
