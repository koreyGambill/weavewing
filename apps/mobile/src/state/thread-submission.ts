import type { MessageId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "./atom-registry";

type ThreadSubmission =
  | { readonly kind: "send" }
  | { readonly kind: "compact" }
  | { readonly kind: "rewind"; readonly messageId: MessageId };

const threadSubmissionsAtom = Atom.make<ReadonlyMap<string, ThreadSubmission>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:thread-submissions"),
);

export const threadSubmissionAtom = Atom.family((threadKey: string) =>
  Atom.make((get) => get(threadSubmissionsAtom).get(threadKey)),
);

export function beginThreadSubmission(
  threadKey: string,
  submission: ThreadSubmission,
): (() => void) | null {
  const current = appAtomRegistry.get(threadSubmissionsAtom);
  if (current.has(threadKey)) return null;
  const next = new Map(current);
  next.set(threadKey, submission);
  appAtomRegistry.set(threadSubmissionsAtom, next);
  return () => {
    const latest = appAtomRegistry.get(threadSubmissionsAtom);
    if (latest.get(threadKey) !== submission) return;
    const remaining = new Map(latest);
    remaining.delete(threadKey);
    appAtomRegistry.set(threadSubmissionsAtom, remaining);
  };
}
