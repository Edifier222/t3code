import { inView, type Reply, repliesWithStatus } from "@t3tools/shared/replies";
import { StackActions, useNavigation } from "@react-navigation/native";
import { T, useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useNowMinuteMs } from "../../lib/clock";
import { useOpenWorkspaceDetail } from "../layout/useOpenWorkspaceDetail";
import { LazosSendApproval } from "./LazosSendApproval";
import { useLazosReplies } from "./useLazosReplies";
import { ThreadId } from "@t3tools/contracts";

function ReplyRow(props: { readonly reply: Reply; readonly onPress: () => void }) {
  const { reply } = props;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      className="gap-1 rounded-2xl bg-card px-4 py-3 active:bg-subtle"
    >
      <View className="flex-row items-center gap-2">
        <Text className="min-w-0 flex-1 font-t3-medium text-base text-foreground" numberOfLines={1}>
          {reply.from.name}
        </Text>
        <Text className="text-xs text-foreground-muted">
          <RelativeTime timestamp={reply.receivedAt} />
        </Text>
      </View>
      <Text className="text-xs text-foreground-muted" numberOfLines={1}>
        {[reply.source === "slack" ? "Slack" : "Gmail", reply.where].filter(Boolean).join(" · ")}
      </Text>
      <Text className="text-sm text-foreground-secondary" numberOfLines={2}>
        {reply.wants}
      </Text>
    </Pressable>
  );
}

/** Replies waiting on the person, the outbox with any send approval, and FYI. */
export function LazosRepliesScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const openDetail = useOpenWorkspaceDetail();
  const replies = useLazosReplies();
  const now = new Date(useNowMinuteMs()).toISOString();
  const { file, environmentId } = replies;
  const open = file === null ? [] : repliesWithStatus(file, "open", now);
  const toAnswer = open.filter((reply) => !inView(reply, "fyi"));
  const fyi = open.filter((reply) => inView(reply, "fyi"));
  const outbox =
    file === null
      ? []
      : (["sending", "approved", "failed"] as const).flatMap((status) =>
          repliesWithStatus(file, status, now),
        );
  const openReply = (id: string) => navigation.dispatch(StackActions.push("LazosReply", { id }));

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={gt`Replies`}
        onBack={() => {
          if (navigation.canGoBack()) navigation.goBack();
        }}
      />
      {replies.state !== "ready" ? (
        <EmptyState
          variant="plain"
          title={
            replies.state === "loading"
              ? gt`Loading Replies…`
              : replies.state === "unreadable"
                ? gt`Couldn't read Replies`
                : gt`No LazOS server connected`
          }
          detail={
            replies.state === "unreadable"
              ? gt`The replies file on the LazOS machine doesn't parse.`
              : gt`One moment.`
          }
        />
      ) : (
        <ScreenScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-6 px-4 pt-3"
          contentContainerStyle={{ paddingBottom: insets.bottom + 48 }}
        >
          {outbox.length === 0 ? null : (
            <ListSection title={gt`Sending`}>
              {outbox.map((reply) => {
                const threadId = reply.status === "sending" ? reply.sendThreadId : undefined;
                const failed = reply.status === "failed";
                return (
                  <View key={reply.id} className="gap-2 rounded-2xl bg-card px-4 py-3">
                    <Text className="font-t3-medium text-base text-foreground">
                      {reply.from.name}
                    </Text>
                    <Text
                      className={
                        failed ? "text-sm text-danger-foreground" : "text-sm text-foreground-muted"
                      }
                    >
                      {failed
                        ? (reply.failReason ?? gt`Sending failed.`)
                        : reply.status === "sending" || replies.sendingReady(reply)
                          ? reply.saveAsDraft === true
                            ? gt`Saving to your Slack drafts…`
                            : gt`Sending…`
                          : reply.source === "slack"
                            ? gt`Slack sending isn't set up. Ask an agent to run lazos_slack_setup.`
                            : gt`Gmail sending isn't set up. Ask an agent to run lazos_gmail_setup.`}
                    </Text>
                    {failed && reply.maybeSent === true ? (
                      <Text className="text-sm text-warning-foreground">
                        {reply.source === "slack" ? (
                          <T>This may already have been sent on Slack; check before retrying.</T>
                        ) : (
                          <T>
                            This email may already have been sent. Check your Sent mail; to send it
                            anyway, reopen it and approve it again.
                          </T>
                        )}
                      </Text>
                    ) : null}
                    {threadId !== undefined && environmentId !== null ? (
                      <LazosSendApproval
                        environmentId={environmentId}
                        threadId={threadId}
                        reply={reply}
                      />
                    ) : null}
                    <View className="flex-row flex-wrap gap-2">
                      {threadId !== undefined && environmentId !== null ? (
                        <Button
                          size="compact"
                          tone="secondary"
                          label={gt`Open thread`}
                          onPress={() =>
                            openDetail({
                              name: "Thread",
                              params: { environmentId, threadId: ThreadId.make(threadId) },
                            })
                          }
                        />
                      ) : null}
                      {failed ? (
                        <Button
                          size="compact"
                          tone="secondary"
                          label={gt`Retry`}
                          disabled={!replies.canResolve}
                          onPress={() => void replies.resolve([reply.id], { action: "retry" })}
                        />
                      ) : null}
                      {reply.status !== "sending" ? (
                        <Button
                          size="compact"
                          tone="secondary"
                          label={gt`Reopen`}
                          disabled={!replies.canResolve}
                          onPress={() => void replies.resolve([reply.id], { action: "reopen" })}
                        />
                      ) : null}
                    </View>
                  </View>
                );
              })}
            </ListSection>
          )}
          <ListSection title={gt`Waiting for your reply`}>
            {toAnswer.length === 0 ? (
              <Text className="px-4 py-3 text-sm text-foreground-muted">
                <T>Nothing waits for a reply.</T>
              </Text>
            ) : (
              toAnswer.map((reply) => (
                <ReplyRow key={reply.id} reply={reply} onPress={() => openReply(reply.id)} />
              ))
            )}
          </ListSection>
          {fyi.length === 0 ? null : (
            <ListSection
              title={gt`FYI`}
              trailing={
                <Button
                  tone="text"
                  size="compact"
                  label={gt`Mark all read`}
                  disabled={!replies.canResolve}
                  onPress={() =>
                    void replies.resolve(
                      fyi.map((reply) => reply.id),
                      { action: "dismiss", dismissReason: "read" },
                    )
                  }
                />
              }
            >
              {fyi.map((reply) => (
                <ReplyRow key={reply.id} reply={reply} onPress={() => openReply(reply.id)} />
              ))}
            </ListSection>
          )}
        </ScreenScrollView>
      )}
    </View>
  );
}
