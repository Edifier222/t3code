import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ChiefEntry, ChiefResolution, EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { MessageSquareIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { lazosChief } from "~/state/lazosChief";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { useOpenChiefChat } from "./useOpenChiefChat";

const NOT_PERMITTED = Atom.make(false).pipe(Atom.withLabel("web-chief-resolve:none"));
const ROUTES = ["/today", "/board", "/work", "/replies", "/record", "/ask", "/brain"] as const;
const appRoute = (link: string) => ROUTES.find((route) => route === link) ?? null;

function kindLabel(entry: ChiefEntry, gt: ReturnType<typeof useGT>) {
  switch (entry.kind) {
    case "noticed":
      return gt({ context: "chief of staff feed: something it saw" })`Noticed`;
    case "recommend":
      return gt({ context: "chief of staff feed: a suggestion" })`Recommend`;
    case "did":
      return gt({ context: "chief of staff feed: an action it took" })`Already did`;
    case "digest":
      return gt({ context: "chief of staff feed: entries past the daily cap" })`Digest`;
  }
}

/**
 * The chief of staff's stream on Home: what it noticed, recommends (Do it / Dismiss) and already
 * did (Undo). Decided entries stay visible, dimmed, with their way back.
 */
export function ChiefFeed({
  environmentId,
  nowMs,
}: {
  environmentId: EnvironmentId | null;
  nowMs: number;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const query = useEnvironmentQuery(
    environmentId === null ? null : lazosChief.get({ environmentId, input: {} }),
  );
  const resolveCommand = useAtomCommand(lazosChief.resolve, { reportFailure: false });
  const canResolve = useAtomValue(
    environmentId === null ? NOT_PERMITTED : lazosChief.resolve.permissionAtom(environmentId),
  );
  const canChat = useAtomValue(
    environmentId === null ? NOT_PERMITTED : lazosChief.openChat.permissionAtom(environmentId),
  );
  const chat = useOpenChiefChat();
  const [busy, setBusy] = useState<string | null>(null);

  const resolve = async (resolution: ChiefResolution) => {
    if (environmentId === null) return;
    setBusy(resolution.id);
    const result = await resolveCommand({ environmentId, input: resolution });
    setBusy(null);
    if (result._tag !== "Success") {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Couldn't do that.`,
        description: failure instanceof Error ? failure.message : undefined,
      });
      return;
    }
    query.refresh();
  };

  const openLink = (link: string) => {
    const route = appRoute(link);
    if (route !== null) void navigate({ to: route });
    else if (link.startsWith("https://")) window.open(link, "_blank", "noopener,noreferrer");
  };

  const entries = query.data?.entries ?? [];
  const open = entries.filter((entry) => entry.state === "open").length;

  return (
    <section aria-label={gt`Chief of staff`} className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-medium">
          <T>Chief of staff</T>
        </h2>
        <span className="text-xs text-muted-foreground tabular-nums">{open}</span>
        {chat.available && canChat ? (
          <div className="ml-auto flex items-center gap-1.5">
            <Button
              size="xs"
              variant="ghost"
              disabled={chat.opening}
              onClick={() => void chat.open(true)}
            >
              <PlusIcon />
              <T>New chat</T>
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={chat.opening}
              onClick={() => void chat.open()}
            >
              <MessageSquareIcon />
              <T>Chat with chief of staff</T>
            </Button>
          </div>
        ) : null}
      </div>
      <div className="flex flex-col gap-1.5">
        {query.error !== null && query.data === null ? (
          <p className="text-xs text-warning-foreground">{query.error}</p>
        ) : null}
        {entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>Nothing from your chief of staff this week.</T>
          </p>
        ) : null}
        {entries.map((entry) => {
          const decided = entry.state !== "open";
          const disabled = !canResolve || busy !== null;
          const canUndo =
            entry.undo !== undefined &&
            ((entry.kind === "did" && entry.state === "open") || entry.state === "done");
          return (
            <div
              key={entry.id}
              className={`flex flex-col gap-1.5 rounded-md border bg-background px-3 py-2 ${decided && !canUndo ? "opacity-60" : ""}`}
            >
              <div className="flex min-w-0 items-center gap-2">
                <Badge size="sm" variant={entry.kind === "recommend" ? "default" : "outline"}>
                  {kindLabel(entry, gt)}
                </Badge>
                <span className="min-w-0 flex-1 truncate text-sm font-medium">
                  {entry.kind === "digest"
                    ? gt`${plural({ count: entry.folded ?? 0 }, { one: "1 more today", other: part`${{ count: entry.folded ?? 0 }} more today` })}`
                    : entry.title}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {formatRelativeTimeLabel(entry.at, nowMs, messages)}
                </span>
              </div>
              {entry.detail !== undefined ? (
                <p className="line-clamp-3 text-xs whitespace-pre-line text-muted-foreground">
                  {entry.detail}
                </p>
              ) : null}
              {entry.titles !== undefined && entry.titles.length > 0 ? (
                <ul className="list-disc pl-4 text-xs text-muted-foreground">
                  {entry.titles.map((title) => (
                    <li key={title}>{title}</li>
                  ))}
                </ul>
              ) : null}
              {entry.undo?.type === "note" ? (
                <p className="truncate text-xs text-muted-foreground">{entry.undo.path}</p>
              ) : null}
              <div className="flex flex-wrap items-center gap-1">
                {entry.kind === "recommend" &&
                entry.state === "open" &&
                entry.action !== undefined ? (
                  <Button
                    size="xs"
                    disabled={disabled}
                    onClick={() => void resolve({ action: "do", id: entry.id })}
                  >
                    <T>Do it</T>
                  </Button>
                ) : null}
                {entry.kind !== "did" && entry.state === "open" ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={disabled}
                    onClick={() => void resolve({ action: "dismiss", id: entry.id })}
                  >
                    <T>Dismiss</T>
                  </Button>
                ) : null}
                {entry.state === "dismissed" ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={disabled}
                    onClick={() => void resolve({ action: "restore", id: entry.id })}
                  >
                    <T>Restore</T>
                  </Button>
                ) : null}
                {canUndo ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={disabled}
                    onClick={() => void resolve({ action: "undo", id: entry.id })}
                  >
                    <T>Undo</T>
                  </Button>
                ) : null}
                {entry.link !== undefined ? (
                  <Button size="xs" variant="ghost" onClick={() => openLink(entry.link ?? "")}>
                    <T>Open</T>
                  </Button>
                ) : null}
                {entry.state === "undone" ? (
                  <span className="text-xs text-muted-foreground">
                    <T>Undone</T>
                  </span>
                ) : entry.state === "done" ? (
                  <span className="text-xs text-muted-foreground">
                    <T>Done</T>
                  </span>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
