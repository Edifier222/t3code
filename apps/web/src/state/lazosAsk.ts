import { createLazosAskAtoms } from "@t3tools/client-runtime/state/lazosAsk";

import { connectionAtomRuntime } from "../connection/runtime";

export const lazosAsk = createLazosAskAtoms(connectionAtomRuntime);
