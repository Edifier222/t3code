import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { ThreadId } from "@t3tools/contracts";
import {
  LAZOS_CONFIG_FILE_NAME,
  missingSources,
  parseLazosConfig,
  type ReplySource,
  setupRunning,
} from "@t3tools/shared/replies";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListSection } from "../../components/ui/ListSection";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenWorkspaceDetail } from "../layout/useOpenWorkspaceDetail";
import {
  type LazosServer,
  lazosReplies,
  NOT_PERMITTED,
  refreshLazosFile,
  useLazosFile,
} from "./lazosState";

/** Home's one-click Gmail and Slack setup, as on the web: progress is the config's `setupRun`. */
export function LazosSetupSection({
  server,
  nowMs,
}: {
  readonly server: LazosServer;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const openDetail = useOpenWorkspaceDetail();
  const environmentId = server.connected ? server.environmentId : null;
  const configPath = server.path(LAZOS_CONFIG_FILE_NAME);
  const text = useLazosFile(environmentId, configPath);
  const config = typeof text === "string" ? parseLazosConfig(text) : null;
  const command = useAtomCommand(lazosReplies.setup, { reportFailure: false });
  const permitted = useAtomValue(
    environmentId === null ? NOT_PERMITTED : lazosReplies.setup.permissionAtom(environmentId),
  );
  const [starting, setStarting] = useState(false);

  const run = config?.setupRun;
  const running = setupRunning(run, nowMs);
  const missing = config === null ? null : missingSources(config);
  if (missing === null || (missing.length === 0 && !running)) return null;
  const unfinished = run !== undefined && run.finishedAt === undefined && !running;
  const name = (source: ReplySource) => (source === "gmail" ? gt`Gmail` : gt`Slack`);
  const title =
    missing.length === 1 && missing[0] !== undefined
      ? gt`Set up ${{ source: name(missing[0]) }}`
      : gt`Set up Gmail and Slack`;

  const start = async () => {
    if (environmentId === null) return;
    setStarting(true);
    const result = await command({ environmentId, input: {} });
    await refreshLazosFile(environmentId, configPath);
    setStarting(false);
    if (result._tag !== "Success") {
      const failure = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`Couldn't start the setup.`,
        failure instanceof Error ? failure.message : undefined,
      );
    }
  };

  return (
    <ListSection title={title}>
      <View className="gap-2 rounded-2xl bg-card px-4 py-3">
        {running && run !== undefined ? (
          <View className="flex-row items-center gap-2">
            <Text className="min-w-0 flex-1 text-sm text-foreground-secondary">
              <T>Checking your connectors in Claude Code.</T>
            </Text>
            <Text className="text-xs text-foreground-muted">
              <RelativeTime timestamp={run.startedAt} />
            </Text>
          </View>
        ) : unfinished ? (
          <Text className="text-sm text-warning-foreground">
            <T>The last setup didn't finish. Try again, or open its thread to see why.</T>
          </Text>
        ) : run !== undefined ? (
          run.sources.map((source) => {
            const check = run[source];
            return (
              <Text key={source} className="text-sm text-foreground-secondary">
                {check?.ok === true
                  ? gt`${{ source: name(source) }} is set up.`
                  : gt`${{ source: name(source) }}: ${{ detail: check?.detail ?? gt`not checked` }}`}
              </Text>
            );
          })
        ) : (
          <Text className="text-sm text-foreground-secondary">
            <T>
              LazOS checks that Gmail and Slack work in Claude Code, finds your Slack user, and
              turns on its background jobs.
            </T>
          </Text>
        )}
        <View className="flex-row gap-2">
          {running ? null : (
            <Button
              size="compact"
              label={run === undefined ? gt`Set up` : gt`Try again`}
              disabled={!permitted || environmentId === null || starting}
              onPress={() => void start()}
            />
          )}
          {run !== undefined && (running || unfinished) ? (
            <Button
              tone="text"
              size="compact"
              label={gt`Open thread`}
              onPress={() =>
                openDetail({
                  name: "Thread",
                  params: {
                    environmentId: server.environmentId,
                    threadId: ThreadId.make(run.threadId),
                  },
                })
              }
            />
          ) : null}
        </View>
      </View>
    </ListSection>
  );
}
