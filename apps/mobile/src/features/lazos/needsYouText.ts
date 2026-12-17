import type { NeedsYouItem } from "@t3tools/client-runtime/lazos-home";
import type { useGT } from "gt-react-native";

type GT = ReturnType<typeof useGT>;

export interface NeedsYouText {
  readonly source: string;
  readonly title: string;
  readonly detail: string;
}

/** One line each for where an item comes from, what it is and what it asks, as Home words them. */
export function needsYouText(item: NeedsYouItem, gt: GT): NeedsYouText {
  switch (item.kind) {
    case "thread": {
      const asks = {
        approval: gt`Asks for your approval`,
        input: gt`Asks you a question`,
        plan: gt`A plan is ready for your review`,
        guest: gt`A guest message waits for you`,
      }[item.ask];
      return {
        source: item.card === null ? gt`Thread` : gt`Board`,
        title: item.card?.title ?? item.thread.title,
        detail: item.card === null ? asks : `${item.thread.title} · ${asks}`,
      };
    }
    case "send-approval":
      return {
        source: item.reply.source === "slack" ? "Slack" : "Gmail",
        title: item.reply.from.name,
        detail:
          item.reply.source === "slack"
            ? gt`Slack needs your OK to send this`
            : gt`Gmail needs your OK to send this`,
      };
    case "send-failed":
      return {
        source: item.reply.source === "slack" ? "Slack" : "Gmail",
        title: item.reply.from.name,
        detail: item.reply.failReason ?? gt`Sending failed.`,
      };
    case "drafts":
      return {
        source: gt`Replies`,
        title: gt`${{ count: item.replies.length }} drafts to review`,
        detail: item.replies.map((reply) => reply.from.name).join(", "),
      };
    case "card":
      return { source: gt`Board`, title: item.card.title, detail: gt`A Board card waits on you` };
    case "job-failing":
      return {
        source: gt`Scheduled`,
        title: item.summary.job,
        detail: gt`This LazOS job keeps failing`,
      };
    case "promotion":
      return {
        source: gt`Gates`,
        title: item.suggestion.kind,
        detail: gt`You approved this kind of action many times. Open LazOS on your computer to change its gate.`,
      };
    case "brain-proposals":
      return {
        source: gt`Brain`,
        title: gt`${{ count: item.proposals.length }} Brain changes to review`,
        detail: item.proposals[0]?.why ?? "",
      };
    case "rule-proposals":
      return {
        source: gt`Brain`,
        title: gt`${{ count: item.rules.length }} style rules to review`,
        detail: item.rules[0]?.text ?? "",
      };
    case "recall-drop":
      return {
        source: gt`Brain`,
        title: gt`Brain recall dropped`,
        detail: gt`The last recall test scored lower than the one before.`,
      };
    case "today-proposals":
      return {
        source: gt`Today`,
        title: gt`${{ count: item.proposals.length }} To-dos and Follow-ups proposed`,
        detail: item.proposals.map((proposal) => proposal.title).join(", "),
      };
    case "project-proposals":
      return {
        source: gt`Projects`,
        title: gt`${{ count: item.proposals.length }} Project updates proposed`,
        detail: item.proposals.map((proposal) => proposal.title).join(", "),
      };
    case "project-late":
      return {
        source: item.project.record.kind === "problem" ? gt`Problem` : gt`Project`,
        title: item.project.title,
        detail: gt`${{ days: item.project.daysLate }} business days late`,
      };
    case "watch-flags":
      return {
        source: gt`Watch`,
        title: item.watch.watch.label,
        detail: gt`${{ count: item.watch.yours.length }} sprint issues need a look`,
      };
    case "errand-replied":
      return {
        source: gt`Ask`,
        title: gt`${{ name: item.errand.to.name }} answered your errand`,
        detail: item.errand.ask,
      };
    case "answers":
      return {
        source: gt`Ask`,
        title: gt`${{ count: item.answers.length }} answers ready`,
        detail: item.answers.map((answer) => answer.question).join(", "),
      };
    case "judge-unavailable":
      return { source: gt`Board`, title: gt`The goal judge can't run`, detail: item.reason };
    case "web-check":
      return {
        source: gt`Agents`,
        title: gt`Web check not working: browsing is blocked until fixed`,
        detail: item.reason,
      };
    case "usage-limit":
      return {
        source: gt`Usage`,
        title: gt`Agents hit a plan limit`,
        detail: gt`${{ count: item.threads.length }} threads are waiting for the limit to reset`,
      };
  }
}
