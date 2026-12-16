import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { ReplyAgentResolution } from "../mcp/toolkits/lazos/tools.ts";
import { lazosAgentSettings } from "./agentWorkspaces.ts";

it("lets each mail agent use only its own tools", () => {
  const inbox = lazosAgentSettings("inbox", { aboutMePath: "/home/me/.t3/lazos/about-me.md" });
  expect(inbox.permissions.allow).toEqual([
    "mcp__claude_ai_Gmail__search_threads",
    "mcp__claude_ai_Gmail__get_thread",
    "mcp__claude_ai_Gmail__get_message",
    "mcp__t3-code__lazos_replies_list",
    "mcp__t3-code__lazos_reply_upsert",
    "mcp__t3-code__lazos_reply_resolve",
    "Read(//home/me/.t3/lazos/about-me.md)",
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

  const send = lazosAgentSettings("send", { aboutMePath: "/home/me/.t3/lazos/about-me.md" });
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
