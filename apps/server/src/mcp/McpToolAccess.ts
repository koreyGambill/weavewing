import {
  type EnvironmentId,
  type OrchestrationV2LinkOrigin,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ThreadId,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";
import * as Struct from "effect/Struct";
import type * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { McpSchema } from "effect/ai";
import type { Tool, Toolkit } from "effect/ai";

import {
  DispatchModeLimit,
  type DispatchModeRefusal,
} from "../orchestration-v2/DispatchModeLimit.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as AutomationLimits from "../scheduledTasks/AutomationLimits.ts";
import {
  assertNotLinked,
  assertSameLink,
  callerLinkOrigin,
  fencingLinkOrigin,
} from "./linkOrigin.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import { resolveInteractionMode, resolveRuntimeMode } from "./delegatedTaskModes.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import { isThreadsMoved, readUnmoved, type ThreadsMovedError } from "../profiles/moves.ts";
import { agentHome } from "../profiles/homes.ts";
import {
  assertFullAccess,
  assertLiveCaller,
  assertTargetWithinLimits,
  type Caller,
  loadCaller,
  readCaller,
  unavailable,
} from "./threadAccess.ts";

/** Private constructors only enforce types; the token also blocks runtime construction. */
const builtHere: unique symbol = Symbol("weave/mcp/McpToolAccess/builtHere");

const refuseOutsideConstruction = (token: symbol) => {
  if (token !== builtHere) {
    throw new TypeError("Only McpToolAccess builds MCP tool declarations and handler layers.");
  }
};

let declare: <P, A, E, R>(
  handle: (params: P) => Effect.Effect<A, E, R>,
  remote: RemoteCheck<P> | undefined,
  forwarded?: Forwarded<P, A, E, R>,
) => Declaration<(params: P) => Effect.Effect<A, E, R>>;

/**
 * What a call bound for a linked environment checks here before it goes: the
 * caller, not the thread or project it names, which live there and are
 * checked there. `undefined` for tools that act as the calling thread itself.
 */
type RemoteCheck<P> = (
  params: P,
) => Effect.Effect<unknown, OrchestratorMcpFailure, Effect.Services<typeof writingCaller>>;
let remoteCheckOf: <Handler>(declaration: Declaration<Handler>) => RemoteCheck<never> | undefined;

/** What a call answered in a linked environment does here before it returns. */
type Forwarded<P, A, E, R> = (
  params: P,
  environmentId: EnvironmentId,
  result: A,
) => Effect.Effect<A, E, R>;
let forwardedOf: <Handler>(
  declaration: Declaration<Handler>,
) => Forwarded<never, unknown, unknown, unknown> | undefined;

type CheckedHandlerOf<D> = D extends Declaration<infer Handler> ? Handler : never;

interface CheckedHandler extends Struct.Lambda {
  <Handler>(declaration: Declaration<Handler>): Handler;
  readonly "~lambda.out": CheckedHandlerOf<this["~lambda.in"]>;
}
let checkedHandler: CheckedHandler;

let handlersLayer: <Tools extends Record<string, Tool.Any>, EX, RX>(
  layer: Layer.Layer<Tool.HandlersFor<Tools>, EX, RX>,
) => HandlersLayer<Tools, EX, RX>;

/** weave/no-raw-mcp-registration confines Effect's unchecked registration API to McpHttpServer. */
export class Declaration<out Handler> {
  readonly #handle: Handler;
  readonly #remote: RemoteCheck<never> | undefined;
  readonly #forwarded: Forwarded<never, unknown, unknown, unknown> | undefined;
  private constructor(
    token: typeof builtHere,
    handle: Handler,
    remote: RemoteCheck<never> | undefined,
    forwarded: Forwarded<never, unknown, unknown, unknown> | undefined,
  ) {
    refuseOutsideConstruction(token);
    this.#handle = handle;
    this.#remote = remote;
    this.#forwarded = forwarded;
  }
  static {
    declare = (handle, remote, forwarded) =>
      new Declaration(
        builtHere,
        handle,
        remote,
        forwarded as Forwarded<never, unknown, unknown, unknown> | undefined,
      );
    checkedHandler = Struct.lambda<CheckedHandler>((declaration) => declaration.#handle);
    remoteCheckOf = (declaration) => declaration.#remote;
    forwardedOf = (declaration) => declaration.#forwarded;
  }
}

const refuseReadOnlyClient = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) =>
    scope.client?.access === "read-only" || scope.client?.access === "post-to-feeds"
      ? Effect.fail(
          new OrchestratorMcpFailure({
            code: "capability_denied",
            message:
              scope.client.access === "read-only"
                ? "This tool changes the environment, and this MCP client was approved for read-only access."
                : "This MCP client was approved only to post to feeds here, with weave_channel_post.",
          }),
        )
      : Effect.void,
  ),
);

const writingCaller = refuseReadOnlyClient.pipe(
  Effect.andThen(loadCaller()),
  Effect.tap(assertLiveCaller),
);

const orchestratingCaller = refuseReadOnlyClient.pipe(
  Effect.andThen(readCaller()),
  Effect.tap(assertLiveCaller),
);

const requireThreadCaller = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, "This tool")),
);

/**
 * Declarations whose answer can hold words of other threads, which may move while they read, with
 * the calls that do: a tool that also writes reads in only some of them.
 */
const ofOtherThreads = new WeakMap<Declaration<unknown>, (params: never) => boolean>();
const always = () => true;

/** Declarations that only read; a limited automation may still route these to a link. */
const readOnlyDeclarations = new WeakSet<Declaration<unknown>>();

export const reads = <P, A, E, R>(handle: (params: P) => Effect.Effect<A, E, R>) => {
  const declaration = declare(
    (params: P) => handle(params),
    () => Effect.void,
  );
  readOnlyDeclarations.add(declaration);
  ofOtherThreads.set(declaration, always);
  return declaration;
};

/** Work in a linked environment would escape the limits of the caller's automation. */
const refuseLinkedFromLimitedAutomation = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const limits = yield* Effect.serviceOption(AutomationLimits.AutomationLimits);
  if (scope.thread !== undefined && Option.isSome(limits)) {
    yield* limits.value.refuseOutside(scope.thread.threadId, "act in a linked environment");
  }
});

// Each of these reads holds one of the server's four SQLite readers for seconds on a large
// database. A burst of agents reading history took every reader, and UI reads waited behind them.
const historyReads = Semaphore.makeUnsafe(2);

/** A read over many threads or a whole timeline. Only two run at once; the rest wait their turn. */
export const readsHistory = <P, A, E, R>(handle: (params: P) => Effect.Effect<A, E, R>) =>
  reads((params: P) => historyReads.withPermits(1)(handle(params)));

export const readsAsCaller = <P, A, E, R>(handle: (params: P) => Effect.Effect<A, E, R>) =>
  declare((params: P) => requireThreadCaller.pipe(Effect.flatMap(() => handle(params))), undefined);

/** As `readsAsCaller`, for what other threads hold too, such as rules in force for a project. */
export const readsAsCallerOfOthers = <P, A, E, R>(
  handle: (params: P) => Effect.Effect<A, E, R>,
) => {
  const declaration = readsAsCaller(handle);
  ofOtherThreads.set(declaration, always);
  return declaration;
};

export const actsAsCaller = <P, A, E, R>(
  handle: (params: P) => Effect.Effect<A, E, R>,
  options?: { readonly fullAccessRequired: string },
) =>
  declare(
    (params: P) =>
      requireThreadCaller.pipe(
        Effect.andThen(writingCaller),
        Effect.tap((caller) =>
          options === undefined
            ? Effect.void
            : assertFullAccess(caller, options.fullAccessRequired),
        ),
        Effect.flatMap(() => handle(params)),
      ),
    undefined,
  );

/**
 * Changes something that belongs to no thread, such as a pending upload or a
 * scheduled task. Work a linked environment started may not: none of it
 * carries the link's origin, so none of it is that link's.
 */
export const writes = <P, A, E, R>(
  handle: (params: P) => Effect.Effect<A, E, R>,
  options?: {
    /** Whether a linked caller may make it, as for uploads its own sends need. */
    readonly linkedCallers?: "allowed";
  },
) =>
  declare(
    (params: P) =>
      orchestratingCaller.pipe(
        Effect.tap((caller) =>
          options?.linkedCallers === "allowed"
            ? Effect.void
            : assertNotLinked(caller, "change this environment's scheduled tasks"),
        ),
        Effect.flatMap(() => handle(params)),
      ),
    () => orchestratingCaller,
  );

/**
 * Posts to a feed. A Post-to-feeds client, linked or not, holds no other capability and is let
 * through here; the post itself keeps it to its grant's feeds. Everyone else is checked as for
 * `writes`, so a fenced link still cannot post.
 */
export const postsToFeeds = <P, A, E, R>(handle: (params: P) => Effect.Effect<A, E, R>) =>
  declare(
    (params: P) =>
      McpInvocationContext.McpInvocationContext.pipe(
        Effect.flatMap((scope) =>
          scope.thread === undefined && scope.client?.access === "post-to-feeds"
            ? Effect.void
            : orchestratingCaller.pipe(
                Effect.tap((caller) => assertNotLinked(caller, "post to this environment's feeds")),
              ),
        ),
        Effect.flatMap(() => handle(params)),
      ),
    () => orchestratingCaller,
  );

/** Requires handler capability checks, not thread control; linked work is refused the same way. */
export const writesWithCapability = <P, A, E, R>(handle: (params: P) => Effect.Effect<A, E, R>) =>
  declare(
    (params: P) =>
      writingCaller.pipe(
        Effect.tap((caller) => assertNotLinked(caller, "start work here that is not its link's")),
        Effect.flatMap(() => handle(params)),
      ),
    () => writingCaller,
  );

/** What a write to a thread other than the caller's checks: its modes and its link. */
const admitTarget = Effect.fn("McpToolAccess.admitTarget")(function* (
  caller: Caller,
  threadId: ThreadId,
) {
  if (threadId === caller.scope.thread?.threadId) return;
  const target = yield* caller.threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
  if (target === null || target.deletedAt !== null) return;
  yield* assertTargetWithinLimits(caller.limits, target);
  yield* assertSameLink(caller, target);
});

/**
 * For a tool that sends to threads it finds as it runs, such as those an override reaches, rather
 * than threads named in its input: `handle` gets a check each thread must pass first, the one
 * `writesThreads` applies to a named thread plus the orchestration capability, and its dispatches
 * stay within the caller's modes.
 */
export const withThreadSendCheck = Effect.fn("McpToolAccess.withThreadSendCheck")(function* <
  A,
  E,
  R,
>(
  handle: (
    admit: (threadId: ThreadId) => Effect.Effect<void, OrchestratorMcpFailure>,
  ) => Effect.Effect<A, E, R>,
) {
  const caller = yield* writingCaller;
  const orchestrates = yield* Effect.result(orchestratingCaller);
  const refused = yield* Ref.make<DispatchModeRefusal | undefined>(undefined);
  const linkSessionId = fencingLinkOrigin(caller)?.sessionId;
  return yield* handle((threadId) =>
    Result.isFailure(orchestrates)
      ? Effect.fail(orchestrates.failure)
      : admitTarget(caller, threadId),
  ).pipe(
    Effect.provideService(DispatchModeLimit, {
      ...caller.limits,
      refused,
      ...(linkSessionId === undefined ? {} : { linkSessionId }),
    }),
  );
});

export const writesThreads = <P, A, E, R>(
  threads: (params: P) => ReadonlyArray<ThreadId | undefined>,
  handle: (params: P) => Effect.Effect<A, E, R>,
) =>
  declare(
    (params: P) =>
      Effect.gen(function* () {
        const caller = yield* writingCaller;
        for (const threadId of threads(params)) {
          if (threadId !== undefined) yield* admitTarget(caller, threadId);
        }
        // Modes can rise after this check; the orchestrator rechecks under lock and records refusal before handlers wrap errors.
        const refused = yield* Ref.make<DispatchModeRefusal | undefined>(undefined);
        const linkSessionId = fencingLinkOrigin(caller)?.sessionId;
        return yield* handle(params).pipe(
          Effect.provideService(DispatchModeLimit, {
            ...caller.limits,
            refused,
            ...(linkSessionId === undefined ? {} : { linkSessionId }),
          }),
          Effect.catch((error) =>
            Effect.flatMap(Ref.get(refused), (refusal) =>
              Effect.fail<E | OrchestratorMcpFailure>(
                refusal === undefined ? error : escalationDenied(refusal),
              ),
            ),
          ),
        );
      }),
    () => writingCaller,
  );

const escalationDenied = (refusal: DispatchModeRefusal) =>
  new OrchestratorMcpFailure({
    code:
      refusal.mode === "runtime"
        ? "runtime_mode_escalation_denied"
        : "interaction_mode_escalation_denied",
    message: `Thread ${refusal.threadId} now runs in ${refusal.runtimeMode}/${refusal.interactionMode} mode, above this caller's. Its user changed it while this call ran.`,
  });

export interface StartedModes {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  /** The linked environment the caller acts for. The thread must carry it. */
  readonly linkOrigin: OrchestrationV2LinkOrigin | undefined;
}

/**
 * Starts threads with the modes `modes` requests, which may not be broader
 * than the caller's. `linked` says what a linked caller gets: threads stamped
 * with its `linkOrigin`, or a refusal where the tool cannot carry one.
 */
export const startsThreads = <P, A, E, R>(
  modes: (params: P) => {
    readonly runtimeMode?: RuntimeMode | undefined;
    readonly interactionMode?: ProviderInteractionMode | undefined;
  },
  handle: (params: P, modes: StartedModes) => Effect.Effect<A, E, R>,
  linked: "stamped" | { readonly refused: string },
) => {
  const started = Effect.fn("McpToolAccess.started")(function* (caller: Caller, params: P) {
    const requested = modes(params);
    return {
      runtimeMode: yield* resolveRuntimeMode(caller.limits.runtimeMode, requested.runtimeMode),
      interactionMode: yield* resolveInteractionMode(
        caller.limits.interactionMode,
        requested.interactionMode,
      ),
      linkOrigin: callerLinkOrigin(caller),
    } satisfies StartedModes;
  });
  return declare(
    (params: P) =>
      Effect.gen(function* () {
        const caller = yield* writingCaller;
        if (linked !== "stamped") yield* assertNotLinked(caller, linked.refused);
        return yield* handle(params, yield* started(caller, params));
      }),
    (params: P) => Effect.flatMap(writingCaller, (caller) => started(caller, params)),
  );
};

/** One tool with two access rules, picked per call, such as create versus update. */
export const either = <P, A, E, R, A2, E2, R2>(
  useFirst: (params: P) => boolean,
  first: Declaration<(params: P) => Effect.Effect<A, E, R>>,
  second: Declaration<(params: P) => Effect.Effect<A2, E2, R2>>,
) => {
  const remotes = [remoteCheckOf(first), remoteCheckOf(second)] as ReadonlyArray<
    RemoteCheck<P> | undefined
  >;
  const declaration = declare(
    (params: P): Effect.Effect<A | A2, E | E2, R | R2> =>
      useFirst(params) ? checkedHandler(first)(params) : checkedHandler(second)(params),
    (params) =>
      remotes[useFirst(params) ? 0 : 1]?.(params) ??
      Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "This action acts as the calling thread, which is here. Omit environmentId.",
        }),
      ),
  );
  const [firstReads, secondReads] = [ofOtherThreads.get(first), ofOtherThreads.get(second)];
  if (firstReads !== undefined || secondReads !== undefined)
    ofOtherThreads.set(
      declaration,
      (params: P) => (useFirst(params) ? firstReads : secondReads)?.(params as never) === true,
    );
  return declaration;
};

/**
 * `declaration`, whose result from a linked environment then goes through
 * `forwarded` here, for what this environment records about the call.
 */
export const afterForwarding = <P, A, E, R, E2, R2>(
  declaration: Declaration<(params: P) => Effect.Effect<A, E, R>>,
  forwarded: Forwarded<P, A, E2, R2>,
) =>
  declare(
    checkedHandler(declaration) as (params: P) => Effect.Effect<A, E | E2, R | R2>,
    remoteCheckOf(declaration) as RemoteCheck<P> | undefined,
    forwarded,
  );

const fullAccessRequired =
  "Changing projects or environment settings needs a live full-access/default calling thread or a full-access client.";

const environmentWrite = (linkedRefusal: string, fullAccessRefusal: string) =>
  orchestratingCaller.pipe(
    Effect.tap((caller) => assertNotLinked(caller, linkedRefusal)),
    Effect.tap((caller) => assertFullAccess(caller, fullAccessRefusal)),
  );

/**
 * The access `writesEnvironment` requires, for a tool declared narrower whose call reaches every
 * thread in a project or here, now and later, which only some calls or stored entries do.
 */
export const environmentWriteAccess = (what: string) =>
  Effect.asVoid(
    environmentWrite(
      what,
      `To ${what}, the calling thread must be live in full-access/default mode, or the caller a full-access client.`,
    ),
  );

/** Recheck after waits before writing; caller modes may have changed. */
export const writesEnvironment = <P, A, E, R>(
  handle: (
    params: P,
    check: Effect.Effect<Caller, OrchestratorMcpFailure, CheckServices>,
  ) => Effect.Effect<A, E, R>,
  options?: {
    /**
     * Whether a linked caller may make it, as for adding a project: it leaves
     * everything already here as it was.
     */
    readonly linkedCallers?: "allowed";
    /** Refuses the call before it goes to a linked environment, which refuses linked callers anyway. */
    readonly hereOnly?: string;
  },
) => {
  const check =
    options?.linkedCallers === "allowed"
      ? orchestratingCaller.pipe(
          Effect.tap((caller) => assertFullAccess(caller, fullAccessRequired)),
        )
      : environmentWrite("change projects or environment settings", fullAccessRequired);
  return declare(
    (params: P) => check.pipe(Effect.flatMap(() => handle(params, check))),
    // Linked work never reaches a link at all; that is checked as the call goes.
    () =>
      options?.hereOnly === undefined
        ? orchestratingCaller.pipe(
            Effect.tap((caller) => assertFullAccess(caller, fullAccessRequired)),
          )
        : Effect.fail(
            new OrchestratorMcpFailure({ code: "invalid_request", message: options.hereOnly }),
          ),
  );
};

type CheckServices = Effect.Services<typeof orchestratingCaller>;

type Declarations<Handlers> = {
  readonly [Name in keyof Handlers]: Declaration<Handlers[Name]> & NotCallable;
};

type NotCallable = { readonly call?: never } & { readonly apply?: never };

export type Handlers<Tools extends Record<string, Tool.Any>> = Declarations<
  Toolkit.HandlersFrom<Tools>
>;

export class HandlersLayer<Tools extends Record<string, Tool.Any>, EX = never, RX = never> {
  readonly #layer: Layer.Layer<Tool.HandlersFor<Tools>, EX, RX>;
  private constructor(
    token: typeof builtHere,
    layer: Layer.Layer<Tool.HandlersFor<Tools>, EX, RX>,
  ) {
    refuseOutsideConstruction(token);
    this.#layer = layer;
  }
  static {
    handlersLayer = (layer) => new HandlersLayer(builtHere, layer);
  }
  static layer<Tools extends Record<string, Tool.Any>, EX, RX>(
    handlers: HandlersLayer<Tools, EX, RX>,
  ) {
    return handlers.#layer;
  }
}

const checkedHandlers = <Handlers>(declarations: Declarations<Handlers>): Handlers =>
  Struct.map(declarations, checkedHandler);

/**
 * A tool runs in a linked environment when its parameters take this target
 * as `environmentId`. Other tools may name an environment for their own
 * reasons, such as the one to link or to move a thread to.
 */
const takesLinkedEnvironment = (tool: Tool.Any) => {
  const parameters: unknown = tool.parametersSchema;
  return (
    Predicate.hasProperty(parameters, "fields") &&
    Predicate.hasProperty(parameters.fields, "environmentId") &&
    parameters.fields.environmentId === OrchestratorMcpEnvironmentTarget
  );
};

/** What comparing the count of moves adds to a tool's own failures, as its caller is told it. */
const asToolFailure = <E>(error: E | ThreadsMovedError | SqlError.SqlError) =>
  isThreadsMoved(error) || SqlError.isSqlError(error)
    ? new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message })
    : error;

const linkOutOfReach = new OrchestratorMcpFailure({
  code: "capability_denied",
  message:
    "Linked computers can't be reached from this profile. Only threads of the first profile can work there.",
});

const linksUnavailable = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message: "This environment cannot reach linked environments.",
});

/**
 * Every tool that takes a linked environment runs there the same way: its
 * declaration checks the caller here, and the same call goes to the other
 * environment, which checks the rest. The handler here never sees
 * `environmentId`, so it cannot leak into what it writes.
 */
const routed = Effect.fn("McpToolAccess.routed")(function* <Tools extends Record<string, Tool.Any>>(
  toolkit: Toolkit.Toolkit<Tools>,
  declarations: Handlers<Tools>,
  checked: Toolkit.HandlersFrom<Tools>,
) {
  // Optional so toolkits that never leave this environment build without it.
  const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
  // Likewise; the server's own layers always hold the database.
  const database = yield* Effect.serviceOption(SqlClient.SqlClient);
  const handlers: Record<string, unknown> = { ...checked };
  for (const [name, declaration] of Object.entries<Declaration<unknown>>(declarations)) {
    const tool = toolkit.tools[name];
    if (tool === undefined) continue;
    const holdsOthers = ofOtherThreads.get(declaration) as
      | ((params: object) => boolean)
      | undefined;
    if (Option.isSome(database) && holdsOthers !== undefined) {
      const run = handlers[name] as (
        params: object,
      ) => Effect.Effect<unknown, Tool.Failure<Tools[keyof Tools]>>;
      handlers[name] = (params: object) =>
        holdsOthers(params)
          ? readUnmoved(database.value)(run(params)).pipe(Effect.mapError(asToolFailure))
          : run(params);
    }
    const remote = remoteCheckOf(declaration);
    if (
      remote === undefined &&
      Context.getOrUndefined(tool.annotations, McpSchema.EnabledWhen) !==
        McpInvocationContext.hiddenFromOutsideClients
    )
      return yield* Effect.die(
        `${name} acts as its calling thread, so outside clients must not be offered it.`,
      );
    if (!takesLinkedEnvironment(tool)) continue;
    const forwarded = forwardedOf(declaration) as
      | Forwarded<object, unknown, Tool.Failure<Tools[keyof Tools]>, never>
      | undefined;
    if (remote === undefined)
      return yield* Effect.die(
        `${name} takes a linked environment, but it acts as its calling thread, which is here.`,
      );
    const here = handlers[name] as (
      params: object,
    ) => Effect.Effect<unknown, Tool.Failure<Tools[keyof Tools]>>;
    handlers[name] = ({ environmentId, ...params }: { readonly environmentId?: EnvironmentId }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const target = PeerForwarding.remoteTarget(scope, environmentId);
        if (target === undefined) return yield* here(params);
        if (scope.linkedEnvironments === false) return yield* PeerForwarding.linkedEnvironmentsOff;
        if (!readOnlyDeclarations.has(declaration)) yield* refuseLinkedFromLimitedAutomation;
        yield* (remote as RemoteCheck<typeof params>)(params);
        if (Option.isNone(forwarding)) return yield* linksUnavailable;
        const result = yield* forwarding.value.call(scope, tool, target, {
          ...params,
          environmentId,
        });
        // The caller can have moved while the linked computer answered. What a write did there stays
        // done, so its answer is kept.
        if (Option.isSome(database) && holdsOthers?.(params) === true) {
          const caller = yield* agentHome(database.value).pipe(Effect.mapError(asToolFailure));
          if (caller?.homeProfileId !== undefined) return yield* linkOutOfReach;
        }
        return forwarded === undefined ? result : yield* forwarded(params, target, result);
      });
  }
  return handlers as Toolkit.HandlersFrom<Tools>;
});

export const toLayer = <Tools extends Record<string, Tool.Any>, EX = never, RX = never>(
  toolkit: Toolkit.Toolkit<Tools>,
  build: Handlers<Tools> | Effect.Effect<Handlers<Tools>, EX, RX>,
): HandlersLayer<Tools, EX, Exclude<RX, Scope.Scope>> => {
  // Checked as soon as they are given, so a forged declaration fails here.
  const withDeclarations = (declarations: Handlers<Tools>) =>
    routed(toolkit, declarations, checkedHandlers(declarations));
  return handlersLayer(
    toolkit.toLayer(
      Effect.isEffect(build) ? Effect.flatMap(build, withDeclarations) : withDeclarations(build),
    ),
  );
};
