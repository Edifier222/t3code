import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useState } from "react";

import { usePrimaryEnvironmentId } from "~/state/environments";
import { lazosChief } from "~/state/lazosChief";
import { useAtomCommand } from "~/state/use-atom-command";
import { toastManager } from "../ui/toast";

const NOT_PERMITTED = Atom.make(false).pipe(Atom.withLabel("web-chief-chat:none"));

/**
 * Opens the pinned chief of staff chat on the primary machine, which makes it the first time;
 * `fresh` starts a new one and unpins the old. Not `available` to a client that may not open it.
 */
export function useOpenChiefChat() {
  const gt = useGT();
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const openCommand = useAtomCommand(lazosChief.openChat, { reportFailure: false });
  const permitted = useAtomValue(
    environmentId === null ? NOT_PERMITTED : lazosChief.openChat.permissionAtom(environmentId),
  );
  const [opening, setOpening] = useState(false);
  const open = async (fresh = false) => {
    if (environmentId === null) return;
    setOpening(true);
    const result = await openCommand({ environmentId, input: fresh ? { fresh: true } : {} });
    setOpening(false);
    if (result._tag !== "Success") {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Couldn't open the chief of staff chat.`,
        description: failure instanceof Error ? failure.message : undefined,
      });
      return;
    }
    await navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: ThreadId.make(result.value.threadId) },
    });
  };
  return { open, opening, available: environmentId !== null && permitted };
}
