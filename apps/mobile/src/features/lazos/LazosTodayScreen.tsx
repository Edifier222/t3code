import { useAtomValue } from "@effect/atom-react";
import {
  groupByHat,
  pendingProposals,
  type TodayItem,
  type TodayResolution,
  todayStatus,
} from "@t3tools/shared/lazosToday";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListSection } from "../../components/ui/ListSection";
import { useNowMinuteMs } from "../../lib/clock";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { LazosCard, LazosEmptyLine, LazosPage } from "./LazosPage";
import { lazosToday, NOT_PERMITTED, useLazosServer } from "./lazosState";

const localDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** Today: proposals to accept or dismiss, then meetings, To-dos and Follow-ups under each Hat. */
export function LazosTodayScreen() {
  const gt = useGT();
  const server = useLazosServer();
  const environmentId = server?.connected === true ? server.environmentId : null;
  const query = useEnvironmentQuery(
    environmentId === null ? null : lazosToday.get({ environmentId, input: {} }),
  );
  const resolveCommand = useAtomCommand(lazosToday.resolve, { reportFailure: false });
  const canResolve = useAtomValue(
    environmentId === null ? NOT_PERMITTED : lazosToday.resolve.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState<string | null>(null);
  const nowMs = useNowMinuteMs();
  const file = query.data;

  const resolve = async (resolution: TodayResolution) => {
    if (environmentId === null) return;
    setBusy("id" in resolution ? resolution.id : "add");
    const result = await resolveCommand({ environmentId, input: resolution });
    setBusy(null);
    if (result._tag !== "Success") Dialog.alert(gt`Couldn't save to Today. Try again.`);
    query.refresh();
  };

  const itemRow = (item: TodayItem, actions: ReadonlyArray<{ label: string; run: () => void }>) => (
    <LazosCard key={item.id}>
      <Text className="font-t3-medium text-base text-foreground">{item.title}</Text>
      {item.person !== undefined || item.due !== undefined ? (
        <Text className="text-xs text-foreground-muted">
          {[item.person?.name, item.due].filter(Boolean).join(" · ")}
        </Text>
      ) : null}
      {item.why === undefined || item.status !== "proposed" ? null : (
        <Text className="text-sm text-foreground-secondary">{item.why}</Text>
      )}
      <View className="flex-row flex-wrap gap-2">
        {actions.map((action) => (
          <Button
            key={action.label}
            size="compact"
            tone="secondary"
            label={action.label}
            disabled={!canResolve || busy === item.id}
            onPress={action.run}
          />
        ))}
      </View>
    </LazosCard>
  );

  const proposals = file === null ? [] : pendingProposals(file);
  const nowIso = new Date(nowMs).toISOString();
  const doneLately =
    file === null
      ? []
      : Object.values(file.items).filter(
          (item) =>
            todayStatus(item, nowIso) === "done" &&
            nowMs - Date.parse(item.doneAt ?? "") < 24 * 60 * 60_000,
        );
  const groups =
    file === null ? [] : groupByHat(file, new Date(nowMs).toISOString(), localDay(new Date(nowMs)));

  return (
    <LazosPage
      title={gt`Today`}
      empty={
        file !== null
          ? null
          : {
              title: query.error === null ? gt`Loading Today…` : gt`Couldn't load Today`,
              detail: query.error ?? gt`One moment.`,
            }
      }
    >
      {proposals.length === 0 ? null : (
        <ListSection title={gt`Proposed`}>
          {proposals.map((item) =>
            itemRow(item, [
              { label: gt`Accept`, run: () => void resolve({ action: "accept", id: item.id }) },
              { label: gt`Dismiss`, run: () => void resolve({ action: "dismiss", id: item.id }) },
            ]),
          )}
        </ListSection>
      )}
      {groups.length === 0 ? (
        <LazosEmptyLine text={gt`Nothing on today.`} />
      ) : (
        groups.map((group) => (
          <ListSection key={group.hat?.id ?? "none"} title={group.hat?.label ?? gt`No Hat`}>
            {group.meetings.map((meeting) => (
              <LazosCard key={meeting.id}>
                <Text className="text-xs text-foreground-muted">{timeOf(meeting.startsAt)}</Text>
                <Text className="font-t3-medium text-base text-foreground">{meeting.title}</Text>
              </LazosCard>
            ))}
            {[...group.todos, ...group.followUps].map((item) =>
              itemRow(item, [
                { label: gt`Done`, run: () => void resolve({ action: "done", id: item.id }) },
              ]),
            )}
          </ListSection>
        ))
      )}
      {doneLately.length === 0 ? null : (
        <ListSection title={gt`Done today`}>
          {doneLately.map((item) =>
            itemRow(item, [
              { label: gt`Undo`, run: () => void resolve({ action: "undo", id: item.id }) },
            ]),
          )}
        </ListSection>
      )}
    </LazosPage>
  );
}
