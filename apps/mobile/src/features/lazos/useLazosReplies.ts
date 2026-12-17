import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  LAZOS_CONFIG_FILE_NAME,
  parseLazosConfig,
  parseRepliesFile,
  type Reply,
  type ReplyPolishRequest,
  type ReplyResolution,
  sendingReady,
  sourceSetUp,
} from "@t3tools/shared/replies";
import { useGT } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  lazosReplies,
  NOT_PERMITTED,
  refreshLazosFile,
  useLazosFile,
  useLazosServer,
} from "./lazosState";

/** Later today 4pm (only before 4pm), tomorrow 9am, and next Monday 9am, in local time. */
export function snoozeTimes(
  now: Date,
): ReadonlyArray<{ choice: "today" | "tomorrow" | "monday"; at: Date }> {
  const at = (daysAhead: number, hour: number) => {
    const date = new Date(now);
    date.setDate(date.getDate() + daysAhead);
    date.setHours(hour, 0, 0, 0);
    return date;
  };
  const today = at(0, 16);
  const daysToMonday = (8 - now.getDay()) % 7 || 7;
  return [
    ...(today > now ? [{ choice: "today" as const, at: today }] : []),
    { choice: "tomorrow" as const, at: at(1, 9) },
    { choice: "monday" as const, at: at(daysToMonday, 9) },
  ];
}

/**
 * Replies on the phone: the same `replies.json` the web page polls, and the same server commands
 * for every decision. Only the person's own tap approves a send.
 */
export function useLazosReplies() {
  const gt = useGT();
  const server = useLazosServer();
  const environmentId = server?.connected === true ? server.environmentId : null;
  const repliesPath = server?.repliesPath ?? null;
  const text = useLazosFile(environmentId, repliesPath);
  const configText = useLazosFile(
    environmentId,
    server === null ? null : server.path(LAZOS_CONFIG_FILE_NAME),
  );
  const file = typeof text === "string" ? parseRepliesFile(text) : null;
  const config = typeof configText === "string" ? parseLazosConfig(configText) : null;
  const resolveCommand = useAtomCommand(lazosReplies.resolve, { reportFailure: false });
  const polishCommand = useAtomCommand(lazosReplies.polish, { reportFailure: false });
  const canResolve = useAtomValue(
    environmentId === null ? NOT_PERMITTED : lazosReplies.resolve.permissionAtom(environmentId),
  );

  const refresh = () =>
    environmentId === null || repliesPath === null
      ? Promise.resolve()
      : refreshLazosFile(environmentId, repliesPath);

  /** Applies one decision on the server; says why when it saved nothing. */
  const resolve = async (ids: ReadonlyArray<string>, resolution: ReplyResolution) => {
    if (environmentId === null) return false;
    const result = await resolveCommand({ environmentId, input: { ids, resolution } });
    if (result._tag !== "Success") {
      Dialog.alert(gt`Couldn't save to Replies. Try again.`);
      return false;
    }
    await refresh();
    if (result.value.refused.length > 0) {
      Dialog.alert(gt`Replies didn't change that.`, result.value.refused.join("\n"));
      return false;
    }
    return true;
  };

  const polish = async (id: string, request: ReplyPolishRequest) => {
    if (environmentId === null) return false;
    const result = await polishCommand({ environmentId, input: { id, request } });
    if (result._tag !== "Success") {
      const failure = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`Couldn't polish the draft.`,
        failure instanceof Error ? failure.message : undefined,
      );
      return false;
    }
    await refresh();
    return true;
  };

  return {
    server,
    environmentId,
    state:
      server === null
        ? ("unavailable" as const)
        : text === undefined
          ? ("loading" as const)
          : file === null
            ? ("unreadable" as const)
            : ("ready" as const),
    file,
    canResolve,
    sendingReady: (reply: Reply) => sendingReady(config, reply.source),
    /** With no Gmail or Slack set up, Send only keeps the draft; unknown while loading. */
    canSend: (reply: Reply) => configText === undefined || sourceSetUp(config, reply.source),
    resolve,
    polish,
  };
}
