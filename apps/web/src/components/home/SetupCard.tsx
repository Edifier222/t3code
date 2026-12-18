import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  LAZOS_CONFIG_FILE_NAME,
  type LazosSetupRun,
  missingSources,
  parseLazosConfig,
  type ReplySource,
  setupRunning,
} from "@t3tools/shared/replies";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, PlugIcon, XIcon } from "lucide-react";
import { Atom } from "effect/reactivity";
import { useState } from "react";

import { useEnvironment } from "~/state/environments";
import { lazosReplies } from "~/state/lazosReplies";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { refreshPolledFile, usePolledFile } from "./polledFile";

const NOT_PERMITTED = Atom.make(false).pipe(Atom.withLabel("web-lazos-setup:none"));

/**
 * Home's one-click Gmail and Slack setup. The server runs it; its progress is the LazOS config's
 * `setupRun`, read from the same polled file as everything else on Home.
 */
function useLazosSetup(environmentId: EnvironmentId | null) {
  const environment = useEnvironment(environmentId);
  const repliesPath = environment?.serverConfig?.repliesPath ?? null;
  const configPath =
    repliesPath === null ? null : repliesPath.replace(/[^\\/]+$/, LAZOS_CONFIG_FILE_NAME);
  const text = usePolledFile(environmentId, configPath);
  const config = typeof text === "string" ? parseLazosConfig(text) : null;
  const command = useAtomCommand(lazosReplies.setup, { reportFailure: false });
  const permitted = useAtomValue(
    environmentId === null ? NOT_PERMITTED : lazosReplies.setup.permissionAtom(environmentId),
  );

  const start = async (): Promise<string | null> => {
    if (environmentId === null) return "";
    const result = await command({ environmentId, input: {} });
    if (configPath !== null) await refreshPolledFile(environmentId, configPath);
    if (result._tag === "Success") return null;
    const failure = squashAtomCommandFailure(result);
    return failure instanceof Error ? failure.message : "";
  };

  return {
    /** `null` until the config is read, or when it doesn't parse. */
    missing: config === null ? null : missingSources(config),
    run: config?.setupRun,
    available: permitted && configPath !== null,
    start,
  };
}

export function SetupCard({
  environmentId,
  nowMs,
  onOpenThread,
}: {
  environmentId: EnvironmentId | null;
  nowMs: number;
  onOpenThread: (environmentId: string, threadId: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const setup = useLazosSetup(environmentId);
  const [starting, setStarting] = useState(false);
  const running = setupRunning(setup.run, nowMs);
  if (setup.missing === null || (setup.missing.length === 0 && !running)) return null;

  const name = (source: ReplySource) => (source === "gmail" ? gt`Gmail` : gt`Slack`);
  const title =
    setup.missing.length === 1 && setup.missing[0] !== undefined
      ? gt`Set up ${{ source: name(setup.missing[0]) }}`
      : gt`Set up Gmail and Slack`;
  const run = setup.run;
  const unfinished = run !== undefined && run.finishedAt === undefined && !running;

  const start = async () => {
    setStarting(true);
    const error = await setup.start();
    setStarting(false);
    if (error !== null)
      toastManager.add({ type: "error", title: gt`Couldn't start the setup.`, description: error });
  };

  return (
    <section
      aria-label={gt`Setup`}
      className="flex flex-col gap-2 rounded-md border bg-background px-3 py-3"
    >
      <div className="flex min-w-0 items-center gap-2">
        <PlugIcon className="size-4 shrink-0 text-muted-foreground" />
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{title}</h2>
        {run !== undefined && (running || unfinished) && environmentId !== null ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => onOpenThread(environmentId, run.threadId)}
          >
            <T>Open thread</T>
          </Button>
        ) : null}
        {running ? null : (
          <Button size="xs" disabled={!setup.available || starting} onClick={() => void start()}>
            {run === undefined ? <T>Set up</T> : <T>Try again</T>}
          </Button>
        )}
      </div>
      {running && run !== undefined ? (
        <p className="text-xs text-muted-foreground" role="status">
          {gt`Checking your connectors in Claude Code, started ${{ since: formatRelativeTimeLabel(run.startedAt, nowMs, messages) }}. This page updates when it's done.`}
        </p>
      ) : unfinished ? (
        <p className="text-xs text-warning-foreground">
          <T>The last setup didn&apos;t finish. Try again, or open its thread to see why.</T>
        </p>
      ) : run !== undefined ? (
        <SetupResults run={run} name={name} />
      ) : (
        <p className="text-xs text-muted-foreground">
          <T>
            LazOS checks that Gmail and Slack work in Claude Code, finds your Slack user, and turns
            on its background jobs.
          </T>
        </p>
      )}
    </section>
  );
}

function SetupResults({
  run,
  name,
}: {
  run: LazosSetupRun;
  name: (source: ReplySource) => string;
}) {
  const gt = useGT();
  return (
    <ul className="flex flex-col gap-1">
      {run.sources.map((source) => {
        const check = run[source];
        const ok = check?.ok === true;
        return (
          <li key={source} className="flex min-w-0 items-start gap-1.5 text-xs">
            {ok ? (
              <CheckIcon className="mt-px size-3.5 shrink-0 text-success-foreground" />
            ) : (
              <XIcon className="mt-px size-3.5 shrink-0 text-destructive-foreground" />
            )}
            <span className="min-w-0 text-muted-foreground">
              {ok
                ? gt`${{ source: name(source) }} is set up.`
                : gt`${{ source: name(source) }}: ${{ detail: check?.detail ?? gt`not checked` }}`}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
