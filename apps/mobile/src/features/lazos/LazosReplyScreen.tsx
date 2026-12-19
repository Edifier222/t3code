import { isPolishing, type Reply } from "@t3tools/shared/replies";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useNowMinuteMs } from "../../lib/clock";
import { snoozeTimes, useLazosReplies } from "./useLazosReplies";

export type LazosReplyParams = { readonly id: string };

/**
 * Exactly where an errand's message goes, as the sender will be told: the address or Slack ids,
 * not only the name the Ask thread gave. Warns when the Brain disagrees or doesn't know them.
 */
function ErrandRecipient(props: { readonly reply: Reply }) {
  const gt = useGT();
  const { reply } = props;
  const name = reply.from.name;
  const address = reply.from.address;
  const channel = reply.source === "slack" && reply.sourceRef !== address ? reply.sourceRef : null;
  const check = reply.recipientCheck;
  return (
    <View className="gap-1">
      <Text selectable className="text-sm text-foreground">
        {reply.source === "gmail"
          ? gt`To ${{ name }} <${{ address }}>, subject: ${{ subject: reply.subject ?? "" }}`
          : channel === null
            ? gt`To ${{ name }} (Slack user ${{ address }}) in a direct message`
            : reply.threadTs === undefined
              ? gt`To ${{ name }} (Slack user ${{ address }}) in channel ${{ channel }}`
              : gt`To ${{ name }} (Slack user ${{ address }}) in a thread in channel ${{ channel }}`}
      </Text>
      {check?.status === "mismatch" ? (
        <Text className="text-sm text-warning-foreground">
          {gt`Your Brain knows ${{ address }} as ${{ brainName: check.brainName ?? "" }}, not ${{ name }}. Check the recipient before you approve.`}
        </Text>
      ) : check === undefined || check.status === "unknown" ? (
        <Text className="text-sm text-warning-foreground">
          <T>This address isn't in your Brain. Check the recipient before you approve.</T>
        </Text>
      ) : null}
    </View>
  );
}

/** One reply: what they want, the draft, and every decision Replies offers on web. */
export function LazosReplyScreen({ route }: StaticScreenProps<LazosReplyParams>) {
  const gt = useGT();
  const navigation = useNavigation();
  const replies = useLazosReplies();
  const reply = replies.file?.replies[route.params.id];
  const back = () => {
    if (navigation.canGoBack()) navigation.goBack();
  };
  return (
    <View className="flex-1 bg-screen">
      <AppBar title={reply?.from.name ?? gt`Reply`} onBack={back} />
      {reply === undefined ? (
        <EmptyState
          variant="plain"
          title={replies.state === "loading" ? gt`Loading Replies…` : gt`This reply is gone`}
          detail={gt`It may have been answered on another device.`}
        />
      ) : (
        <ReplyBody key={reply.id} reply={reply} replies={replies} onDone={back} />
      )}
    </View>
  );
}

function ReplyBody(props: {
  readonly reply: Reply;
  readonly replies: ReturnType<typeof useLazosReplies>;
  readonly onDone: () => void;
}) {
  const { reply, replies } = props;
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const nowMs = useNowMinuteMs();
  const [draft, setDraft] = useState(reply.draft);
  const [instruction, setInstruction] = useState("");
  const [context, setContext] = useState("");
  const [busy, setBusy] = useState(false);
  const polishing = isPolishing(reply, new Date(nowMs).toISOString());
  const edited = draft !== reply.draft;
  const open = reply.status === "open";
  const disabled = busy || !replies.canResolve || !open;
  const firstName = reply.from.name.split(" ")[0] ?? reply.from.name;

  const run = async (work: () => Promise<boolean>, leave: boolean) => {
    setBusy(true);
    const ok = await work();
    setBusy(false);
    if (ok && leave) props.onDone();
    return ok;
  };
  const send = (saveAsDraft: boolean) =>
    run(
      () =>
        replies.resolve([reply.id], {
          action: "approve",
          draft,
          ...(saveAsDraft ? { saveAsDraft: true } : {}),
        }),
      true,
    );
  const polish = (mode: "polish" | "revise") =>
    run(async () => {
      if (edited && !(await replies.resolve([reply.id], { action: "edit", draft }))) return false;
      const trimmed = context.trim();
      const started = await replies.polish(reply.id, {
        mode,
        ...(mode === "revise" ? { instruction: instruction.trim() } : {}),
        ...(trimmed === "" ? {} : { context: trimmed }),
      });
      if (started) {
        setInstruction("");
        setContext("");
      }
      return started;
    }, false);
  const later = () => {
    const labels = { today: gt`Later today`, tomorrow: gt`Tomorrow`, monday: gt`Monday` };
    Dialog.alert(gt`Snooze until`, undefined, [
      ...snoozeTimes(new Date()).map((option) => ({
        text: labels[option.choice],
        onPress: () =>
          void run(
            () =>
              replies.resolve([reply.id], {
                action: "snooze",
                snoozedUntil: option.at.toISOString(),
                draft,
              }),
            true,
          ),
      })),
      { text: gt`Cancel`, style: "cancel" as const },
    ]);
  };

  return (
    <ScreenScrollView
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="gap-4 px-4 pt-3"
      contentContainerStyle={{ paddingBottom: insets.bottom + 48 }}
    >
      <Text className="text-xs text-foreground-muted">
        {[reply.source === "slack" ? "Slack" : "Gmail", reply.where].filter(Boolean).join(" · ")}
      </Text>
      <Text className="font-t3-medium text-lg text-foreground">{reply.wants}</Text>
      {reply.errandId === undefined ? (
        <Text selectable className="text-sm text-foreground-secondary">
          {reply.body}
        </Text>
      ) : (
        <View className="gap-1">
          <Text className="text-sm text-foreground-secondary">
            <T>A new message for your errand in Ask. LazOS tells you there when they answer.</T>
          </Text>
          <ErrandRecipient reply={reply} />
        </View>
      )}
      {reply.nextStep === undefined ? null : (
        <Text className="text-sm text-foreground">
          {gt`Next step: ${{ step: reply.nextStep }}`}
        </Text>
      )}

      <View className="gap-3 rounded-2xl bg-card p-4">
        <Text className="font-t3-medium text-sm text-foreground">
          {reply.source === "slack"
            ? gt`Draft to ${{ firstName }} on Slack`
            : gt`Draft to ${{ firstName }} by email`}
        </Text>
        {reply.errandId === undefined && reply.source === "gmail" ? (
          <Text selectable className="text-xs text-foreground-muted">
            {reply.replyAll === true
              ? gt`To ${{ address: reply.from.address }} and everyone on the thread`
              : gt`To ${{ address: reply.from.address }}`}
          </Text>
        ) : null}
        {polishing ? (
          <Text className="text-xs text-foreground-muted">
            <T>Polishing…</T>
          </Text>
        ) : null}
        <TextInput
          accessibilityLabel={gt`Draft reply`}
          multiline
          editable={!disabled && !polishing}
          value={draft}
          onChangeText={setDraft}
          className="min-h-32 rounded-xl border border-border px-3 py-2 text-base text-foreground"
          textAlignVertical="top"
        />
        {reply.previousDraft !== undefined && reply.previousDraft !== draft && !polishing ? (
          <View className="flex-row">
            <Button
              tone="text"
              size="compact"
              label={gt`Undo change`}
              disabled={disabled}
              onPress={() => setDraft(reply.previousDraft ?? draft)}
            />
          </View>
        ) : null}
        <TextInput
          accessibilityLabel={gt`How to revise the draft`}
          placeholder={gt`How should it change? For example, shorter`}
          value={instruction}
          editable={!disabled && !polishing}
          onChangeText={setInstruction}
          className="rounded-xl border border-border px-3 py-2 text-sm text-foreground"
        />
        <TextInput
          accessibilityLabel={gt`Context for the draft`}
          placeholder={gt`Facts the draft is missing. Polish and Revise use them.`}
          value={context}
          editable={!disabled && !polishing}
          onChangeText={setContext}
          className="rounded-xl border border-border px-3 py-2 text-sm text-foreground"
        />
        <View className="flex-row flex-wrap gap-2">
          <Button
            size="compact"
            tone="secondary"
            label={gt`Polish`}
            disabled={disabled || polishing}
            onPress={() => void polish("polish")}
          />
          <Button
            size="compact"
            tone="secondary"
            label={gt`Revise`}
            disabled={disabled || polishing || instruction.trim() === ""}
            onPress={() => void polish("revise")}
          />
        </View>
      </View>

      {replies.canSend(reply) ? null : (
        <Text className="text-sm text-warning-foreground">
          {reply.source === "slack" ? (
            <T>Set up Slack to send this. Your draft stays here.</T>
          ) : (
            <T>Set up Gmail to send this. Your draft stays here.</T>
          )}
        </Text>
      )}
      <View className="flex-row flex-wrap gap-2">
        <Button
          label={gt`Send`}
          disabled={disabled || polishing || draft.trim() === "" || !replies.canSend(reply)}
          loading={busy}
          onPress={() => void send(false)}
        />
        {reply.source === "slack" ? (
          <Button
            tone="secondary"
            label={gt`Save as Slack draft`}
            disabled={disabled || polishing || !replies.canSend(reply)}
            onPress={() => void send(true)}
          />
        ) : null}
        {edited ? (
          <Button
            tone="secondary"
            label={gt`Save edit`}
            disabled={disabled || polishing}
            onPress={() =>
              void run(() => replies.resolve([reply.id], { action: "edit", draft }), false)
            }
          />
        ) : null}
        <Button tone="secondary" label={gt`Later`} disabled={disabled} onPress={later} />
        <Button
          tone="secondary"
          label={gt`Dismiss`}
          disabled={disabled}
          onPress={() => void run(() => replies.resolve([reply.id], { action: "dismiss" }), true)}
        />
        <Button
          tone="text"
          label={reply.remindIfNoReply ? gt`Don't remind me` : gt`Remind me if no reply`}
          disabled={disabled}
          onPress={() =>
            void run(
              () =>
                replies.resolve([reply.id], {
                  action: "edit",
                  remindIfNoReply: !reply.remindIfNoReply,
                }),
              false,
            )
          }
        />
      </View>
      {reply.why.length > 0 ? (
        <View className="gap-1">
          <Text className="font-t3-medium text-xs text-foreground-muted">
            <T>Why this draft</T>
          </Text>
          {reply.why.map((line) => (
            <Text key={line} className="text-sm text-foreground-secondary">
              {`• ${line}`}
            </Text>
          ))}
        </View>
      ) : null}
    </ScreenScrollView>
  );
}
