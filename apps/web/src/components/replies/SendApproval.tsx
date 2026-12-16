import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ThreadPendingApproval } from "@t3tools/client-runtime/state/thread-requests";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProviderApprovalDecision,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useEnvironmentScope } from "~/state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { ApprovalText } from "../chat/ApprovalText";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";

/**
 * The send thread's pending approval, answered here with the same command as the thread view.
 * Only a send thread whose shell says it is waiting subscribes to the thread's details.
 */
export function SendApproval({
  environmentId,
  threadId,
}: {
  environmentId: EnvironmentId;
  threadId: string;
}) {
  const thread = { environmentId, threadId: ThreadId.make(threadId) };
  const waiting = useAtomValue(
    environmentThreadShells.threadShellAtom(thread),
    (shell) => shell?.hasPendingApprovals === true,
  );
  return waiting ? <PendingSendApproval thread={thread} /> : null;
}

function PendingSendApproval({ thread }: { thread: ScopedThreadRef }) {
  const approval = useAtomValue(
    environmentThreadDetails.pendingRequestsAtom(thread),
    (requests) => requests?.approvals[0] ?? null,
  );
  return approval === null ? null : <ApprovalPrompt thread={thread} approval={approval} />;
}

function ApprovalPrompt({
  thread,
  approval,
}: {
  thread: ScopedThreadRef;
  approval: ThreadPendingApproval;
}) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = approval.responseCapability === "live";
  const disabled = !canOperate || !live || responding;

  const answer = async (decision: ProviderApprovalDecision) => {
    if (disabled) return;
    setResponding(true);
    setError(null);
    const result = await respond({
      environmentId: thread.environmentId,
      input: { threadId: thread.threadId, requestId: approval.requestId, decision },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error ? failure.message : gt`Failed to submit approval decision.`,
      );
    }
    setResponding(false);
  };

  return (
    <Alert variant="warning" size="compact">
      <AlertTitle>
        <T>Gmail needs your OK to send this</T>
      </AlertTitle>
      <AlertDescription>
        <ApprovalText text={approval.detail || approval.requestKind} />
        {!live ? (
          <span>
            <T>The send agent stopped. Open the thread to restart it.</T>
          </span>
        ) : null}
        <span className="flex flex-wrap gap-1">
          <Button size="xs" disabled={disabled} onClick={() => void answer("accept")}>
            <T context="verb, response to an approval request">Approve</T>
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={disabled}
            onClick={() => void answer("decline")}
          >
            <T context="verb, response to an approval request">Decline</T>
          </Button>
        </span>
        {error !== null ? <span role="alert">{error}</span> : null}
      </AlertDescription>
    </Alert>
  );
}
