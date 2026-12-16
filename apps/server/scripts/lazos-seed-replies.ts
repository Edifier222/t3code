// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date -- a one-shot dev script.
/**
 * Loads fictional sample Replies into a dev base dir, for a visual check of the Replies page:
 *   node apps/server/scripts/lazos-seed-replies.ts "$PWD/.t3"   (from the worktree root)
 * It refuses the real install (~/.t3) and keeps any reply already in the file.
 */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  parseRepliesFile,
  REPLIES_FILE_NAME,
  type ReplyInput,
  serializeRepliesFile,
  upsertReply,
} from "@t3tools/shared/replies";

const target = process.argv[2];
if (!target) {
  console.error("Usage: node apps/server/scripts/lazos-seed-replies.ts <dev base dir>");
  process.exit(1);
}
const baseDir = NodePath.resolve(target);
const realHome = NodePath.join(NodeOS.homedir(), ".t3");
if (baseDir === realHome || baseDir.startsWith(`${realHome}${NodePath.sep}`)) {
  console.error(`Refusing ${baseDir}: that is the live T3 Code install. Use a dev base dir.`);
  process.exit(1);
}

const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

const samples: ReadonlyArray<ReplyInput> = [
  {
    id: "sample-maya",
    source: "slack",
    sourceRef: "sample/D01/1",
    from: { name: "Maya Chen", address: "U0SAMPLE1" },
    where: "Direct message",
    receivedAt: ago(12),
    tab: "teams",
    kind: "reply",
    hat: "tns",
    wants: "Can Payments auto-cancel stolen-card bookings before payout?",
    body: "Hey! Quick one before we change the hold logic: for bookings flagged as stolen-card, can we auto-cancel before the payout goes out? Want to make sure we're not stepping on a T&S rule.",
    draft:
      "Hey Maya, yes in most cases. Payouts are held 24 hours after check-in, so a stolen-card flag before then can cancel safely.\n\nOne exception: bookings a T&S agent already marked verified need a manual look. Happy to review the hold change before it ships.",
    why: [
      "Your fraud-review SOP: verified bookings need a manual review",
      "Payout hold is 24h after check-in",
      "Matches how you answered Payments last time",
    ],
    remindIfNoReply: true,
  },
  {
    id: "sample-jordan",
    source: "gmail",
    sourceRef: "sample-thread-jordan",
    from: { name: "Jordan Patel", address: "jordan@idverify.example" },
    where: "IDVerify",
    receivedAt: ago(95),
    tab: "vendors",
    kind: "reply",
    hat: "vendor",
    wants: "Wants 20 minutes this week about Q1 renewal pricing.",
    body: "Hi! Attached is the updated pricing for the Q1 renewal. The per-check price moves from $1.10 to $1.25 above 40k checks a month. Can we find 20 minutes this week?",
    draft:
      "Hi Jordan, thanks for sending this over. Before we meet, can you share how the 40k threshold was set? We averaged about 31k checks a month this year.\n\nThursday 2 to 2:30pm PT works on my side.",
    why: ["You're free Thursday 2–3pm", "Average 31.2k checks a month this year"],
    remindIfNoReply: true,
  },
  {
    id: "sample-sam",
    source: "slack",
    sourceRef: "sample/C02/2",
    from: { name: "Sam Ortiz", address: "U0SAMPLE2" },
    where: "Your thread in #tns-team",
    receivedAt: ago(60 * 20),
    tab: "team",
    kind: "reply",
    hat: "mgr",
    wants: "Offers to cover Dec 24–26 if Priya takes the 31st.",
    body: "I can cover Dec 24–26 escalations if Priya takes the 31st.",
    draft:
      "Thanks Sam, that works. Priya, can you confirm the 31st? I'll update the on-call sheet once you do.",
    why: ["Reply in a thread you started", "On-call sheet still has Dec 24–31 empty"],
  },
  {
    id: "sample-lena",
    source: "gmail",
    sourceRef: "sample-thread-lena",
    from: { name: "Lena Brooks", address: "lena@example.com" },
    where: "Growth",
    receivedAt: ago(60 * 50),
    tab: "teams",
    kind: "reply",
    hat: "pmOther",
    wants: "Needs your call on soft vs hard block for host verification.",
    body: "Following up from the sync: we need a decision on soft vs hard block for unverified hosts so design can finish by Friday. What's your take?",
    draft:
      "Hi Lena, let's go with a soft block for existing hosts and a hard block for new signups. That keeps current listings live while we catch up on reviews. I'll put the reasoning in the PRD today.",
    why: ["You said the same in the Growth sync"],
    remindIfNoReply: true,
  },
  {
    id: "sample-alex",
    source: "slack",
    sourceRef: "sample/D03/3",
    from: { name: "Alex Kim", address: "U0SAMPLE3" },
    where: "Direct message",
    receivedAt: ago(60 * 3),
    tab: "other",
    kind: "reply",
    wants: "Asks if the fraud QA staging access is still needed.",
    body: "Do you still need staging access for the fraud QA run? I can set it up today.",
    draft: "Yes please, today would be great. Thanks Alex!",
    why: ["You asked for staging access last week"],
  },
  {
    id: "sample-fyi-stripe",
    source: "gmail",
    sourceRef: "sample-thread-stripe",
    from: { name: "Stripe", address: "notifications@stripe.example" },
    where: "Stripe",
    receivedAt: ago(30),
    tab: "other",
    kind: "fyi",
    wants: "Weekly dispute summary: 14 new, 3 won",
    body: "Your weekly dispute summary is ready.",
    draft: "",
  },
  {
    id: "sample-fyi-calendar",
    source: "gmail",
    sourceRef: "sample-thread-calendar",
    from: { name: "Google Calendar", address: "calendar@example.com" },
    where: "Calendar",
    receivedAt: ago(45),
    tab: "other",
    kind: "fyi",
    wants: "Growth sync moved to 1:30pm",
    body: "The Growth and T&S sync was moved to 1:30pm.",
    draft: "",
  },
];

const filePath = NodePath.join(baseDir, "lazos", REPLIES_FILE_NAME);
const existing = NodeFS.existsSync(filePath) ? NodeFS.readFileSync(filePath, "utf8") : "";
const file = parseRepliesFile(existing);
if (file === null) {
  console.error(`${filePath} isn't a valid replies file; leaving it untouched.`);
  process.exit(1);
}
const stamp = new Date(now).toISOString();
const replies = { ...file.replies };
for (const sample of samples) replies[sample.id] = upsertReply(replies[sample.id], sample, stamp);
NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
NodeFS.writeFileSync(filePath, serializeRepliesFile({ ...file, replies }));
console.log(`Wrote ${samples.length} sample replies to ${filePath}`);
