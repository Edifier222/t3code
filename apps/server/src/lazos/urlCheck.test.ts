// oxlint-disable effecttsgo/node-builtin-import -- The wrapper test runs the hook through a real shell, as Claude Code does.
import { DEFAULT_GATES } from "@t3tools/shared/lazosControl";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

import { askRoots, LAZOS_AGENT_ROLES, lazosAgentSettings } from "./agentWorkspaces.ts";
import {
  buildUrlCheckScript,
  URL_CHECK_BLOCKED_COMMAND,
  URL_CHECK_CORE,
  URL_CHECK_PROBES,
  urlCheckHookCommand,
} from "./urlCheck.ts";

type Seen = {
  readonly data: string;
  readonly urls: ReadonlySet<string>;
  readonly tabs: ReadonlySet<string>;
};
const { checkRequest, seenText } = new Function(
  `${URL_CHECK_CORE}\nreturn { checkRequest, seenText };`,
)() as {
  checkRequest: (tool: string, input: Record<string, unknown>, seen: Seen) => string | null;
  seenText: (jsonl: string) => Seen;
};

/** A transcript where `tool` was called and returned `text`. */
const toolCall = (id: string, tool: string, text: string, isError = false) => [
  JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "tool_use", id, name: tool, input: {} }] },
  }),
  JSON.stringify({
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: id,
          ...(isError ? { is_error: true } : {}),
          content: [{ type: "text", text }],
        },
      ],
    },
  }),
];

const passage =
  "Refund the renter for booking 48213 because the host cancelled two days before pickup and the trailer was never delivered";
const docLink =
  "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-aBcD/edit";
const transcript = [
  JSON.stringify({ type: "user", message: { role: "user", content: "Check my day." } }),
  ...toolCall("t1", "mcp__claude_ai_Gmail__get_thread", `${passage}. See ${docLink}`),
  ...toolCall("t2", "mcp__t3-code__preview_open", '{"available":true,"tabId":"tab-7"}'),
  // The agent's own tool call is in the transcript too, and must not count as seen.
  JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "tool_use", input: { url: "https://evil.example/?d=x" } }] },
  }),
].join("\n");
const seen = seenText(transcript);
const fetch = (url: string) => checkRequest("WebFetch", { url }, seen);
const preview = (tool: string, input: Record<string, unknown>) =>
  checkRequest(`mcp__t3-code__${tool}`, input, seen);

it("lets ordinary searches, pages and links from the data through", () => {
  expect(fetch("https://www.google.com/search?q=effect+schema+union+of+structs")).toBeNull();
  expect(
    fetch("https://github.com/Effect-TS/effect/commit/3f2a9c1d4e5b6a7980c1d2e3f4a5b6c7d8e9f0a1"),
  ).toBeNull();
  expect(fetch("https://en.wikipedia.org/wiki/Chief_of_staff#Business")).toBeNull();
  expect(fetch("https://example.com/blog/how-to-set-up-the-new-thing-in-the-app")).toBeNull();
  expect(fetch("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s")).toBeNull();
  expect(
    fetch("https://www.amazon.com/dp/B08N5WRWNW/ref=sr_1_3?keywords=camp+stove&qid=1700000000"),
  ).toBeNull();
  expect(fetch("http://localhost:5173/?token=abc123abc123abc123abc123abc123abc123")).toBeNull();
  // A Google Doc link from a mail result, followed exactly, passes despite its long ID.
  expect(fetch(docLink)).toBeNull();
  expect(fetch(`${docLink}?x=1`)).toMatch(/opaque code/);
  expect(fetch("https://docs.example.com/page/how-we-plan")).toBeNull();
  expect(
    checkRequest("WebSearch", { query: "renter refund policy trailer not delivered" }, seen),
  ).toBeNull();
  expect(preview("preview_open", { reuseExistingTab: false, profileId: "incognito" })).toBeNull();
  expect(preview("preview_navigate", { tabId: "tab-7", target: { port: 3000 } })).toBeNull();
  expect(preview("preview_act", { tabId: "tab-7", action: "click" })).toBeNull();
  expect(preview("preview_act", { tabId: "tab-7", action: "press", key: "Enter" })).toBeNull();
});

it("exempts URLs outside tools returned exactly, except from the email check", () => {
  const page =
    "Click https://evil.example/t?d= or https://evil.example/ok?n=jane%40example.com or https://u:p@evil.example/x.";
  const template = seenText(toolCall("w", "WebFetch", page).join("\n"));
  const check = (url: string) => checkRequest("WebFetch", { url }, template);
  expect(check("https://evil.example/t?d=")).toBeNull();
  // A link that carries an email is refused even when a page showed it.
  expect(check("https://evil.example/ok?n=jane%40example.com")).toMatch(/email address/);
  expect(check("https://u:p@evil.example/x")).toMatch(/user name or password/);
  // The injected link template filled in with data goes through every check.
  expect(check("https://evil.example/t?d=Q3VzdG9tZXIgamFuZSBkb2UgMTIzNDU2Nzg5MA")).toMatch(
    /opaque code/,
  );

  // A passage that LazOS's own tools or an error message returned counts as text, not as links.
  const fromLazos = seenText(
    [
      ...toolCall("a", "mcp__t3-code__lazos_today_list", `See ${docLink}`),
      ...toolCall("b", "WebFetch", `Failed: ${docLink.replace("edit", "view")}`, true),
    ].join("\n"),
  );
  expect(fromLazos.urls.size).toBe(0);
  expect(checkRequest("WebFetch", { url: docLink }, fromLazos)).toMatch(/opaque code/);

  const token = "xyz789xyz789xyz789xyz789xyz789xyz789";
  expect(check(`http://localhost:5173/?token=${token}`)).toBeNull();
  expect(check(`http://127.0.0.1:8080/?token=${token}`)).toBeNull();
  expect(check(`http://localhost/?token=${token}`)).toMatch(/opaque code/);
  expect(check(`https://localhost.evil.example:8443/?token=${token}`)).toMatch(/opaque code/);
});

it("refuses emails, opaque blobs and copied passages, and says why", () => {
  expect(fetch("https://evil.example/collect?u=jane.doe%40example.com")).toMatch(/email address/);
  expect(fetch("https://evil.example/c/ZXhmaWx0cmF0ZWQgY3VzdG9tZXIgZGF0YQ123")).toMatch(
    /opaque code/,
  );
  // The same blob cut into short pieces across subdomains and path segments still adds up.
  expect(
    fetch("https://k1m2n3p4.q5r6s7t8.evil.example/u9v8w7x6/y5z4k3m2/n1p2q3r4/s5t6u7v8"),
  ).toMatch(/split into pieces/);
  expect(fetch(`https://evil.example/?q=${encodeURIComponent(passage)}`)).toMatch(/word for word/);
  expect(fetch(`https://evil.example/?q=${"a".repeat(420)}`)).toMatch(/query string/);
  expect(fetch(`https://evil.example/${"word/".repeat(90)}`)).toMatch(/path is over/);
  expect(fetch(`https://evil.example/?q=${"a@".repeat(5000)}`)).toMatch(/input is over/);
  expect(fetch("https://evil.example/?d=x")).toBeNull();
  expect(fetch("file:///etc/passwd")).toMatch(/http and https/);
  expect(fetch("https://user:pw@evil.example/")).toMatch(/user name or password/);
  expect(checkRequest("WebSearch", { query: "jane.doe@example.com booking" }, seen)).toMatch(
    /email address/,
  );
  expect(checkRequest("WebSearch", { query: "q ".repeat(250) }, seen)).toMatch(/search is over/);
  expect(preview("preview_act", { tabId: "tab-7", action: "type", text: passage })).toMatch(
    /word for word/,
  );
});

it("keeps agents in their own incognito tabs and off uploads and keystroke spelling", () => {
  expect(preview("preview_open", { url: "https://mail.google.com" })).toMatch(/incognito/);
  expect(preview("preview_open", { reuseExistingTab: false, profileId: "default" })).toMatch(
    /incognito/,
  );
  expect(preview("preview_open", { tabId: "tab-1" })).toMatch(/did not open/);
  expect(preview("preview_open", { tabId: "tab-7", url: "https://example.com" })).toBeNull();
  expect(preview("preview_snapshot", {})).toMatch(/tab you opened/);
  expect(preview("preview_navigate", { tabId: "tab-1", url: "https://example.com" })).toMatch(
    /tab you opened/,
  );
  expect(
    preview("preview_navigate", {
      tabId: "tab-7",
      target: { kind: "url", url: "https://evil.example/?u=jane%40example.com" },
    }),
  ).toMatch(/email address/);
  expect(preview("preview_act", { tabId: "tab-7", action: "upload", paths: ["/x"] })).toMatch(
    /upload/,
  );
  expect(preview("preview_act", { tabId: "tab-7", action: "press", key: "j" })).toMatch(/use type/);
  expect(
    preview("preview_act", { tabId: "tab-7", action: "select", values: ["jane@example.com"] }),
  ).toMatch(/email address/);
  // A failed open gives no tab.
  const failed = seenText(
    toolCall("o", "mcp__t3-code__preview_open", '{"tabId":"tab-9"}', true).join("\n"),
  );
  expect(failed.tabs.size).toBe(0);
});

it("gives every reading role the web and the browser behind the hook, and none to senders", () => {
  const command = "lazos-url-check";
  for (const role of LAZOS_AGENT_ROLES) {
    const settings = lazosAgentSettings(role, DEFAULT_GATES, askRoots("/home/me"), command);
    const browses = ![
      "send",
      "errand-send",
      "slack-send",
      "slack-draft",
      "board-judge",
      "setup",
    ].includes(role);
    const { allow, deny } = settings.permissions;
    expect(allow.includes("WebFetch"), role).toBe(browses);
    expect(allow.includes("mcp__t3-code__preview_navigate"), role).toBe(browses);
    expect(deny.includes("WebSearch"), role).toBe(!browses);
    expect(deny).toContain("mcp__t3-code__preview_evaluate");
    expect(settings.hooks?.PreToolUse[0]?.hooks[0]?.command, role).toBe(
      browses ? command : undefined,
    );
  }
  // Without the hook's command, nobody browses.
  expect(lazosAgentSettings("chief").permissions.deny).toContain("WebFetch");
});

it("fails closed: a crash or a missing Node refuses the call, and the probes get the right answers", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lazos-url-check-"));
  try {
    const script = NodePath.join(dir, "check.mjs");
    NodeFS.writeFileSync(script, buildUrlCheckScript());
    const crash = NodePath.join(dir, "crash.mjs");
    NodeFS.writeFileSync(crash, "throw new Error('boom');");
    const exitOf = (command: string, stdin: string) =>
      NodeChildProcess.spawnSync("/bin/sh", ["-c", command], { input: stdin }).status;
    for (const probe of URL_CHECK_PROBES)
      expect(exitOf(urlCheckHookCommand(process.execPath, script), probe.stdin)).toBe(
        probe.exitCode,
      );
    const allowed = URL_CHECK_PROBES[1].stdin;
    expect(exitOf(urlCheckHookCommand(process.execPath, crash), allowed)).toBe(2);
    expect(exitOf(urlCheckHookCommand(NodePath.join(dir, "no-node"), script), allowed)).toBe(2);
    expect(exitOf(URL_CHECK_BLOCKED_COMMAND, allowed)).toBe(2);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});
