import { createLazosRecordAtoms } from "@t3tools/client-runtime/state/lazosRecord";

import { connectionAtomRuntime } from "../connection/runtime";

export const lazosRecord = createLazosRecordAtoms(connectionAtomRuntime);
