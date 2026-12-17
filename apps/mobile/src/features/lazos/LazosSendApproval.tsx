import { useAtomValue } from "@effect/atom-react";
import {
  checkSendRequest,
  findApprovalToolCall,
  type SendRequestCheck,
} from "@t3tools/client-runtime/lazos-send-request";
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
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { useEnvironmentScope } from "../../state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

/**
 * The send thread's pending approval (Outdoorsy's Gmail policy asks for one on every reply),
 * answered here with the same command as the thread view. It shows the exact request the send
 * agent made, with every field that differs from what the person approved marked, as on web.
 */
export function LazosSendApproval(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly reply: Reply;
}) {
  const thread = { environmentId: props.environmentId, threadId: ThreadId.make(props.threadId) };
  const waiting = useAtomValue(
    environmentThreadShells.threadShellAtom(thread),
    (shell) => shell?.hasPendingApprovals === true,
  );
  return waiting ? <PendingSendApproval thread={thread} reply={props.reply} /> : null;
}

function PendingSendApproval(props: { readonly thread: ScopedThreadRef; readonly reply: Reply }) {
  const approval = useAtomValue(
    environmentThreadDetails.pendingRequestsAtom(props.thread),
    (requests) => requests?.approvals[0] ?? null,
  );
  const toolCall = useAtomValue(environmentThreadDetails.threadAtom(props.thread), (state) =>
    approval === null
      ? null
      : findApprovalToolCall(state?.projection.turnItems ?? [], approval.requestId),
  );
  return approval === null ? null : (
    <ApprovalPrompt
      thread={props.thread}
      approval={approval}
      reply={props.reply}
      check={
        toolCall === null ? null : checkSendRequest(props.reply, toolCall.toolName, toolCall.input)
      }
    />
  );
}

function SendRequestFields(props: { readonly check: SendRequestCheck }) {
  const gt = useGT();
  const { check } = props;
  return (
    <View accessibilityLabel={gt`Exact request`} className="gap-1.5">
      {check.toolMismatch ? (
        <View>
          <Text className="font-mono text-xs font-t3-bold text-danger-foreground">tool</Text>
          <Text selectable className="font-mono text-xs font-t3-bold text-danger-foreground">
            {check.toolName ?? gt`(not set)`}
          </Text>
        </View>
      ) : null}
      {check.fields.map((field) => (
        <View key={field.key}>
          <Text
            className={cn(
              "font-mono text-xs",
              field.mismatch ? "font-t3-bold text-danger-foreground" : "text-foreground-muted",
            )}
          >
            {field.key}
          </Text>
          <Text
            selectable
            className={cn(
              "text-sm",
              field.mismatch ? "font-t3-bold text-danger-foreground" : "text-foreground",
            )}
          >
            {field.value ?? gt`(not set)`}
          </Text>
        </View>
      ))}
    </View>
  );
}

function ApprovalPrompt(props: {
  readonly thread: ScopedThreadRef;
  readonly approval: ThreadPendingApproval;
  readonly reply: Reply;
  readonly check: SendRequestCheck | null;
}) {
  const { thread, approval, reply, check } = props;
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
      key="approve"
      size="compact"
      tone={mismatch ? "secondary" : "primary"}
      disabled={disabled}
      label={gt({ context: "verb, response to an approval request" })`Approve`}
      onPress={() => void answer("accept")}
    />
  );
  const declineButton = (
    <Button
      key="decline"
      size="compact"
      tone={mismatch ? "primary" : "secondary"}
      disabled={disabled}
      label={gt({ context: "verb, response to an approval request" })`Decline`}
      onPress={() => void answer("decline")}
    />
  );

  return (
    <View
      className={cn(
        "gap-2.5 rounded-2xl border p-4",
        mismatch ? "border-danger bg-danger/10" : "border-warning bg-warning/10",
      )}
    >
      <Text className="font-t3-bold text-base text-foreground">
        {mismatch ? (
          <T>This doesn&apos;t match what you approved</T>
        ) : reply.saveAsDraft === true ? (
          <T>Slack needs your OK to save this draft</T>
        ) : reply.source === "slack" ? (
          <T>Slack needs your OK to send this</T>
        ) : (
          <T>Gmail needs your OK to send this</T>
        )}
      </Text>
      {mismatch ? (
        <Text className="text-sm text-danger-foreground">
          <T>
            The send agent is asking to run something other than the reply you approved. Decline
            unless you are sure.
          </T>
        </Text>
      ) : null}
      <Text selectable className="text-sm text-foreground">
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
      </Text>
      {check === null ? (
        <>
          <Text
            selectable
            accessibilityLabel={gt`Reply to send`}
            className="border-l-2 border-warning pl-2 text-sm text-foreground"
          >
            {reply.draft}
          </Text>
          <Text className="text-xs text-foreground-muted">
            <T>Open the thread to see the exact request.</T>
          </Text>
        </>
      ) : (
        <SendRequestFields check={check} />
      )}
      <Text className="text-xs text-foreground-muted">
        {approval.detail || approval.requestKind}
      </Text>
      {!live ? (
        <Text className="text-xs text-foreground-muted">
          <T>The send agent stopped. Open the thread to restart it.</T>
        </Text>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        {mismatch ? [declineButton, approveButton] : [approveButton, declineButton]}
      </View>
      {error !== null ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {error}
        </Text>
      ) : null}
    </View>
  );
}
