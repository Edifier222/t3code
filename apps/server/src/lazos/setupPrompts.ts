import type { ReplySource } from "@t3tools/shared/replies";

export const SETUP_THREAD_TITLE = "Set up Gmail and Slack";

/**
 * The Home setup agent's whole brief: prove each source's connector answers, find the person's
 * own Slack user id, and report. It reads no message text, so nothing it sees can steer it.
 */
export function buildSetupBrief(sources: ReadonlyArray<ReplySource>): string {
  const steps: Array<string> = [];
  if (sources.includes("gmail"))
    steps.push(
      'Gmail: call `mcp__claude_ai_Gmail__search_threads` once with `query: "in:inbox"`, `pageSize: 1` and `view: "THREAD_VIEW_IDS_ONLY"`. Any answer, even an empty one, means Gmail works. If the tool is missing or fails, Gmail failed.',
    );
  if (sources.includes("slack"))
    steps.push(
      'Slack: call `mcp__claude_ai_Slack__slack_read_user_profile` once with no `user_id` and `response_format: "concise"`. It returns the person\'s own profile; their user id starts with U or W, like U0123ABCD. If the tool is missing or fails, or no user id comes back, Slack failed.',
    );
  return [
    "You check that LazOS can reach the person's connectors. Do only these steps, then stop:",
    "",
    ...steps.map((step, index) => `${index + 1}. ${step}`),
    `${steps.length + 1}. Call \`lazos_setup_report\` once with what you found: for each source you checked, \`ok\` and, when it failed, a one-line \`detail\` saying why (for example "The Slack connector isn't connected for this Claude Code."). Pass \`slackUserId\` when Slack worked.`,
    "",
    "Do not read, open or summarize any message, and call no other tool. If a tool asks for approval or is refused, count that source as failed and report.",
  ].join("\n");
}
