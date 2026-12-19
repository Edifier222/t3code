import { useAtomValue } from "@effect/atom-react";
import type { ChiefEntry, ChiefResolution, EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { Linking, View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListSection } from "../../components/ui/ListSection";
import { NavigationRow } from "../../components/ui/NavigationRow";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { lazosChief, NOT_PERMITTED } from "./lazosState";
import { useOpenLazosChiefChat } from "./useOpenLazosChiefChat";

export type ChiefPage =
  | "LazosReplies"
  | "LazosToday"
  | "LazosBrain"
  | "LazosProjects"
  | "LazosRecord";

const PAGES: Record<string, ChiefPage> = {
  "/today": "LazosToday",
  "/work": "LazosProjects",
  "/replies": "LazosReplies",
  "/record": "LazosRecord",
  "/brain": "LazosBrain",
};

function kindLabel(entry: ChiefEntry, gt: ReturnType<typeof useGT>) {
  switch (entry.kind) {
    case "noticed":
      return gt({ context: "chief of staff feed: something it saw" })`Noticed`;
    case "recommend":
      return gt({ context: "chief of staff feed: a suggestion" })`Recommend`;
    case "did":
      return gt({ context: "chief of staff feed: an action it took" })`Already did`;
    case "digest":
      return gt({ context: "chief of staff feed: entries past the daily cap" })`Digest`;
  }
}

/** The chief of staff's feed: Do it or Dismiss what it recommends, Undo what it did. */
export function LazosChiefSection(props: {
  readonly environmentId: EnvironmentId | null;
  readonly openPage: (page: ChiefPage) => void;
}) {
  const gt = useGT();
  const { environmentId } = props;
  const query = useEnvironmentQuery(
    environmentId === null ? null : lazosChief.get({ environmentId, input: {} }),
  );
  const resolveCommand = useAtomCommand(lazosChief.resolve, { reportFailure: false });
  const canResolve = useAtomValue(
    environmentId === null ? NOT_PERMITTED : lazosChief.resolve.permissionAtom(environmentId),
  );
  const chat = useOpenLazosChiefChat();
  const [busy, setBusy] = useState<string | null>(null);

  const resolve = async (resolution: ChiefResolution) => {
    if (environmentId === null) return;
    setBusy(resolution.id);
    const result = await resolveCommand({ environmentId, input: resolution });
    setBusy(null);
    if (result._tag !== "Success") Dialog.alert(gt`Couldn't do that. Try again.`);
    query.refresh();
  };

  const openLink = (link: string) => {
    const page = PAGES[link];
    if (page !== undefined) props.openPage(page);
    else if (link.startsWith("https://")) void Linking.openURL(link);
  };

  const entries = query.data?.entries ?? [];

  return (
    <ListSection title={gt`Chief of staff`}>
      <NavigationRow
        title={gt`Chat with chief of staff`}
        subtitle={chat.opening ? gt`Opening…` : gt`Hand it work or ask what it's doing`}
        disabled={!chat.available || chat.opening}
        onPress={() => void chat.open()}
      />
      {chat.available ? (
        <NavigationRow
          title={gt`New chat`}
          subtitle={gt`Start the chief of staff chat over`}
          disabled={chat.opening}
          onPress={() => void chat.open(true)}
        />
      ) : null}
      {entries.length === 0 ? (
        <Text className="px-4 py-3 text-sm text-foreground-muted">
          {query.error !== null && query.data === null ? (
            query.error
          ) : (
            <T>Nothing from your chief of staff this week.</T>
          )}
        </Text>
      ) : null}
      {entries.map((entry) => {
        const disabled = !canResolve || busy !== null;
        const canUndo =
          entry.undo !== undefined &&
          ((entry.kind === "did" && entry.state === "open") || entry.state === "done");
        const actions: Array<{ label: string; run: () => void }> = [];
        if (entry.kind === "recommend" && entry.state === "open" && entry.action !== undefined)
          actions.push({
            label: gt`Do it`,
            run: () => void resolve({ action: "do", id: entry.id }),
          });
        if (entry.kind !== "did" && entry.state === "open")
          actions.push({
            label: gt`Dismiss`,
            run: () => void resolve({ action: "dismiss", id: entry.id }),
          });
        if (entry.state === "dismissed")
          actions.push({
            label: gt`Restore`,
            run: () => void resolve({ action: "restore", id: entry.id }),
          });
        if (canUndo)
          actions.push({
            label: gt`Undo`,
            run: () => void resolve({ action: "undo", id: entry.id }),
          });
        const link = entry.link;
        const linkOpens =
          link !== undefined && (PAGES[link] !== undefined || link.startsWith("https://"));
        return (
          <View
            key={entry.id}
            className={`gap-1 rounded-2xl bg-card px-4 py-3 ${entry.state !== "open" && !canUndo ? "opacity-60" : ""}`}
          >
            <View className="flex-row items-center gap-2">
              <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
                {kindLabel(entry, gt)}
                {entry.state === "undone" ? ` · ${gt`Undone`}` : ""}
                {entry.state === "done" ? ` · ${gt`Done`}` : ""}
              </Text>
              <Text className="text-xs text-foreground-muted">
                <RelativeTime timestamp={entry.at} />
              </Text>
            </View>
            <Text className="font-t3-medium text-base text-foreground" numberOfLines={2}>
              {entry.kind === "digest" ? (entry.titles ?? []).join(" · ") : entry.title}
            </Text>
            {entry.detail === undefined ? null : (
              <Text className="text-sm text-foreground-secondary" numberOfLines={3}>
                {entry.detail}
              </Text>
            )}
            {actions.length === 0 && !linkOpens ? null : (
              <View className="flex-row flex-wrap">
                {actions.map((action) => (
                  <Button
                    key={action.label}
                    tone="text"
                    size="compact"
                    label={action.label}
                    disabled={disabled}
                    onPress={action.run}
                  />
                ))}
                {linkOpens ? (
                  <Button
                    tone="text"
                    size="compact"
                    label={gt`Open`}
                    onPress={() => openLink(link)}
                  />
                ) : null}
              </View>
            )}
          </View>
        );
      })}
    </ListSection>
  );
}
