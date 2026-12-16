/**
 * What LazOS tells the agents that read and send the person's Gmail. The Gmail tools are the
 * person's claude.ai Gmail connector in Claude Code; the lazos_* tools are this server's.
 */
import type { Reply } from "@t3tools/shared/replies";

export const GMAIL_TASK_TITLE = "LazOS: Gmail inbox";

const OPEN_MARK = "<<<APPROVED TEXT";
const CLOSE_MARK = "APPROVED TEXT>>>";

/** The brief for the thread that sends one approved reply, exactly as approved. */
export function buildSendBrief(reply: Reply): string {
  const target =
    reply.messageId === undefined
      ? "the latest message in the thread that is not from the person (no SENT label)"
      : `"${reply.messageId}"`;
  return [
    "Send one approved email reply for the person through their Gmail connector. Do exactly these steps, in order, and nothing else.",
    "",
    `Reply id: ${reply.id}`,
    `Gmail thread: ${reply.sourceRef}`,
    `Reply to message: ${target}`,
    `To: ${reply.from.name} <${reply.from.address}>`,
    `Reply all: ${reply.replyAll === true}`,
    `Approved at: ${reply.approvedAt ?? reply.updatedAt}`,
    "",
    `The approved text is everything between the two marker lines, not the markers themselves:`,
    OPEN_MARK,
    reply.draft,
    CLOSE_MARK,
    "",
    `1. Call Gmail \`get_thread\` with threadId "${reply.sourceRef}". If a message from the person (it has the SENT label) dated after the approval time already starts with the approved text, it was sent before: do not send again. Use that message for steps 3 and 4.`,
    `2. Otherwise call Gmail \`reply\` once with messageId ${target}, body set to the approved text EXACTLY, character for character (no greeting, sign-off, markdown or any other edit), replyAll: ${reply.replyAll === true}, includeSignature: true.`,
    "3. Call Gmail `get_message` on the id `reply` returned.",
    `4. Call \`lazos_reply_send_report\` with id "${reply.id}", sentMessageId set to that message's id, and sentBody set to its plaintextBody exactly as returned.`,
    `5. Call Gmail \`update_message_labels\` on the message you replied to with removeLabelIds ["UNREAD"] and nothing else.`,
    "",
    `Never archive, trash, label, forward, draft or send anything else, and never touch other messages. If any step fails, call \`lazos_reply_send_report\` with id "${reply.id}" and \`error\` (one short sentence on what failed), then stop. Do not retry a send.`,
  ].join("\n");
}

/** The scheduled task's prompt: read new mail and fill Replies. It never sends or changes mail. */
export function buildIngestPrompt(input: { readonly aboutMePath: string }): string {
  return [
    "Check the person's Gmail for new mail that needs their reply and add it to LazOS Replies. You draft replies; you never send.",
    "",
    `1. If ${input.aboutMePath} exists, read it first: it says who the person is, their team, their vendors and their tone.`,
    "2. Call `lazos_replies_list` with status open, then approved, sending, sent and failed, to see what Replies already holds.",
    '3. Call Gmail `search_threads` with query "in:inbox -category:promotions -category:social -category:forums newer_than:3d" and pageSize 30. Read each candidate with `get_thread`.',
    "4. A message from the person has the SENT label. If the latest message in a thread already in Replies is from the person, call `lazos_reply_resolve` with action `answered` on it. Skip every other thread whose latest message is from the person.",
    "5. Skip spam, sales pitches, cold outreach, newsletters, notifications, no-reply or automated senders, and calendar invites. Skip a thread where the person is only Cc'd unless they are asked something directly.",
    "6. For each thread you keep, call `lazos_reply_upsert` with:",
    "   - id `gmail:<threadId>`, source `gmail`, sourceRef the threadId, messageId the latest inbound message's id, receivedAt its date (ISO 8601);",
    "   - from (name and address), where (their company or email domain);",
    "   - tab: `team` for the person's direct reports, `teams` for other internal @outdoorsy.co people, `vendors` for external service providers, `other` for anyone else;",
    "   - kind `fyi` when no reply is needed, else `reply`; wants (what they want, one line); body (the latest message, trimmed of quotes and signatures);",
    "   - draft: plain text, no markdown, in the person's voice. Before drafting, read 3 to 5 of their recent sent emails to that person (search `in:sent to:<address>`), or to similar people if there are none. Short and direct, no filler, signed off the way they sign off;",
    "   - why: 2 or 3 short reasons for the draft, each citing its source (a message, a sent email, about-me);",
    "   - replyAll: true when others are on the thread and the reply concerns them.",
    "   Upserting an existing id is safe: Replies keeps the person's own decisions and drafts.",
    "",
    "Never send, reply, draft, archive, trash, label, or mark anything read in this task. End with one line: how many threads you checked, added, marked answered and skipped.",
  ].join("\n");
}
