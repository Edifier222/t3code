import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenWorkspaceDetail } from "../layout/useOpenWorkspaceDetail";
import { lazosChief, NOT_PERMITTED, useLazosServer } from "./lazosState";

/**
 * Opens the pinned chief of staff chat on the LazOS machine in the thread view, which makes it
 * the first time; `fresh` starts a new one and unpins the old. It is an ordinary T3 thread, so
 * the phone's chat works there as is.
 */
export function useOpenLazosChiefChat() {
  const gt = useGT();
  const server = useLazosServer();
  const openDetail = useOpenWorkspaceDetail();
  const openCommand = useAtomCommand(lazosChief.openChat, { reportFailure: false });
  const permitted = useAtomValue(
    server?.connected === true
      ? lazosChief.openChat.permissionAtom(server.environmentId)
      : NOT_PERMITTED,
  );
  const [opening, setOpening] = useState(false);
  const open = async (fresh = false) => {
    if (server === null || !server.connected) return;
    setOpening(true);
    const result = await openCommand({
      environmentId: server.environmentId,
      input: fresh ? { fresh: true } : {},
    });
    setOpening(false);
    if (result._tag !== "Success") {
      const failure = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`Couldn't open the chief of staff chat.`,
        failure instanceof Error ? failure.message : undefined,
      );
      return;
    }
    openDetail({
      name: "Thread",
      params: {
        environmentId: server.environmentId,
        threadId: ThreadId.make(result.value.threadId),
      },
    });
  };
  return { open, opening, available: server?.connected === true && permitted };
}
