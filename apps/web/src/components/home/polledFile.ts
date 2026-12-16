import type { EnvironmentId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import { readText } from "../replies/useReplies";

const REFRESH_MS = 15_000;
/** A hidden window still checks, just less often. */
const HIDDEN_REFRESH_MS = 60_000;

/** `undefined` until the first read; `null` when the file is too large to read whole. */
type Snapshot = string | null | undefined;

interface Store {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => Snapshot;
  readonly refresh: () => Promise<void>;
}

const stores = new Map<string, Store>();

/**
 * One poll per file however many components read it, so Home and the sidebar badge share it.
 * The poll stops when the last reader unmounts.
 */
function storeFor(environmentId: EnvironmentId, path: string): Store {
  const key = `${environmentId}\n${path}`;
  const existing = stores.get(key);
  if (existing !== undefined) return existing;
  const root = path.replace(/[\\/][^\\/]+$/, "");
  const fileName = path.slice(root.length + 1);
  const listeners = new Set<() => void>();
  let snapshot: Snapshot = undefined;
  let timer: number | null = null;
  let lastRead = 0;
  const refresh = async () => {
    if (document.visibilityState === "hidden" && Date.now() - lastRead < HIDDEN_REFRESH_MS) return;
    lastRead = Date.now();
    const contents = await readText(environmentId, root, fileName);
    // A failed read keeps the last good copy.
    if (contents === "failed" || contents === snapshot) return;
    snapshot = contents;
    for (const listener of listeners) listener();
  };
  const store: Store = {
    subscribe: (listener) => {
      listeners.add(listener);
      if (timer === null) {
        void refresh();
        timer = window.setInterval(() => void refresh(), REFRESH_MS);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && timer !== null) {
          window.clearInterval(timer);
          timer = null;
        }
      };
    },
    getSnapshot: () => snapshot,
    refresh: () => {
      lastRead = 0;
      return refresh();
    },
  };
  stores.set(key, store);
  return store;
}

const NO_FILE: Store = {
  subscribe: () => () => undefined,
  getSnapshot: () => undefined,
  refresh: () => Promise.resolve(),
};

/** Reads a polled file now, after this client changed it through the server. */
export function refreshPolledFile(environmentId: EnvironmentId, path: string): Promise<void> {
  return stores.get(`${environmentId}\n${path}`)?.refresh() ?? Promise.resolve();
}

export function usePolledFile(environmentId: EnvironmentId | null, path: string | null): Snapshot {
  const store = environmentId === null || path === null ? NO_FILE : storeFor(environmentId, path);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
