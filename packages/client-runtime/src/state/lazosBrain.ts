import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/** Agents and the person's own edits change the Brain outside this client, so reads refresh. */
const INBOX_REFRESH_MS = 30_000;

export function createLazosBrainAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return {
    search: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:lazos:brain-search",
      tag: WS_METHODS.lazosBrainSearch,
      staleTimeMs: 0,
    }),
    get: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:lazos:brain-get",
      tag: WS_METHODS.lazosBrainGet,
      staleTimeMs: 0,
    }),
    /** Home's Needs you and the Brain page share this poll of `_inbox/`. */
    inbox: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:lazos:brain-inbox",
      tag: WS_METHODS.lazosBrainInbox,
      staleTimeMs: 0,
      refreshIntervalMs: INBOX_REFRESH_MS,
    }),
    review: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:lazos:brain-review",
      tag: WS_METHODS.lazosBrainReview,
    }),
    /** Draft outcomes and style rules; new rules come from sends, so the read refreshes. */
    learning: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:lazos:learning-get",
      tag: WS_METHODS.lazosLearningGet,
      staleTimeMs: 0,
      refreshIntervalMs: INBOX_REFRESH_MS,
    }),
    learningUpdate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:lazos:learning-update",
      tag: WS_METHODS.lazosLearningUpdate,
    }),
    seed: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:lazos:brain-seed",
      tag: WS_METHODS.lazosBrainSeed,
    }),
  };
}
