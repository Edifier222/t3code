import { useAtomValue } from "@effect/atom-react";
import type { BrainChange } from "@t3tools/shared/lazosBrain";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListSection } from "../../components/ui/ListSection";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { LazosCard, LazosEmptyLine, LazosPage } from "./LazosPage";
import { lazosBrain, NOT_PERMITTED, useLazosServer } from "./lazosState";

function changeSummary(change: BrainChange, gt: ReturnType<typeof useGT>): string {
  switch (change.type) {
    case "create":
      return gt`New ${{ kind: change.kind }}: ${{ title: change.title }}`;
    case "fact":
      return gt`New fact on ${{ entity: change.entityId }}: ${{ text: change.text }}`;
    case "add": {
      const items = [...(change.tags ?? []), ...(change.keys ?? []), ...(change.aliases ?? [])];
      return gt`Add to ${{ entity: change.entityId }}: ${{ items: items.join(", ") }}`;
    }
    case "merge":
      return gt`Merge ${{ from: change.fromId }} into ${{ into: change.intoId }}`;
  }
}

/** Brain search, and the review queue where only the person lands an agent's proposal. */
export function LazosBrainScreen() {
  const gt = useGT();
  const server = useLazosServer();
  const environmentId = server?.connected === true ? server.environmentId : null;
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const inbox = useEnvironmentQuery(
    environmentId === null ? null : lazosBrain.inbox({ environmentId, input: {} }),
  );
  const search = useEnvironmentQuery(
    environmentId === null || submitted === ""
      ? null
      : lazosBrain.search({ environmentId, input: { query: submitted, limit: 20 } }),
  );
  const review = useAtomCommand(lazosBrain.review, { reportFailure: false });
  const canReview = useAtomValue(
    environmentId === null ? NOT_PERMITTED : lazosBrain.review.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState<string | null>(null);

  const decide = async (id: string, action: "approve" | "reject") => {
    if (environmentId === null) return;
    setBusy(id);
    const result = await review({ environmentId, input: { id, action } });
    setBusy(null);
    if (result._tag !== "Success") Dialog.alert(gt`Couldn't save the review. Try again.`);
    inbox.refresh();
  };

  const proposals = inbox.data?.proposals ?? [];
  return (
    <LazosPage
      title={gt`Brain`}
      empty={
        environmentId === null
          ? { title: gt`No LazOS server connected`, detail: gt`One moment.` }
          : null
      }
    >
      <View className="gap-2">
        <TextInput
          accessibilityLabel={gt`Search the Brain`}
          placeholder={gt`Search people, projects, threads, tickets`}
          value={query}
          onChangeText={setQuery}
          returnKeyType="search"
          onSubmitEditing={() => setSubmitted(query.trim())}
          className="rounded-xl border border-border bg-card px-3 py-2 text-base text-foreground"
        />
        {search.error !== null ? (
          <Text className="text-sm text-danger-foreground">{search.error}</Text>
        ) : null}
        {submitted === ""
          ? null
          : (search.data?.hits ?? []).map((hit) => (
              <LazosCard key={hit.id}>
                <Text className="text-xs text-foreground-muted">{hit.kind}</Text>
                <Text className="font-t3-medium text-base text-foreground">{hit.title}</Text>
                {hit.facts.slice(0, 3).map((fact) => (
                  <Text key={fact} className="text-sm text-foreground-secondary">
                    {fact}
                  </Text>
                ))}
                {hit.facts.length === 0 && hit.snippet !== "" ? (
                  <Text className="text-sm text-foreground-secondary">{hit.snippet}</Text>
                ) : null}
              </LazosCard>
            ))}
        {submitted !== "" && search.data !== null && search.data.hits.length === 0 ? (
          <LazosEmptyLine text={gt`Nothing in the Brain matches.`} />
        ) : null}
      </View>

      <ListSection title={gt`To review`}>
        {proposals.length === 0 ? (
          <LazosEmptyLine text={gt`No proposed changes.`} />
        ) : (
          proposals.map((proposal) => (
            <LazosCard key={proposal.id}>
              <Text className="font-t3-medium text-base text-foreground">
                {changeSummary(proposal.change, gt)}
              </Text>
              <Text className="text-sm text-foreground-secondary">{proposal.why}</Text>
              <View className="flex-row flex-wrap gap-2">
                <Button
                  size="compact"
                  label={gt`Approve`}
                  disabled={!canReview || busy === proposal.id}
                  onPress={() => void decide(proposal.id, "approve")}
                />
                <Button
                  size="compact"
                  tone="secondary"
                  label={gt`Reject`}
                  disabled={!canReview || busy === proposal.id}
                  onPress={() => void decide(proposal.id, "reject")}
                />
              </View>
            </LazosCard>
          ))
        )}
      </ListSection>
    </LazosPage>
  );
}
