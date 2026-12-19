import { useAtomValue } from "@effect/atom-react";
import { clampAlertsPerDay } from "@t3tools/client-runtime/lazos-alerts";
import { catchUpItems, needsAnswer, type NeedsYouItem } from "@t3tools/client-runtime/lazos-home";
import { ThreadId } from "@t3tools/contracts";
import { StackActions, useNavigation } from "@react-navigation/native";
import { T, useGT } from "gt-react-native";
import { AsyncResult } from "effect/reactivity";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSection } from "../../components/ui/ListSection";
import { NavigationRow } from "../../components/ui/NavigationRow";
import { NumberField } from "../../components/ui/NumberField";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenWorkspaceDetail } from "../layout/useOpenWorkspaceDetail";
import { LazosChiefSection } from "./LazosChiefSection";
import { LazosSetupSection } from "./LazosSetupSection";
import { useLazosHome } from "./lazosState";
import { needsYouText } from "./needsYouText";
import { useOpenLazosAsk } from "./useOpenLazosAsk";

const DAY_MS = 24 * 60 * 60_000;

type LazosPage = "LazosReplies" | "LazosToday" | "LazosBrain" | "LazosProjects" | "LazosRecord";

/** Where tapping an item goes: its thread, a LazOS page, or Ask. */
function targetOf(item: NeedsYouItem): LazosPage | "thread" | "ask" | null {
  switch (item.kind) {
    case "thread":
      return "thread";
    case "send-approval":
    case "send-failed":
    case "drafts":
      return "LazosReplies";
    case "brain-proposals":
    case "rule-proposals":
    case "recall-drop":
      return "LazosBrain";
    case "today-proposals":
      return "LazosToday";
    case "project-proposals":
    case "project-late":
    case "watch-flags":
      return "LazosProjects";
    case "errand-replied":
    case "answers":
      return "ask";
    default:
      return null;
  }
}

/** The LazOS tab: what waits on you, what finished lately, and the other LazOS pages. */
export function LazosHomeScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const openDetail = useOpenWorkspaceDetail();
  const ask = useOpenLazosAsk();
  const { server, sources, needsYou, markDone, repliesUnreadable } = useLazosHome();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const alertsPerDay = clampAlertsPerDay(
    AsyncResult.isSuccess(preferences) ? preferences.value.lazosAlertsPerDay : undefined,
  );

  if (server === null) {
    return (
      <EmptyState
        variant="plain"
        title={gt`No LazOS server connected`}
        detail={gt`Connect this phone to the computer that runs LazOS, over your network, Tailscale or T3 Connect. Then its Needs you list shows here.`}
      />
    );
  }

  const open = (page: LazosPage) => navigation.dispatch(StackActions.push(page));
  const openItem = (item: NeedsYouItem) => {
    const target = targetOf(item);
    if (target === null) return;
    if (target === "ask") void ask.open();
    else if (target === "thread" && item.kind === "thread")
      openDetail({
        name: "Thread",
        params: { environmentId: item.thread.environmentId, threadId: item.thread.id },
      });
    else if (target !== "thread") open(target);
  };
  const since = new Date(Date.parse(sources.now) - DAY_MS).toISOString();
  const caughtUp = catchUpItems(sources, since);

  return (
    <ScreenScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="gap-6 px-4 pt-3"
      contentContainerStyle={{ paddingBottom: insets.bottom + 96 }}
    >
      {!server.connected ? (
        <Text className="text-sm text-warning-foreground">
          {gt`${{ machine: server.label }} is not connected. LazOS shows what it last read.`}
        </Text>
      ) : null}
      {repliesUnreadable ? (
        <Text className="text-sm text-danger-foreground">
          <T>Couldn't read Replies on the LazOS machine.</T>
        </Text>
      ) : null}

      <LazosSetupSection server={server} nowMs={Date.parse(sources.now)} />

      <ListSection title={gt({ context: "LazOS queue of things waiting on the user" })`Needs you`}>
        {needsYou.length === 0 ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            <T>Nothing waits on you.</T>
          </Text>
        ) : (
          needsYou.map((item) => {
            const text = needsYouText(item, gt);
            const target = targetOf(item);
            return (
              <Pressable
                key={item.key}
                accessibilityRole="button"
                disabled={target === null}
                onPress={() => openItem(item)}
                className="gap-1 rounded-2xl bg-card px-4 py-3 active:bg-subtle"
              >
                <View className="flex-row items-center gap-2">
                  <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
                    {text.source}
                  </Text>
                  <Text className="text-xs text-foreground-muted">
                    <RelativeTime timestamp={item.at} />
                  </Text>
                </View>
                <Text className="font-t3-medium text-base text-foreground" numberOfLines={2}>
                  {text.title}
                </Text>
                {text.detail === "" ? null : (
                  <Text className="text-sm text-foreground-secondary" numberOfLines={3}>
                    {text.detail}
                  </Text>
                )}
                {needsAnswer(item) ? null : (
                  <View className="flex-row">
                    <Button
                      tone="text"
                      size="compact"
                      label={gt`Mark done`}
                      onPress={() => markDone(item.key)}
                    />
                  </View>
                )}
              </Pressable>
            );
          })
        )}
      </ListSection>

      <LazosChiefSection
        environmentId={server.connected ? server.environmentId : null}
        openPage={open}
      />

      <ListSection title={gt`LazOS`}>
        <NavigationRow title={gt`Replies`} onPress={() => open("LazosReplies")} />
        <NavigationRow title={gt`Today`} onPress={() => open("LazosToday")} />
        <NavigationRow
          title={gt`Ask`}
          subtitle={ask.opening ? gt`Opening…` : gt`Your pinned Ask thread`}
          disabled={!ask.available || ask.opening}
          onPress={() => void ask.open()}
        />
        <NavigationRow title={gt`Brain`} onPress={() => open("LazosBrain")} />
        <NavigationRow title={gt`Projects`} onPress={() => open("LazosProjects")} />
        <NavigationRow title={gt`Record`} onPress={() => open("LazosRecord")} />
      </ListSection>

      <ListSection title={gt`Catch-up`} footer={gt`Finished in the last 24 hours.`}>
        {caughtUp.length === 0 ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            <T>Nothing finished lately.</T>
          </Text>
        ) : (
          caughtUp.map((item) => (
            <Pressable
              key={item.key}
              accessibilityRole="button"
              className="gap-0.5 rounded-2xl bg-card px-4 py-3 active:bg-subtle"
              onPress={() => {
                if (item.kind === "run" && item.task.threadId !== null)
                  openDetail({
                    name: "Thread",
                    params: {
                      environmentId: server.environmentId,
                      threadId: ThreadId.make(item.task.threadId),
                    },
                  });
                else if (item.kind === "reply-sent") open("LazosRecord");
              }}
            >
              <Text className="font-t3-medium text-sm text-foreground" numberOfLines={1}>
                {item.kind === "reply-sent"
                  ? item.reply.from.name
                  : item.kind === "card-done"
                    ? item.card.title
                    : item.task.title}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {item.kind === "reply-sent"
                  ? gt`Reply sent`
                  : item.kind === "card-done"
                    ? gt`Card done`
                    : item.ok
                      ? gt`Run finished`
                      : (item.task.lastRunError ?? gt`Run failed`)}
              </Text>
            </Pressable>
          ))
        )}
      </ListSection>

      <ListSection
        title={gt`Phone alerts`}
        footer={gt`Alerts for new Needs you items while this app runs, at most this many a day. The rest wait here. 0 turns them off.`}
      >
        <View className="rounded-2xl bg-card px-4 py-2">
          <NumberField
            label={gt`Alerts a day`}
            min={0}
            max={50}
            value={alertsPerDay}
            onValueChange={(value) => void savePreferences({ lazosAlertsPerDay: value })}
          />
        </View>
      </ListSection>
    </ScreenScrollView>
  );
}
