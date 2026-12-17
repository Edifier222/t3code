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
import type { Reply } from "@t3tools/shared/replies";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { useEnvironmentScope } from "~/state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { ApprovalText } from "../chat/ApprovalText";
import {
  checkSendRequest,
  findApprovalToolCall,
  type SendRequestCheck,
} from "@t3tools/client-runtime/lazos-send-request";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";

/**
 * The send thread's pending approval, answered here with the same command as the thread view.
 * Only a send thread whose shell says it is waiting subscribes to the thread's details.
 */
export function SendApproval({
  environmentId,
  threadId,
  reply,
}: {
  environmentId: EnvironmentId;
  threadId: string;
  reply: Reply;
}) {
  const thread = { environmentId, threadId: ThreadId.make(threadId) };
  const waiting = useAtomValue(
    environmentThreadShells.threadShellAtom(thread),
    (shell) => shell?.hasPendingApprovals === true,
  );
  return waiting ? <PendingSendApproval thread={thread} reply={reply} /> : null;
}

function PendingSendApproval({ thread, reply }: { thread: ScopedThreadRef; reply: Reply }) {
  const approval = useAtomValue(
    environmentThreadDetails.pendingRequestsAtom(thread),
    (requests) => requests?.approvals[0] ?? null,
  );
  const toolCall = useAtomValue(environmentThreadDetails.threadAtom(thread), (state) =>
    approval === null
      ? null
      : findApprovalToolCall(state?.projection.turnItems ?? [], approval.requestId),
  );
  return approval === null ? null : (
    <ApprovalPrompt
      thread={thread}
      approval={approval}
      reply={reply}
      check={toolCall === null ? null : checkSendRequest(reply, toolCall.toolName, toolCall.input)}
    />
  );
}

/** The fields the agent actually passed, mismatches marked. */
function SendRequestFields({ check }: { check: SendRequestCheck }) {
  const gt = useGT();
  return (
    <dl aria-label={gt`Exact request`} className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1">
      {check.toolMismatch ? (
        <>
          <dt className="font-mono text-xs font-semibold text-error">tool</dt>
          <dd className="font-mono text-xs font-semibold break-all text-error">
            {check.toolName ?? gt`(not set)`}
          </dd>
        </>
      ) : null}
      {check.fields.map((field) => (
        <div key={field.key} className="contents">
          <dt
            className={`font-mono text-xs ${field.mismatch ? "font-semibold text-error" : "text-muted-foreground"}`}
          >
            {field.key}
          </dt>
          <dd
            className={`max-h-40 overflow-y-auto break-words whitespace-pre-wrap ${field.mismatch ? "font-semibold text-error" : "text-foreground"}`}
          >
            {field.value ?? gt`(not set)`}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ApprovalPrompt({
  thread,
  approval,
  reply,
  check,
}: {
  thread: ScopedThreadRef;
  approval: ThreadPendingApproval;
  reply: Reply;
  check: SendRequestCheck | null;
}) {
  const to = reply.from.address;
  const gt = useGT();
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = approval.responseCapability === "live";
  const disabled = !canOperate || !live || responding;
  const mismatch = check !== null && !check.matches;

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

  const approveButton = (
    <Button
      size="xs"
      variant={mismatch ? "outline" : "default"}
      disabled={disabled}
      onClick={() => void answer("accept")}
    >
      <T context="verb, response to an approval request">Approve</T>
    </Button>
  );
  const declineButton = (
    <Button
      size="xs"
      variant={mismatch ? "default" : "outline"}
      disabled={disabled}
      onClick={() => void answer("decline")}
    >
      <T context="verb, response to an approval request">Decline</T>
    </Button>
  );

  return (
    <Alert variant={mismatch ? "error" : "warning"} size="compact">
      <AlertTitle>
        {mismatch ? (
          <T>This doesn&apos;t match what you approved</T>
        ) : reply.saveAsDraft === true ? (
          <T>Slack needs your OK to save this draft</T>
        ) : reply.source === "slack" ? (
          <T>Slack needs your OK to send this</T>
        ) : (
          <T>Gmail needs your OK to send this</T>
        )}
      </AlertTitle>
      <AlertDescription>
        {mismatch ? (
          <span>
            <T>
              The send agent is asking to run something other than the reply you approved. Decline
              unless you are sure.
            </T>
          </span>
        ) : null}
        <span>
          {reply.source === "slack" ? (
            <T>
              To <Var>{reply.from.name}</Var> in <Var>{reply.where}</Var>
            </T>
          ) : reply.replyAll ? (
            <T>
              To <Var>{to}</Var> and everyone on the thread
            </T>
          ) : (
            <T>
              To <Var>{to}</Var>
            </T>
          )}
        </span>
        {check === null ? (
          <>
            <blockquote
              aria-label={gt`Reply to send`}
              className="max-h-40 overflow-y-auto border-l-2 border-warning/40 pl-2 whitespace-pre-wrap text-foreground"
            >
              {reply.draft}
            </blockquote>
            <span>
              <T>Open the thread to see the exact request.</T>
            </span>
          </>
        ) : (
          <SendRequestFields check={check} />
        )}
        <ApprovalText
          text={approval.detail || approval.requestKind}
          className="text-xs text-muted-foreground"
        />
        {!live ? (
          <span>
            <T>The send agent stopped. Open the thread to restart it.</T>
          </span>
        ) : null}
        <span className="flex flex-wrap gap-1">
          {mismatch ? (
            <>
              {declineButton}
              {approveButton}
            </>
          ) : (
            <>
              {approveButton}
              {declineButton}
            </>
          )}
        </span>
        {error !== null ? <span role="alert">{error}</span> : null}
      </AlertDescription>
    </Alert>
  );
}
