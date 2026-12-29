import { expect, it } from "@effect/vitest";
import { WS_METHODS } from "@weave/contracts";
import * as Effect from "effect/Effect";

import { answerRpc, fakeDriver } from "../../test/fakeEnvironment";

const METHOD = WS_METHODS.filesystemGetMetadata;

/** What the app gets when it asks the fake server now; `null` when nobody answers. */
const ask = Effect.scoped(
  Effect.gen(function* () {
    const { session } = yield* fakeDriver.connect({} as never);
    const client = session.client as unknown as Record<string, () => unknown>;
    const reply = client[METHOD]!();
    return typeof reply === "string" ? reply : null;
  }),
);

// A test that timed out goes on in the background, and ends its answers during the next one.
it.effect("keeps a test's answer when an earlier one ends after it began", () =>
  Effect.gen(function* () {
    const late = answerRpc(METHOD, () => "late");
    const current = answerRpc(METHOD, () => "current");
    late[Symbol.dispose]();
    expect(yield* ask).toBe("current");
    current[Symbol.dispose]();
    expect(yield* ask).toBeNull();
  }),
);

it.effect("goes back to the answer below when the last one ends", () =>
  Effect.gen(function* () {
    using _below = answerRpc(METHOD, () => "below");
    const above = answerRpc(METHOD, () => "above");
    expect(yield* ask).toBe("above");
    above[Symbol.dispose]();
    expect(yield* ask).toBe("below");
  }),
);
