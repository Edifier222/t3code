import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createBoardAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return {
    defaultBaseBranch: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:board:default-base-branch",
      tag: WS_METHODS.boardDefaultBaseBranch,
    }),
  };
}
