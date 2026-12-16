import type { BrainChange, BrainKind } from "@t3tools/shared/lazosBrain";
import { msg, type Msg, useGT, useMessages } from "gt-react";

export const KIND_LABELS: Readonly<Record<BrainKind, string | Msg>> = {
  person: msg("Person"),
  project: msg("Project"),
  thread: msg({ context: "an email or Slack conversation" })`Thread`,
  ticket: msg({ context: "a Jira issue or GitHub pull request" })`Ticket`,
  org: msg({ context: "a company or team" })`Org`,
};

export const KIND_FILTER_LABELS: Readonly<Record<BrainKind | "all", string | Msg>> = {
  all: msg({ context: "filter, every kind" })`All`,
  person: msg("People"),
  project: msg("Projects"),
  thread: msg({ context: "email or Slack conversations" })`Threads`,
  ticket: msg({ context: "Jira issues or GitHub pull requests" })`Tickets`,
  org: msg({ context: "companies or teams" })`Orgs`,
};

/** One line for a proposed Brain change, as Home and the Brain page show it. */
export function ChangeSummary({ change }: { readonly change: BrainChange }) {
  const gt = useGT();
  const m = useMessages();
  switch (change.type) {
    case "create":
      return <>{gt`New ${{ kind: m(KIND_LABELS[change.kind]) }}: ${{ title: change.title }}`}</>;
    case "fact":
      return <>{gt`New fact on ${{ entity: change.entityId }}: ${{ text: change.text }}`}</>;
    case "add": {
      const items = [...(change.tags ?? []), ...(change.keys ?? []), ...(change.aliases ?? [])];
      return <>{gt`Add to ${{ entity: change.entityId }}: ${{ items: items.join(", ") }}`}</>;
    }
    case "merge":
      return <>{gt`Merge ${{ from: change.fromId }} into ${{ into: change.intoId }}`}</>;
  }
}
