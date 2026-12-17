import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenWorkspaceDetail } from "../layout/useOpenWorkspaceDetail";
import { lazosChief, useLazosServer } from "./lazosState";

/**
 * Opens the pinned chief of staff chat on the LazOS machine in the thread view, which makes it
 * the first time. It is an ordinary T3 thread, so the phone's chat works there as is.
 */
export function useOpenLazosChiefChat() {
  const gt = useGT();
  const server = useLazosServer();
  const openDetail = useOpenWorkspaceDetail();
  const openCommand = useAtomCommand(lazosChief.openChat, { reportFailure: false });
  const [opening, setOpening] = useState(false);
  const open = async () => {
    if (server === null || !server.connected) return;
    setOpening(true);
    const result = await openCommand({ environmentId: server.environmentId, input: {} });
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
  return { open, opening, available: server?.connected === true };
}
