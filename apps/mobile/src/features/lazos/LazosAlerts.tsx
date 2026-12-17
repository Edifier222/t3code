import { useAtomValue } from "@effect/atom-react";
import { clampAlertsPerDay, planAlerts } from "@t3tools/client-runtime/lazos-alerts";
import type { NeedsYouItem } from "@t3tools/client-runtime/lazos-home";
import * as Notifications from "expo-notifications";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useEffect, useRef } from "react";
import { Platform } from "react-native";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { useLazosHome } from "./lazosState";
import { needsYouText } from "./needsYouText";

const CHANNEL_ID = "lazos-needs-you";

const localDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

async function ensureChannel(name: string) {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
    name,
    importance: Notifications.AndroidImportance.HIGH,
  });
}

/**
 * Posts a phone alert for each new Needs you item, at most the person's daily budget. It runs
 * while the app does and reads the same sources as Home; nothing is pushed from the server, so a
 * build without T3 Connect push still gets them.
 */
export function LazosAlerts() {
  const gt = useGT();
  const { server, needsYou, sources } = useLazosHome();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const loaded = AsyncResult.isSuccess(preferences) ? preferences.value : null;
  // The first reads come in one by one; alerting before Replies loads would treat every reply as new.
  const ready = server?.connected === true && sources.replies !== null && loaded !== null;
  const budget = clampAlertsPerDay(loaded?.lazosAlertsPerDay);
  const busy = useRef(false);
  const save = useAtomCommand(saveMobilePreferences, { reportFailure: false });
  const channelName = gt`LazOS Needs you`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts OS notifications for items that arrive from the server
  useEffect(() => {
    if (!ready || busy.current || loaded === null) return;
    const plan = planAlerts({
      items: needsYou,
      ledger: loaded.lazosAlertLedger ?? null,
      budget,
      day: localDay(new Date()),
    });
    const unchanged =
      plan.alert.length === 0 &&
      loaded.lazosAlertLedger !== undefined &&
      plan.ledger.day === loaded.lazosAlertLedger.day &&
      plan.ledger.seen.length === loaded.lazosAlertLedger.seen.length;
    if (unchanged) return;
    busy.current = true;
    void (async () => {
      try {
        if (plan.alert.length > 0) {
          const permission = await Notifications.getPermissionsAsync();
          const granted =
            permission.granted || (await Notifications.requestPermissionsAsync()).granted;
          if (granted) {
            await ensureChannel(channelName);
            for (const item of plan.alert) await post(item, gt);
          }
        }
        await save({ lazosAlertLedger: plan.ledger });
      } finally {
        busy.current = false;
      }
    })();
  }, [ready, needsYou, budget, loaded, save, gt, channelName]);

  return null;
}

async function post(item: NeedsYouItem, gt: ReturnType<typeof useGT>) {
  const text = needsYouText(item, gt);
  await Notifications.scheduleNotificationAsync({
    content: {
      title: text.title,
      body: text.detail === "" ? text.source : `${text.source} · ${text.detail}`,
      // A thread item opens its thread, as T3's own agent alerts do.
      data:
        item.kind === "thread"
          ? { environmentId: item.thread.environmentId, threadId: item.thread.id }
          : {},
    },
    trigger: Platform.OS === "android" ? { channelId: CHANNEL_ID } : null,
  });
}
