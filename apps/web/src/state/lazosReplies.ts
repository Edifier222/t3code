import { createLazosRepliesAtoms } from "@t3tools/client-runtime/state/lazosReplies";

import { connectionAtomRuntime } from "../connection/runtime";

export const lazosReplies = createLazosRepliesAtoms(connectionAtomRuntime);
