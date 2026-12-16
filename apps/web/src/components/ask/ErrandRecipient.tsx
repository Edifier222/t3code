import type { Reply } from "@t3tools/shared/replies";
import { T, useGT } from "gt-react";

/**
 * Exactly where an errand's message goes, as the sender will be told: the address or Slack ids,
 * not only the name the Ask thread gave. Warns when the Brain disagrees or doesn't know them.
 */
export function ErrandRecipient({ reply }: { reply: Reply }) {
  const gt = useGT();
  const name = reply.from.name;
  const address = reply.from.address;
  const channel = reply.source === "slack" && reply.sourceRef !== address ? reply.sourceRef : null;
  const check = reply.recipientCheck;
  return (
    <div className="flex flex-col gap-0.5 text-xs">
      <span className="text-muted-foreground">
        {reply.source === "gmail"
          ? gt`To ${{ name }} <${{ address }}>, subject: ${{ subject: reply.subject ?? "" }}`
          : channel === null
            ? gt`To ${{ name }} (Slack user ${{ address }}) in a direct message`
            : reply.threadTs === undefined
              ? gt`To ${{ name }} (Slack user ${{ address }}) in channel ${{ channel }}`
              : gt`To ${{ name }} (Slack user ${{ address }}) in a thread in channel ${{ channel }}`}
      </span>
      {check?.status === "mismatch" ? (
        <span className="text-warning-foreground">
          {gt`Your Brain knows ${{ address }} as ${{ brainName: check.brainName ?? "" }}, not ${{ name }}. Check the recipient before you approve.`}
        </span>
      ) : check === undefined || check.status === "unknown" ? (
        <span className="text-warning-foreground">
          <T>This address isn't in your Brain. Check the recipient before you approve.</T>
        </span>
      ) : null}
    </div>
  );
}
