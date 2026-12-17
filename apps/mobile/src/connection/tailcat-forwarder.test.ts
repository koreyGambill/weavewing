import { assert, describe, expect, it } from "@effect/vitest";
import { TAILCAT_ADDRESS_PATTERN } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { vi } from "vite-plus/test";

import addressCases from "../../modules/weave-tailcat/tests/tailcat-addresses.json";
import { makeTailcatForwarder, type NativeTailcatModule } from "./tailcat-forwarder";

const ADDRESS = "tcSECRET-address_value";

function fakeNative(overrides: Partial<NativeTailcatModule> = {}) {
  return {
    openForward: vi.fn(async () => ({ id: "tailcat-1", port: 49_152 })),
    closeForward: vi.fn(async () => undefined),
    ...overrides,
  } satisfies NativeTailcatModule;
}

describe("makeTailcatForwarder", () => {
  it.effect("opens a forward to the served port and closes it with the connection's scope", () =>
    Effect.gen(function* () {
      const native = fakeNative();
      const forwarder = makeTailcatForwarder(native);
      assert.isTrue(forwarder.available);

      const scope = yield* Scope.make();
      const forward = yield* forwarder.forward(ADDRESS).pipe(Scope.provide(scope));
      expect(forward).toEqual({ httpBaseUrl: "http://127.0.0.1:49152/" });
      expect(native.openForward).toHaveBeenCalledWith(ADDRESS, 80);
      expect(native.closeForward).not.toHaveBeenCalled();

      yield* Scope.close(scope, Exit.void);
      expect(native.closeForward).toHaveBeenCalledWith("tailcat-1");
    }),
  );

  it.effect("reports a forward that did not start as transient, without the address", () =>
    Effect.gen(function* () {
      const native = fakeNative({
        openForward: vi.fn(async () => {
          throw new Error(`dial ${ADDRESS} failed`);
        }),
      });
      const error = yield* makeTailcatForwarder(native)
        .forward(ADDRESS)
        .pipe(Effect.scoped, Effect.flip);
      assert.equal(error._tag, "ConnectionTransientError");
      assert.equal(error.reason, "remote-unavailable");
      assert.notInclude(JSON.stringify(error), ADDRESS);
      expect(native.closeForward).not.toHaveBeenCalled();
    }),
  );

  it.effect("ends the scope cleanly when the native close fails", () =>
    Effect.gen(function* () {
      const native = fakeNative({
        closeForward: vi.fn(async () => {
          throw new Error("already closed");
        }),
      });
      const forward = yield* makeTailcatForwarder(native).forward(ADDRESS).pipe(Effect.scoped);
      expect(forward.httpBaseUrl).toBe("http://127.0.0.1:49152/");
      expect(native.closeForward).toHaveBeenCalledOnce();
    }),
  );

  it.effect("reports tailcat unsupported in a build without the native module", () =>
    Effect.gen(function* () {
      const forwarder = makeTailcatForwarder(null);
      assert.isFalse(forwarder.available);
      const error = yield* forwarder.forward(ADDRESS).pipe(Effect.scoped, Effect.flip);
      assert.equal(error._tag, "ConnectionBlockedError");
      assert.equal(error.reason, "unsupported");
    }),
  );
});

// The native module's tests/run-ios.sh checks its own validator against the same cases.
describe("tailcat address cases shared with the native module", () => {
  it.each(
    addressCases.cases.map((item) => ({
      address: item.text + (item.repeat ?? "").repeat(item.times ?? 0),
      valid: item.valid,
    })),
  )("classifies a $address.length-character address as valid: $valid", ({ address, valid }) => {
    expect(TAILCAT_ADDRESS_PATTERN.test(address)).toBe(valid);
  });
});
