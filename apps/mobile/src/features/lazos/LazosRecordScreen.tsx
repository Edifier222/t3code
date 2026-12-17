import type { RecordItem } from "@t3tools/shared/lazosRecord";
import { useGT } from "gt-react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListSection } from "../../components/ui/ListSection";
import { useEnvironmentQuery } from "../../state/query";
import { LazosCard, LazosEmptyLine, LazosPage } from "./LazosPage";
import { lazosRecord, useLazosServer } from "./lazosState";

/** Everything finished, newest first, grouped by the server's day; read-only. */
export function LazosRecordScreen() {
  const gt = useGT();
  const server = useLazosServer();
  const environmentId = server?.connected === true ? server.environmentId : null;
  const query = useEnvironmentQuery(
    environmentId === null ? null : lazosRecord.get({ environmentId, input: {} }),
  );
  const view = query.data;
  const days = new Map<string, RecordItem[]>();
  for (const item of view?.items ?? []) days.set(item.day, [...(days.get(item.day) ?? []), item]);
  return (
    <LazosPage
      title={gt`Record`}
      empty={
        view !== null
          ? null
          : {
              title: query.error === null ? gt`Loading the Record…` : gt`Couldn't load the Record`,
              detail: query.error ?? gt`One moment.`,
            }
      }
    >
      {view !== null && view.unreadable.length > 0 ? (
        <Text className="text-sm text-warning-foreground">
          {gt`Some sources couldn't be read: ${{ sources: view.unreadable.join(", ") }}`}
        </Text>
      ) : null}
      {days.size === 0 ? (
        <LazosEmptyLine text={gt`Nothing finished yet.`} />
      ) : (
        [...days].map(([day, items]) => (
          <ListSection key={day} title={day === view?.today ? gt`Today` : day}>
            {items.map((item) => (
              <LazosCard key={item.key}>
                <Text className="text-xs text-foreground-muted">
                  {[item.kind, item.detail].filter(Boolean).join(" · ")}
                </Text>
                <Text className="font-t3-medium text-base text-foreground">{item.title}</Text>
                {item.impact === undefined ? null : (
                  <Text className="text-sm text-foreground-secondary">{item.impact.text}</Text>
                )}
              </LazosCard>
            ))}
          </ListSection>
        ))
      )}
    </LazosPage>
  );
}
