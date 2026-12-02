import { afterEach, describe, expect, it } from "vite-plus/test";

import { appAtomRegistry } from "./atom-registry";
import {
  clearRenderedThreadComposerError,
  clearThreadComposerErrorsForEnvironment,
  setThreadComposerError,
  threadComposerErrorsAtom,
} from "./thread-composer-error";

afterEach(() => {
  appAtomRegistry.set(threadComposerErrorsAtom, {});
});

describe("thread composer errors", () => {
  it("clears every thread's error for a removed environment and no others", () => {
    setThreadComposerError("environment-1:thread-1", "one");
    setThreadComposerError("environment-1:thread-2", "two");
    setThreadComposerError("environment-10:thread-1", "other environment");

    clearThreadComposerErrorsForEnvironment("environment-1");

    expect(Object.keys(appAtomRegistry.get(threadComposerErrorsAtom))).toEqual([
      "environment-10:thread-1",
    ]);
  });

  it("clears only when the current error matches the rendered entry", () => {
    const threadKey = "environment-1:thread-1";
    setThreadComposerError(threadKey, "first error", "msg-1");
    const first = appAtomRegistry.get(threadComposerErrorsAtom)[threadKey] ?? null;

    // A composer that rendered no error must not clear a later rejection.
    clearRenderedThreadComposerError(threadKey, null);
    expect(appAtomRegistry.get(threadComposerErrorsAtom)[threadKey]).toBe(first);

    // Replacing with a newer error prevents a stale rendered reference from clearing it.
    setThreadComposerError(threadKey, "second error", "msg-2");
    const second = appAtomRegistry.get(threadComposerErrorsAtom)[threadKey] ?? null;
    clearRenderedThreadComposerError(threadKey, first);
    expect(appAtomRegistry.get(threadComposerErrorsAtom)[threadKey]).toBe(second);

    // Clearing with the matching rendered entry removes it.
    clearRenderedThreadComposerError(threadKey, second);
    expect(appAtomRegistry.get(threadComposerErrorsAtom)[threadKey]).toBeUndefined();
  });
});
