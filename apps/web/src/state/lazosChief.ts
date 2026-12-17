import { createLazosChiefAtoms } from "@t3tools/client-runtime/state/lazosChief";

import { connectionAtomRuntime } from "../connection/runtime";

export const lazosChief = createLazosChiefAtoms(connectionAtomRuntime);
