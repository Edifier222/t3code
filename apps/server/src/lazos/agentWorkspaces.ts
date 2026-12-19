import {
  DEFAULT_GATES,
  GATE_KINDS,
  type GateRules,
  type LazosGateKind,
} from "@t3tools/shared/lazosControl";

import { URL_CHECK_TOOLS } from "./urlCheck.ts";

/**
 * The folders LazOS's mail and Slack agents run in. All read untrusted messages, so each folder's
 * Claude project settings allow only the tools its role needs and deny the dangerous rest; anything
 * else asks the person, since all run in approval-required mode. Deny beats allow in Claude Code,
 * including T3's own pre-approval of its MCP tools.
 */
export type LazosAgentRole =
  | "inbox"
  | "send"
  | "errand-send"
  | "slack-inbox"
  | "slack-send"
  | "slack-draft"
  | "polish"
  | "github"
  | "meeting-prep"
  | "look-around"
  | "templates"
  | "ask"
  | "sprint-watch"
  | "projects"
  | "board-judge"
  | "brain-review"
  | "chief"
  | "chief-chat"
  | "setup";

export const LAZOS_AGENT_ROLES: ReadonlyArray<LazosAgentRole> = [
  "inbox",
  "send",
  "errand-send",
  "slack-inbox",
  "slack-send",
  "slack-draft",
  "polish",
  "github",
  "meeting-prep",
  "look-around",
  "templates",
  "ask",
  "sprint-watch",
  "projects",
  "board-judge",
  "brain-review",
  "chief",
  "chief-chat",
  "setup",
];
export const LAZOS_AGENTS_DIR = "agents";

/** Claude Code's names for the claude.ai Gmail and Slack connectors and T3's own MCP server. */
const GMAIL_SERVER = "mcp__claude_ai_Gmail";
const SLACK_SERVER = "mcp__claude_ai_Slack";
const gmail = (tool: string) => `${GMAIL_SERVER}__${tool}`;
const slack = (tool: string) => `${SLACK_SERVER}__${tool}`;
const t3 = (tool: string) => `mcp__t3-code__${tool}`;

const GMAIL_TOOLS = [
  "apply_sensitive_message_label",
  "apply_sensitive_thread_label",
  "create_draft",
  "create_label",
  "delete_draft",
  "delete_label",
  "download_gmail_attachment",
  "forward",
  "get_draft",
  "get_message",
  "get_thread",
  "label_message",
  "label_thread",
  "list_drafts",
  "list_labels",
  "mark_message_spam",
  "mark_thread_spam",
  "reply",
  "search_threads",
  "send_message",
  "trash_message",
  "trash_thread",
  "unlabel_message",
  "unlabel_thread",
  "unmark_message_spam",
  "unmark_thread_spam",
  "untrash_message",
  "untrash_thread",
  "update_draft",
  "update_label",
  "update_message_labels",
] as const;

const SLACK_TOOLS = [
  "slack_add_list_comment",
  "slack_add_list_record",
  "slack_add_reaction",
  "slack_complete_file_upload",
  "slack_create_canvas",
  "slack_create_conversation",
  "slack_create_list",
  "slack_get_file_upload_url",
  "slack_get_reactions",
  "slack_list_channel_members",
  "slack_list_user_channels",
  "slack_read_canvas",
  "slack_read_channel",
  "slack_read_file",
  "slack_read_list",
  "slack_read_list_comments",
  "slack_read_thread",
  "slack_read_user_profile",
  "slack_schedule_message",
  "slack_search_channels",
  "slack_search_emojis",
  "slack_search_public",
  "slack_search_public_and_private",
  "slack_search_users",
  "slack_send_message",
  "slack_send_message_draft",
  "slack_update_canvas",
  "slack_update_list",
  "slack_update_list_comment",
  "slack_update_list_record",
] as const;

const calendarTool = (tool: string) => `mcp__claude_ai_Google_Calendar__${tool}`;
const granolaTool = (tool: string) => `mcp__claude_ai_Granola__${tool}`;

/** Every Calendar and Granola tool: a role gets the read tools it names, and the rest are denied. */
const CALENDAR_GRANOLA_TOOLS = [
  ...[
    "create_event",
    "delete_event",
    "get_event",
    "list_calendars",
    "list_events",
    "respond_to_event",
    "search_events",
    "suggest_time",
    "update_event",
  ].map(calendarTool),
  ...[
    "add_note_to_folder",
    "create_folder",
    "create_meeting_note_from_transcript",
    "generate_summary",
    "get_account_info",
    "get_agent_brief",
    "get_meeting_attachment",
    "get_meeting_transcript",
    "get_meetings",
    "list_meeting_folders",
    "list_templates",
    "remove_note_from_folder",
    "search_meetings",
    "search_transcripts",
    "sign_out",
    "update_folder",
    "update_meeting_title",
    "update_private_notes",
    "update_summary",
  ].map(granolaTool),
];

/** Read-only Calendar and Granola for the Today roles: events, meeting notes and what was said. */
const TODAY_READS = [
  calendarTool("list_events"),
  calendarTool("get_event"),
  calendarTool("search_events"),
  granolaTool("search_meetings"),
  granolaTool("get_meetings"),
  granolaTool("search_transcripts"),
];

/** Every tool T3's MCP server offers. A test fails when one is added without a decision here. */
export const T3_MCP_TOOLS: ReadonlyArray<string> = [
  "preview_dialog",
  "preview_status",
  "preview_open",
  "preview_navigate",
  "preview_resize",
  "preview_set_appearance",
  "preview_act",
  "preview_evaluate",
  "preview_wait_for",
  "preview_recording_start",
  "preview_recording_stop",
  "preview_snapshot",
  "orchestrator_capabilities",
  "delegate_task",
  "task_status",
  "task_cancel",
  "t3_workflow_stop",
  "t3_background_wait",
  "schedule_task",
  "list_scheduled_tasks",
  "delete_scheduled_task",
  "request_secret",
  "create_threads",
  "t3_thread_list",
  "t3_thread_read",
  "t3_thread_update",
  "t3_thread_send",
  "t3_thread_wait",
  "t3_thread_interrupt",
  "t3_thread_force_stop",
  "t3_environment_links",
  "t3_environment_link",
  "t3_environment_unlink",
  "t3_thread_handoff",
  "run_scheduled_task_now",
  "t3_thread_search",
  "t3_thread_configure",
  "t3_thread_transfer",
  "t3_thread_organize",
  "t3_thread_group",
  "t3_pending_request",
  "t3_queue",
  "t3_submit_output",
  "t3_workflow",
  "t3_attachment_prepare_upload",
  "t3_attachment_discard",
  "t3_thread_send_attachments",
  "t3_thread_launch",
  "t3_thread_import",
  "t3_project_list",
  "t3_project_read",
  "t3_project_create",
  "t3_project_update",
  "t3_project_delete",
  "t3_project_clone",
  "t3_feedback",
  "t3_environment_read",
  "t3_environment_preferences_update",
  "t3_mcp_servers_read",
  "t3_mcp_server_update",
  "t3_theme_read",
  "t3_theme_set",
  "t3_preview_list",
  "t3_preview_close",
  "t3_worktree_handoff",
  "t3_worktree_status",
  "t3_worktree_list",
  "t3_board_list",
  "t3_board_create",
  "t3_board_move",
  "lazos_replies_list",
  "lazos_reply_upsert",
  "lazos_reply_resolve",
  "lazos_reply_send_report",
  "lazos_reply_draft_update",
  "lazos_gmail_setup",
  "lazos_slack_setup",
  "lazos_setup_report",
  "lazos_meeting_prep_schedule",
  "lazos_brain_search",
  "lazos_brain_get",
  "lazos_brain_propose",
  "lazos_today_list",
  "lazos_today_propose",
  "lazos_today_meetings",
  "lazos_errand_create",
  "lazos_errands_list",
  "lazos_answer_save",
  "lazos_answers_search",
  "lazos_sop_search",
  "lazos_sop_read",
  "lazos_projects_list",
  "lazos_project_propose",
  "lazos_watch_report",
  "lazos_record_list",
  "lazos_record_impact_propose",
  "lazos_chief_feed",
  "lazos_chief_post",
  "lazos_chief_act",
  "link_pull_request",
  "link_pull_requests",
  "unlink_pull_request",
  "unlink_pull_requests",
  "list_thread_pull_requests",
  "watch_pull_request",
  "unwatch_pull_request",
  "write_pull_request_guides",
  "read_pull_request_guide",
  "pull_request_read",
  "pull_request_list",
  "pull_request_create",
  "pull_request_update",
  "pull_request_respond",
  "pull_request_review",
  "pull_request_merge",
  "ci_logs",
  "ci_rerun",
  "list_issues",
  "read_issue",
  "create_issue",
  "comment_on_issue",
  "set_issue_state",
  "link_issue",
  "unlink_issue",
  "list_thread_issues",
  "device_list",
  "device_open",
  "device_close",
  "device_screenshot",
  "send_to_user",
  "html_render",
  "html_preview",
];

/** Inbox roles fill Replies and read the Brain for who-is-who; Brain changes only wait for review. */
const INBOX_T3_TOOLS = [
  "lazos_replies_list",
  "lazos_reply_upsert",
  "lazos_reply_resolve",
  "lazos_brain_search",
  "lazos_brain_get",
  "lazos_brain_propose",
] as const;

const internal = (tool: string) => `mcp__claude_ai_Outdoorsy_Internal_MCP__${tool}`;
const jira = (tool: string) => `mcp__claude_ai_Atlassian_MCP__${tool}`;

const INTERNAL_TOOLS = [
  "admin_search",
  "api_get",
  "classify_coachnet_invoice",
  "clear_login_lockout",
  "cortex_get_entity",
  "cortex_list_entities",
  "cortex_retrieve_context",
  "cortex_store_context",
  "fraud_link_graph",
  "get_booking",
  "get_booking_handoff",
  "get_booking_transactions",
  "get_conversation_messages",
  "get_payout_history",
  "get_transaction_gateway_interactions",
  "get_user",
  "incomplete_checkouts",
  "iterable_campaigns",
  "iterable_list_size",
  "iterable_lists",
  "iterable_project_config",
  "iterable_templates",
  "iterable_user_fields",
  "list_claims",
  "list_idle_in_transaction",
  "list_payout_issues",
  "mcp_user_get",
  "mcp_user_upsert",
  "myles_binds",
  "myles_engagement",
  "myles_lead_bind_rate",
  "outdoorsy_booking_seal_rate",
  "outdoorsy_cancellation_rate",
  "outdoorsy_gross_revenue",
  "reconcile_coachnet_invoice",
  "redshift_query",
  "redshift_roamly_query",
  "redshift_roamly_schema",
  "redshift_schema",
  "ride_auto_booking_seal_rate",
  "rv_episodic_loss_ratio",
  "search_bookings",
  "search_get",
  "search_users",
  "slack_list_channels",
  "slack_read_messages",
  "slack_send_message",
  "summarize_booking",
  "summarize_user",
  "terminate_idle_in_transaction",
  "wheelbase_direct_gross_bookings",
  "wheelbase_rv_episodic_attach_rate",
  "wheelbase_saas_arr",
  "wiki_list",
  "wiki_read",
  "wiki_search",
].map(internal);

const ATLASSIAN_TOOLS = [
  "addGraphContext",
  "addOrEditJiraIssueComment",
  "atlassianHome",
  "atlassianUserInfo",
  "createConfluenceContent",
  "createJiraIssue",
  "discover",
  "editJiraIssue",
  "executeDestructive",
  "executeRead",
  "executeWrite",
  "getAccessibleAtlassianResources",
  "getCollaborators",
  "getConfluenceContent",
  "getGraphContext",
  "getGraphObject",
  "getJiraIssue",
  "getLoomObjectsContent",
  "getPeopleInfo",
  "getWorkActivity",
  "getWorkPortfolio",
  "listJiraIssueComments",
  "resolveConfluenceAccessLink",
  "search",
  "searchConfluence",
  "searchJiraIssuesUsingJql",
  "showConfluenceEditor",
  "transitionJiraIssue",
  "updateConfluenceContent",
].map(jira);

/** The Ask thread's read-only research sources: Redshift, the wiki and Jira. */
const ASK_READS = [
  ...["redshift_schema", "redshift_query", "redshift_roamly_schema", "redshift_roamly_query"].map(
    internal,
  ),
  ...["wiki_search", "wiki_read", "wiki_list"].map(internal),
  ...[
    "getAccessibleAtlassianResources",
    "atlassianUserInfo",
    "searchJiraIssuesUsingJql",
    "getJiraIssue",
    "listJiraIssueComments",
  ].map(jira),
];

/** Read-only Jira for the sprint Watch: find the site, then search and read issues. */
const JIRA_READS = [
  "getAccessibleAtlassianResources",
  "atlassianUserInfo",
  "searchJiraIssuesUsingJql",
  "getJiraIssue",
].map(jira);

/** The Projects review reads Jira with comments and the Slack threads a Problem links. */
const PROJECTS_READS = [...JIRA_READS, jira("listJiraIssueComments")];

/**
 * Deny by default for roles that read and must not leak: every other tool on the servers they
 * read from, and every other claude.ai connector as a whole. A connector added later and missing
 * here still asks first.
 */
const deniedBesides = (reads: ReadonlyArray<string>) => [
  ...[...INTERNAL_TOOLS, ...ATLASSIAN_TOOLS].filter((tool) => !reads.includes(tool)),
  ...[
    "Airtable",
    "Amplitude",
    "Asana",
    "BambooHR",
    "Booking_com",
    "Canva",
    "Claude_Data",
    "Claude_Docs",
    "Close",
    "Cube",
    "Datadog",
    "Docusign",
    "Drata",
    "Expedia",
    "Figma",
    "Framer",
    "Google_Docs",
    "Google_Drive",
    "Google_Sheets",
    "Google_Slides",
    "Higgsfield",
    "Hobbes",
    "HubSpot",
    "Microsoft_365",
    "Mixpanel",
    "NetSuite",
    "Notion",
    "Numeric",
    "Outdoorsy",
    "Outdoorsy_Artifacts",
    "Outdoorsy_Growthbook",
    "PayPal",
    "Pics_io",
    "PostHog",
    "Postman",
    "Ramp",
    "Ride",
    "Ryze",
    "Stripe",
  ].map((server) => `mcp__claude_ai_${server}`),
  "mcp__claude-artifacts",
];

/** Where the Ask thread may read code, and the SOPs it may read only through LazOS's tools. */
export interface AskRoots {
  readonly codeRoot: string;
  readonly sopRoot: string;
}

export const askRoots = (home: string): AskRoots => ({
  codeRoot: `${home}/work`,
  sopRoot: `${home}/work/outdoorsy/trust-safety`,
});

/** Claude's rule syntax for an absolute path is `//path`. */
const readRule = (dir: string) => `Read(/${dir}/**)`;

interface RoleTools {
  readonly connector: "gmail" | "slack" | null;
  readonly allowed: ReadonlyArray<string>;
  readonly t3: ReadonlyArray<string>;
  /** Full names of other connectors' tools the role may call. */
  readonly others?: ReadonlyArray<string>;
  /**
   * Gate kinds the role carries out only after the person approved that exact action in LazOS,
   * so `approve` is already met. A role without this reads outside text and may only read and draft.
   */
  readonly executes?: ReadonlyArray<LazosGateKind>;
  /** Every connector tool besides `others` is denied, not asked. */
  readonly closed?: true;
  /** No web search, web pages or T3 browser: roles that only send or judge have no use for them. */
  readonly offline?: true;
}

// The always-on chief of staff: reads everything the person's work touches, browses, and acts
// only inside LazOS (its own tools, each with an Undo). Every gated action is denied: it drafts
// errands instead, which the person sends from Replies.
const CHIEF_TOOLS: RoleTools = {
  connector: null,
  allowed: [],
  t3: [
    "lazos_chief_feed",
    "lazos_chief_post",
    "lazos_chief_act",
    "lazos_errand_create",
    "lazos_errands_list",
    "lazos_replies_list",
    "lazos_today_list",
    "lazos_today_meetings",
    "lazos_projects_list",
    "lazos_record_list",
    "lazos_brain_search",
    "lazos_brain_get",
    "lazos_brain_propose",
    "t3_board_list",
    "t3_project_list",
    "pull_request_list",
    "pull_request_read",
  ],
  others: [
    ...["search_threads", "get_thread", "get_message"].map(gmail),
    ...[
      "slack_search_public_and_private",
      "slack_read_channel",
      "slack_read_thread",
      "slack_read_user_profile",
      "slack_search_users",
    ].map(slack),
    ...TODAY_READS,
    ...ASK_READS,
  ],
  closed: true,
};

// The person's chat with the chief: the chief's reads, but work goes out as feed entries, Board
// cards in Backlog, proposed To-dos and errands. It doesn't act alone (no `lazos_chief_act`).
const CHIEF_CHAT_TOOLS: RoleTools = {
  ...CHIEF_TOOLS,
  t3: [
    ...CHIEF_TOOLS.t3.filter((tool) => tool !== "lazos_chief_act"),
    "t3_board_create",
    "lazos_today_propose",
  ],
};

/**
 * A role allows tools from one connector only; the other connector is denied as a whole. A role
 * with no connector has both denied.
 */
const ROLE_TOOLS: Record<LazosAgentRole, RoleTools> = {
  inbox: {
    connector: "gmail",
    allowed: ["search_threads", "get_thread", "get_message"],
    t3: [...INBOX_T3_TOOLS],
  },
  send: {
    connector: "gmail",
    allowed: ["get_thread", "get_message", "reply", "update_message_labels"],
    t3: ["lazos_reply_send_report"],
    executes: ["email"],
    offline: true,
  },
  // An errand's new email, which the person approved: it can send one, and read nothing.
  "errand-send": {
    connector: "gmail",
    allowed: ["send_message"],
    t3: ["lazos_reply_send_report"],
    executes: ["email"],
    offline: true,
  },
  "slack-inbox": {
    connector: "slack",
    allowed: [
      "slack_search_public_and_private",
      "slack_read_channel",
      "slack_read_thread",
      "slack_read_user_profile",
      "slack_search_users",
      "slack_search_channels",
      "slack_list_user_channels",
    ],
    t3: [...INBOX_T3_TOOLS],
  },
  // No reads: its context holds only LazOS's brief, so no Slack text can steer where it posts.
  "slack-send": {
    connector: "slack",
    allowed: ["slack_send_message"],
    t3: ["lazos_reply_send_report"],
    executes: ["slack-message"],
    offline: true,
  },
  // Same as slack-send, but it can only save to the person's drafts, never post.
  "slack-draft": {
    connector: "slack",
    allowed: ["slack_send_message_draft"],
    t3: ["lazos_reply_send_report"],
    executes: [],
    offline: true,
  },
  // Rewrites one draft from its brief alone: no mail, no Slack, and it can change only that draft.
  polish: {
    connector: null,
    allowed: [],
    t3: ["lazos_reply_draft_update"],
  },
  // Reads only the precheck files its gate wrote in its folder; it reports in its own thread.
  github: {
    connector: null,
    allowed: [],
    t3: [],
  },
  // Read-only Calendar and Granola for one meeting; anything else asks the person.
  "meeting-prep": {
    connector: null,
    allowed: [],
    t3: [],
    others: [
      "mcp__claude_ai_Google_Calendar__get_event",
      "mcp__claude_ai_Google_Calendar__list_events",
      "mcp__claude_ai_Google_Calendar__search_events",
      "mcp__claude_ai_Granola__search_meetings",
      "mcp__claude_ai_Granola__get_meetings",
    ],
  },
  // Reads the day and proposes To-dos and Follow-ups; it may read the Brain but never change it.
  "look-around": {
    connector: null,
    allowed: [],
    t3: [
      "lazos_today_list",
      "lazos_today_propose",
      "lazos_today_meetings",
      "lazos_brain_search",
      "lazos_brain_get",
    ],
    others: TODAY_READS,
  },
  // The Today templates (1:1 prep, vendor follow-ups, T&S digest, PM weekly): the same reads, and
  // they may only propose.
  templates: {
    connector: null,
    allowed: [],
    t3: ["lazos_today_list", "lazos_today_propose", "lazos_brain_search", "lazos_brain_get"],
    others: TODAY_READS,
  },
  // The person's own pinned thread: broad reads, Slack only to find people, and no way to send
  // except an errand draft the person approves in Replies. It never reads inbound messages.
  ask: {
    connector: "slack",
    allowed: ["slack_search_users", "slack_read_user_profile"],
    t3: [
      "lazos_errand_create",
      "lazos_errands_list",
      "lazos_answer_save",
      "lazos_answers_search",
      "lazos_sop_search",
      "lazos_sop_read",
      "lazos_brain_search",
      "lazos_brain_get",
      "lazos_brain_propose",
      "lazos_today_list",
      "lazos_today_propose",
      "lazos_record_list",
      "lazos_record_impact_propose",
    ],
    others: ASK_READS,
    closed: true,
  },
  // Reads the watched sprints in Jira and reports them; it can change nothing anywhere.
  "sprint-watch": {
    connector: null,
    allowed: [],
    t3: ["lazos_projects_list", "lazos_watch_report", "lazos_brain_search", "lazos_brain_get"],
    others: JIRA_READS,
    closed: true,
  },
  // Reads each open Project's Jira issues and linked Slack threads and only proposes on it.
  projects: {
    connector: "slack",
    allowed: ["slack_read_thread", "slack_search_public_and_private"],
    t3: ["lazos_projects_list", "lazos_project_propose", "lazos_brain_search", "lazos_brain_get"],
    others: PROJECTS_READS,
    closed: true,
  },
  // The Board's goal judge reads only its brief (the card and the step's last reply) and
  // returns a verdict as data; it can change nothing anywhere.
  "board-judge": {
    connector: null,
    allowed: [],
    t3: ["t3_submit_output"],
    closed: true,
    offline: true,
  },
  // Reads recent LazOS activity and only proposes Brain notes for the person's review; it reads no
  // connector and can change nothing.
  "brain-review": {
    connector: null,
    allowed: [],
    t3: [
      "lazos_replies_list",
      "lazos_today_list",
      "lazos_projects_list",
      "lazos_record_list",
      "lazos_brain_search",
      "lazos_brain_get",
      "lazos_brain_propose",
    ],
    closed: true,
  },
  chief: CHIEF_TOOLS,
  "chief-chat": CHIEF_CHAT_TOOLS,
  // Home's one-click setup: one Gmail search and the person's own Slack profile prove both
  // connectors work, and it reports what it found. It reads no message and can change nothing.
  setup: {
    connector: null,
    allowed: [],
    t3: ["lazos_setup_report"],
    others: [gmail("search_threads"), slack("slack_read_user_profile")],
    closed: true,
    offline: true,
  },
};

const BUILTIN_DENIED = ["Bash", "Write", "Edit", "NotebookEdit", "Task", "Agent"];

/** Web search and page reading: every role but the offline ones, behind the URL check hook. */
const WEB_TOOLS = ["WebFetch", "WebSearch"];

/**
 * T3's built-in browser, for roles that browse. `preview_evaluate` runs arbitrary page script,
 * which the URL check can't see into, so it stays denied.
 */
const BROWSER_TOOLS = [
  "preview_status",
  "preview_open",
  "preview_navigate",
  "preview_snapshot",
  "preview_act",
  "preview_wait_for",
];

const atlassian = (tool: string) => `mcp__claude_ai_Atlassian_MCP__${tool}`;
const calendar = (tool: string) => `mcp__claude_ai_Google_Calendar__${tool}`;

/**
 * The tools behind each Gate kind. Gmail can't tell archiving from other label changes, so
 * archiving is held off only by the roles' own lists; trash and spam are always denied.
 */
export const GATE_TOOLS: Readonly<Record<LazosGateKind, ReadonlyArray<string>>> = {
  email: [gmail("reply"), gmail("send_message"), gmail("forward")],
  "slack-message": [slack("slack_send_message"), slack("slack_schedule_message")],
  "jira-comment": [atlassian("addOrEditJiraIssueComment")],
  "pr-comment": [
    t3("pull_request_respond"),
    t3("pull_request_review"),
    t3("comment_on_issue"),
    "Bash(gh pr comment:*)",
    "Bash(gh pr review:*)",
    "Bash(gh issue comment:*)",
  ],
  "pr-reviewer-request": [t3("pull_request_update"), "Bash(gh pr edit:*)"],
  "calendar-invite": [
    calendar("create_event"),
    calendar("update_event"),
    calendar("delete_event"),
    calendar("respond_to_event"),
  ],
  "pr-push": ["Bash(git push:*)", "Bash(gh pr create:*)", t3("pull_request_create")],
  "jira-status": [atlassian("transitionJiraIssue")],
  "board-move": [t3("t3_board_move")],
  "mark-read": [gmail("update_message_labels"), gmail("unlabel_message"), gmail("unlabel_thread")],
  "mail-delete": [
    gmail("trash_message"),
    gmail("trash_thread"),
    gmail("mark_message_spam"),
    gmail("mark_thread_spam"),
  ],
};

export interface LazosAgentSettings {
  readonly permissions: {
    readonly allow: ReadonlyArray<string>;
    readonly deny: ReadonlyArray<string>;
    readonly ask: ReadonlyArray<string>;
    readonly disableBypassPermissionsMode: "disable";
  };
  readonly hooks?: {
    readonly PreToolUse: ReadonlyArray<{
      readonly matcher: string;
      readonly hooks: ReadonlyArray<{ readonly type: "command"; readonly command: string }>;
    }>;
  };
}

/** A deny rule for a whole server or for Bash already covers this tool. */
const coveredBy = (deny: ReadonlyArray<string>, tool: string) =>
  deny.some(
    (rule) =>
      rule === tool ||
      tool.startsWith(`${rule}__`) ||
      (rule === "Bash" && tool.startsWith("Bash(")),
  );

/**
 * Applies the Gates to a role's lists. Gates only tighten a role, never widen it: `draft-only`
 * and forbidden kinds are denied, `approve` asks unless the role carries out an action the person
 * already approved in LazOS, and roles that read outside text may take no gated action at all.
 */
function applyGates(
  role: LazosAgentRole,
  rules: GateRules,
  lists: { readonly allow: ReadonlyArray<string>; readonly deny: ReadonlyArray<string> },
) {
  const { executes } = ROLE_TOOLS[role];
  const allow = [...lists.allow];
  const deny = [...lists.deny];
  const ask: string[] = [];
  for (const kind of GATE_KINDS) {
    const rule = rules[kind];
    for (const tool of GATE_TOOLS[kind]) {
      const approvedInLazos = executes?.includes(kind) === true && allow.includes(tool);
      const target =
        rule === "forbidden" || rule === "draft-only" || executes === undefined
          ? deny
          : rule === "approve" && !approvedInLazos
            ? ask
            : null;
      if (target === null) continue;
      const index = allow.indexOf(tool);
      if (index !== -1) allow.splice(index, 1);
      if (!coveredBy(deny, tool) && !target.includes(tool)) target.push(tool);
    }
  }
  return { allow, deny, ask };
}

/**
 * `.claude/settings.json` for a role's folder. Reads inside the folder need no rule. `roots` are
 * the Ask role's code and SOP folders.
 */
export function lazosAgentSettings(
  role: LazosAgentRole,
  rules: GateRules = DEFAULT_GATES,
  roots?: AskRoots,
  /** The URL check hook's command. Without it no role gets the web or the browser. */
  urlCheckCommand?: string,
): LazosAgentSettings {
  const { connector, allowed, t3: t3Allowed, others = [], closed, offline } = ROLE_TOOLS[role];
  const name = connector === "gmail" ? gmail : slack;
  const browser = offline !== true && urlCheckCommand !== undefined ? BROWSER_TOOLS : [];
  const t3Tools = [...t3Allowed, ...browser];
  const reads = [...allowed.map(name), ...others];
  // A connector the role reads from loses only its other tools; one it never reads is denied whole.
  const connectorDeny = (server: string, tools: ReadonlyArray<string>) =>
    reads.some((tool) => tool.startsWith(`${server}__`))
      ? tools.map((tool) => `${server}__${tool}`).filter((tool) => !reads.includes(tool))
      : [server];
  const { allow, deny, ask } = applyGates(role, rules, {
    allow: [...reads, ...(browser.length > 0 ? WEB_TOOLS : []), ...t3Tools.map(t3)],
    deny: [
      ...BUILTIN_DENIED,
      ...(browser.length > 0 ? [] : WEB_TOOLS),
      ...connectorDeny(GMAIL_SERVER, GMAIL_TOOLS),
      ...connectorDeny(SLACK_SERVER, SLACK_TOOLS),
      ...CALENDAR_GRANOLA_TOOLS.filter((tool) => !others.includes(tool)),
      ...T3_MCP_TOOLS.filter((tool) => !t3Tools.includes(tool)).map(t3),
    ],
  });
  if ((role === "ask" || role === "chief" || role === "chief-chat") && roots !== undefined) {
    allow.push(readRule(roots.codeRoot));
    // SOPs only through lazos_sop_*, which marks the thread so it can't start errands.
    deny.push(
      readRule(roots.sopRoot),
      readRule(`${roots.codeRoot}/personal`),
      `Read(/${roots.codeRoot}/**/.env)`,
      `Read(/${roots.codeRoot}/**/.env.*)`,
      "Read(**/.env)",
      "Read(**/.env.*)",
    );
  }
  if (closed === true) deny.push(...deniedBesides(others).filter((tool) => !coveredBy(deny, tool)));
  return {
    permissions: {
      allow,
      deny,
      ask,
      // Even if the person switches a thread here to Full access, nothing skips these rules.
      disableBypassPermissionsMode: "disable",
    },
    ...(browser.length > 0 && urlCheckCommand !== undefined
      ? {
          hooks: {
            PreToolUse: [
              {
                matcher: URL_CHECK_TOOLS.join("|"),
                hooks: [{ type: "command" as const, command: urlCheckCommand }],
              },
            ],
          },
        }
      : {}),
  };
}

export function serializeLazosAgentSettings(settings: LazosAgentSettings): string {
  return `${JSON.stringify(settings, null, 2)}\n`;
}

/**
 * Claude Code ignores a folder's `permissions.allow` until the folder is trusted, so each role
 * folder gets `hasTrustDialogAccepted` in Claude's own `.claude.json`. Returns the new contents,
 * or `null` when nothing changes or the file isn't a JSON object (never overwrite what we can't read).
 */
export function trustClaudeProjects(
  contents: string,
  folders: ReadonlyArray<string>,
): string | null {
  let config: unknown;
  try {
    config = JSON.parse(contents);
  } catch {
    return null;
  }
  if (typeof config !== "object" || config === null || Array.isArray(config)) return null;
  const root = config as Record<string, unknown>;
  const projects =
    typeof root.projects === "object" && root.projects !== null && !Array.isArray(root.projects)
      ? (root.projects as Record<string, unknown>)
      : {};
  let changed = false;
  const next: Record<string, unknown> = { ...projects };
  for (const folder of folders) {
    const entry = projects[folder];
    const current =
      typeof entry === "object" && entry !== null && !Array.isArray(entry)
        ? (entry as Record<string, unknown>)
        : {};
    if (current.hasTrustDialogAccepted === true) continue;
    next[folder] = { ...current, hasTrustDialogAccepted: true };
    changed = true;
  }
  return changed ? `${JSON.stringify({ ...root, projects: next }, null, 2)}\n` : null;
}

/** The roles whose prompts read the person's profile. */
export const LAZOS_PROFILE_ROLES: ReadonlyArray<LazosAgentRole> = [
  "inbox",
  "slack-inbox",
  "polish",
];

export interface AboutMeSync {
  readonly contents: string;
  /** Set when the top-level file is missing and is made from this role's copy. */
  readonly promoteFrom?: LazosAgentRole;
  readonly writeTo: ReadonlyArray<LazosAgentRole>;
}

/**
 * The person edits one profile at the top of the LazOS folder; each inbox role reads its own copy
 * because Claude asks before reading outside its folder. Returns `null` when there is no profile.
 */
export function planAboutMeSync(
  top: string | null,
  copies: ReadonlyMap<LazosAgentRole, string | null>,
): AboutMeSync | null {
  const promoteFrom =
    top === null
      ? LAZOS_PROFILE_ROLES.find((role) => (copies.get(role) ?? null) !== null)
      : undefined;
  const contents = top ?? (promoteFrom === undefined ? null : (copies.get(promoteFrom) ?? null));
  if (contents === null) return null;
  return {
    contents,
    ...(promoteFrom === undefined ? {} : { promoteFrom }),
    writeTo: LAZOS_PROFILE_ROLES.filter((role) => copies.get(role) !== contents),
  };
}

/**
 * The Gate kind an approval prompt was about, from the tool or command it names. Claude's prompt
 * text isn't a contract, so an unmatched prompt counts toward nothing.
 */
export function gateKindOfRequest(text: string): LazosGateKind | null {
  const needles = (short: boolean) =>
    GATE_KINDS.flatMap((kind) =>
      GATE_TOOLS[kind].map((tool) => {
        if (tool.startsWith("Bash(")) return [kind, tool.slice(5, tool.indexOf(":"))] as const;
        return [kind, short ? tool.slice(tool.lastIndexOf("__") + 2) : tool] as const;
      }),
    );
  // Full tool names first, so a short name inside another tool's name can't win.
  for (const short of [false, true])
    for (const [kind, needle] of needles(short)) if (text.includes(needle)) return kind;
  return null;
}
