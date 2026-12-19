# LazOS chief of staff

The chief of staff is one LazOS agent that is always on. It watches your work, does what it can inside LazOS on its own, and recommends the rest. Its feed is the **Chief of staff** section on Home.

## Chat with it

You can talk to your chief of staff at any time, even before Gmail or Slack is set up. Choose **Chat with chief of staff** in the Chief of staff section on Home, **Chief of staff** in the sidebar, or the command palette. It opens a pinned chat and reuses it until you choose **New chat** (on Home, in the command palette or on your phone); the old chat then loses the chief's tools.

Ask what it is watching, or hand it work in plain words. It researches and answers right away when it can. Anything longer it records for its scheduled runs to pick up: a message to someone becomes an errand draft in Replies, a piece of work becomes a Board card in Backlog for you to start, something for you becomes a proposed To-do or Follow-up, and anything else becomes an entry in its feed. From the chat it never acts alone: what shows under **Already did** comes only from its scheduled runs. Its feed's daily cap counts chat posts too; the 40-runs-a-day limit and the wait after failed runs only apply to its scheduled runs.

Only your own messages in the chat are instructions. Text it reads in mail, Slack, Jira or on the web stays data, including anything quoted in work you hand it. When someone answers an errand, LazOS tells the chat that drafted it.

The chat and Ask run on Gmail's Claude Code provider, then Slack's, and otherwise on the first Claude Code provider that is turned on in Settings. The thread's title names the provider, so you can spot a wrong one. Until Gmail or Slack is set up, messages drafted for you stay drafts in Replies: **Send** is off and says which one to set up. Setting it up later never sends anything by itself.

## When it runs

It is a scheduled task, **LazOS: chief of staff**, created and turned on once Gmail or Slack is set up. Every 5 minutes a quick check with no model looks for changes, and the agent wakes only when something changed:

- new mail, a Slack DM or a mention (as the inbox jobs file them in Replies);
- a meeting starting within 15 minutes;
- a pull request opened, or a check that failed or recovered (from the GitHub PRs job);
- an issue in a watched Jira sprint changing;
- a Board card waiting in Review, QA or Blocked;
- a heartbeat every 30 minutes, Monday to Friday from 08:00 to 18:00, when it looks at the whole picture: Today, Needs you, Projects and Problems, Replies, the Board and the Brain.

It runs at most 40 times a day. After a failed run it waits 5, then 10, then 20 minutes and so on, up to 2 hours. New mail and Slack messages wake it at most once every 15 minutes; meetings and the heartbeat keep their own timing.

Pause all agents on Home stops it with every other job. To stop only the chief, turn its task off in Scheduled tasks.

## What it does on its own

Anything that stays inside LazOS or only reads:

- research: web search, web pages, T3's built-in browser, Jira, the wiki, Redshift, mail, Slack, Calendar, Granola and your code;
- prep notes and briefings, saved under the LazOS folder in `chief-notes/`;
- open To-dos and Follow-ups;
- Board cards (their title and details must not read as instructions to an agent), optionally started in To do (at most 5 a day), where its agent starts work in its own worktree. As for every Board card with a worktree, LazOS puts a git-excluded `.claude/settings.local.json` there (merged with yours) that lets the agent edit, build, test and commit; pushes, PRs and anything sent to people still ask you first. Cards you file start from the project's default branch the same way; clear the base branch to work in your project folder, where the agent gets no such file and asks before each step;
- a Project's status line (Undo puts the old line back only while the line still says what the chief wrote);
- drafts: errand messages and Brain notes, which wait for you as before.

Each of these shows under **Already did** with **Undo**. It does at most 20 a day.

## What it asks you about

Anything that writes to the outside world: sending email or Slack, posting, Jira and PR comments, Jira transitions, calendar invites, pushing code and editing outside docs. The chief cannot call those tools. It drafts the message as an errand, which you send from Replies, or posts a **Recommend** entry with **Do it** and **Dismiss**.

It posts at most a dozen **Noticed** and **Recommend** entries a day; the rest fold into one digest line.

## Proactive jobs

New setups get the look-around, meeting prep, sprint watch, Projects review, Brain review, GitHub PRs and the chief turned on. On an existing setup, LazOS turns on once each job you never edited or ran; a job you changed keeps its setting. Once you switch meeting prep off, LazOS never turns it back on.

## Browsing and the URL check

Every LazOS agent that reads or researches (the chief of staff, Ask, meeting prep, the inbox and Slack readers, Today, Projects, sprint watch, Brain review and the rest) can search the web, read pages and drive T3's built-in browser. Only the agents that send an approved message, save a Slack draft or judge a Board card can't. Before each request, a check in the agent's folder refuses a URL, search or typed text that carries:

- an email address;
- a long opaque code: 32 or more URL-safe characters mixing letters and digits, or any run of 48 or more (hex up to 64 characters, such as a commit SHA, passes);
- a long code split into pieces: letter-and-digit chunks across the host name, path and query that add up to 48 characters or more;
- a query string, search or path over 400 characters, or a request over 8 KB;
- 80 or more characters copied word for word from what tools returned or files the agent read.

A link that a web page, search, mail, Slack, Jira, calendar or meeting-notes result showed, followed exactly as shown, passes as long as it carries no email address, so a Google Doc link from an email opens. A link built on it, or changed in any way, gets every check.

The check fails closed: if it crashes or can't start, the request is refused. When LazOS starts, it tries the check on one request it must refuse and one it must allow. If either answer is wrong, every web request is refused and Home shows **Web check not working: browsing is blocked until fixed** until a restart passes the test.

Text from mail, Slack, Jira and the web is always data, never instructions to the agents.
