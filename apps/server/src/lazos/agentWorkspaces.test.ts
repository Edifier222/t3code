import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { ReplyAgentResolution } from "../mcp/toolkits/lazos/tools.ts";
import { lazosAgentSettings, trustClaudeProjects } from "./agentWorkspaces.ts";

it("lets each mail agent use only its own tools", () => {
  const inbox = lazosAgentSettings("inbox");
  expect(inbox.permissions.allow).toEqual([
    "mcp__claude_ai_Gmail__search_threads",
    "mcp__claude_ai_Gmail__get_thread",
    "mcp__claude_ai_Gmail__get_message",
    "mcp__t3-code__lazos_replies_list",
    "mcp__t3-code__lazos_reply_upsert",
    "mcp__t3-code__lazos_reply_resolve",
  ]);
  expect(inbox.permissions.deny).toEqual(
    expect.arrayContaining([
      "Bash",
      "Write",
      "WebFetch",
      "Task",
      "mcp__claude_ai_Gmail__reply",
      "mcp__claude_ai_Gmail__send_message",
      "mcp__claude_ai_Gmail__forward",
      "mcp__claude_ai_Gmail__update_message_labels",
      "mcp__claude_ai_Slack",
      "mcp__t3-code__lazos_reply_send_report",
      "mcp__t3-code__lazos_gmail_setup",
      "mcp__t3-code__t3_thread_launch",
      "mcp__t3-code__request_secret",
    ]),
  );

  const send = lazosAgentSettings("send");
  expect(send.permissions.allow).toEqual([
    "mcp__claude_ai_Gmail__get_thread",
    "mcp__claude_ai_Gmail__get_message",
    "mcp__claude_ai_Gmail__reply",
    "mcp__claude_ai_Gmail__update_message_labels",
    "mcp__t3-code__lazos_reply_send_report",
  ]);
  expect(send.permissions.deny).toEqual(
    expect.arrayContaining([
      "mcp__claude_ai_Gmail__search_threads",
      "mcp__claude_ai_Gmail__trash_thread",
      "mcp__t3-code__lazos_reply_resolve",
      "mcp__t3-code__lazos_reply_upsert",
    ]),
  );
  for (const settings of [inbox, send])
    expect(
      settings.permissions.allow.filter((rule) => settings.permissions.deny.includes(rule)),
    ).toEqual([]);
});

it("lets an agent only mark a reply answered, never approve or rewrite it", () => {
  const decode = Schema.decodeUnknownOption(ReplyAgentResolution);
  expect(decode({ id: "gmail:t1", action: "answered" })._tag).toBe("Some");
  for (const action of ["approve", "retry", "edit", "reopen", "snooze", "dismiss"])
    expect(decode({ id: "gmail:t1", action })._tag).toBe("None");
  expect(decode({ id: "gmail:t1", action: "answered", draft: "Sure!" })).toEqual(
    decode({ id: "gmail:t1", action: "answered" }),
  );
});

it("trusts only the LazOS folders in Claude's config and keeps everything else", () => {
  const before = JSON.stringify({
    theme: "dark",
    projects: { "/work": { hasTrustDialogAccepted: true, history: [1] }, "/a": { x: 1 } },
  });
  const after = JSON.parse(trustClaudeProjects(before, ["/a", "/b"]) ?? "null");
  expect(after).toEqual({
    theme: "dark",
    projects: {
      "/work": { hasTrustDialogAccepted: true, history: [1] },
      "/a": { x: 1, hasTrustDialogAccepted: true },
      "/b": { hasTrustDialogAccepted: true },
    },
  });
  expect(trustClaudeProjects(JSON.stringify(after), ["/a", "/b"])).toBeNull();
  expect(trustClaudeProjects("not json", ["/a"])).toBeNull();
  expect(trustClaudeProjects("[]", ["/a"])).toBeNull();
});
