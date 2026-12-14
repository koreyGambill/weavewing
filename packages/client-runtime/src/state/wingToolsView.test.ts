import {
  AuthOrchestrationReadScope,
  type AuthSessionState,
  authScopeRequiredResponse,
  EnvironmentAuthorizationError,
  type ServerConfig,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "@effect/vitest";
import { RemoteEnvironmentAuthUndeclaredStatusError } from "../rpc/http.ts";
import { isBitwingOn, resolveWingToolsView, restartIfFailed } from "./server.ts";

const session = (scopes: NonNullable<AuthSessionState["scopes"]>) =>
  AsyncResult.success<AuthSessionState>({
    authenticated: true,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "test",
    },
    scopes,
    permissions: scopes,
  });
const config = (wingTools?: boolean) =>
  ({
    environment: { capabilities: wingTools === undefined ? {} : { wingTools } },
  }) as unknown as Pick<ServerConfig, "environment">;
const on = AsyncResult.success({ bitwing: { state: "on" as const, version: "v1" } });

describe("resolveWingToolsView", () => {
  it("never asks an older server or a connection without read access for status", () => {
    let asked = 0;
    const status = () => {
      asked++;
      return on;
    };
    expect(
      resolveWingToolsView({
        config: config(),
        session: session([AuthOrchestrationReadScope]),
        status,
      }),
    ).toEqual({ kind: "unsupported" });
    expect(resolveWingToolsView({ config: config(true), session: session([]), status })).toEqual({
      kind: "denied",
    });
    expect(
      resolveWingToolsView({
        config: null,
        session: session([AuthOrchestrationReadScope]),
        status,
      }),
    ).toEqual({ kind: "loading" });
    expect(
      resolveWingToolsView({ config: config(true), session: AsyncResult.initial(), status }),
    ).toEqual({ kind: "loading" });
    const staleDenied = AsyncResult.failure(Cause.fail(new Error("socket closed")), {
      previousSuccess: Option.some(session([])),
    });
    expect(resolveWingToolsView({ config: config(true), session: staleDenied, status })).toEqual({
      kind: "denied",
    });
    expect(asked).toBe(0);
  });

  it("separates loading, ready, refused and unreachable status requests", () => {
    const view = (status: AsyncResult.AsyncResult<typeof on.value, unknown>) =>
      resolveWingToolsView({
        config: config(true),
        session: session([AuthOrchestrationReadScope]),
        status: () => status,
      });
    expect(view(AsyncResult.initial())).toEqual({ kind: "loading" });
    expect(view(on)).toEqual({ kind: "ready", status: on.value, installs: false });
    expect(
      resolveWingToolsView({
        config: {
          environment: { capabilities: { wingTools: true, wingToolInstall: true } },
        } as unknown as Pick<ServerConfig, "environment">,
        session: session([AuthOrchestrationReadScope]),
        status: () => on,
      }),
    ).toMatchObject({ kind: "ready", installs: true });
    expect(
      view(
        AsyncResult.failure(
          Cause.fail(
            new EnvironmentAuthorizationError({
              ...authScopeRequiredResponse(AuthOrchestrationReadScope),
              message: "denied",
            }),
          ),
        ),
      ),
    ).toEqual({ kind: "denied" });
    expect(view(AsyncResult.failure(Cause.fail(new Error("socket closed"))))).toEqual({
      kind: "unreachable",
    });
  });

  it("reports a rejected session as denied and keeps the last good session through a failed recheck", () => {
    const status = () => on;
    const rejected = AsyncResult.failure<AuthSessionState, unknown>(
      Cause.fail(
        new RemoteEnvironmentAuthUndeclaredStatusError({
          status: 401,
          requestUrl: "https://laptop.example/api/auth/session",
        }),
      ),
    );
    expect(resolveWingToolsView({ config: config(true), session: rejected, status })).toEqual({
      kind: "denied",
    });
    const dropped = AsyncResult.failure<AuthSessionState, unknown>(
      Cause.fail(new Error("socket closed")),
    );
    expect(resolveWingToolsView({ config: config(true), session: dropped, status })).toEqual({
      kind: "unreachable",
    });
    const stale = AsyncResult.failure(Cause.fail(new Error("socket closed")), {
      previousSuccess: Option.some(session([AuthOrchestrationReadScope])),
    });
    expect(resolveWingToolsView({ config: config(true), session: stale, status })).toEqual({
      kind: "ready",
      status: on.value,
      installs: false,
    });
  });
});

describe("restartIfFailed", () => {
  it("restarts a failed subscription and leaves a live one alone", () => {
    let starts = 0;
    const subscription = Atom.make(() => {
      starts++;
      return starts === 1
        ? AsyncResult.failure(Cause.fail(new Error("stream ended")))
        : AsyncResult.success("ok");
    });
    const registry = AtomRegistry.make();
    const unmount = registry.mount(subscription);
    restartIfFailed(registry, subscription);
    expect(registry.get(subscription)).toMatchObject({ _tag: "Success", value: "ok" });
    restartIfFailed(registry, subscription);
    expect(starts).toBe(2);
    unmount();
  });
});

describe("isBitwingOn", () => {
  it("counts Weavewing's own copy only once its ledger is allowed", () => {
    const view = (ledger?: { readonly state: "needs-approval" | "approved" | "blocked" }) =>
      ({
        kind: "ready",
        installs: true,
        status: {
          bitwing: { state: "on", ...(ledger ? { managed: "in-use" as const, ledger } : {}) },
        },
      }) as const;
    expect(isBitwingOn(view())).toBe(true);
    expect(isBitwingOn(view({ state: "needs-approval" }))).toBe(false);
    expect(isBitwingOn(view({ state: "blocked" }))).toBe(false);
    expect(isBitwingOn(view({ state: "approved" }))).toBe(true);
    expect(isBitwingOn({ kind: "loading" })).toBe(false);
  });
});
