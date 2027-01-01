import {
  AuthOrchestrationOperateScope,
  type AuthSessionState,
  type EnvironmentId,
  requiredScopesForServerSettingsPatch,
  type RuntimeMode,
  type ServerConfig,
  type ServerSettingsPatch,
  sessionGrantsScope,
  type ThreadId,
} from "@weave/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

interface Shell {
  readonly id: ThreadId;
  readonly environmentId: EnvironmentId;
  readonly itemCount: number;
  readonly latestRun: unknown;
  readonly runtimeMode: RuntimeMode;
}

const hasStarted = (thread: Shell): boolean => thread.latestRun !== null || thread.itemCount > 0;

const ASKS_FIRST = { defaultRuntimeMode: "approval-required" } satisfies ServerSettingsPatch;
const EXPLAINED = { fullAccessExplained: true } satisfies ServerSettingsPatch;
/** What an answer takes: saving both settings, and changing the threads that exist. */
const ANSWER_SCOPES = [
  AuthOrchestrationOperateScope,
  ...requiredScopesForServerSettingsPatch({ ...ASKS_FIRST, ...EXPLAINED }),
];

/**
 * The config of every computer of somebody who has never written a message, or null for everybody
 * else. Anything unknown counts as having written: a computer that is offline or older may hold
 * threads. Null also covers a computer where the user may not save an answer.
 */
export function createNewcomerConfigsAtom(sources: {
  readonly catalog: Atom.Atom<{
    readonly isReady: boolean;
    readonly entries: { readonly size: number };
  }>;
  readonly presentations: Atom.Atom<
    ReadonlyMap<EnvironmentId, { readonly connection: { readonly phase: string } }>
  >;
  readonly config: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>;
  readonly session: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>;
  /** "live" once a computer's thread list is complete and current. */
  readonly listStatus: (environmentId: EnvironmentId) => Atom.Atom<string>;
  readonly threads: Atom.Atom<ReadonlyArray<Shell>>;
}) {
  // A config says until the next connection that nobody has written, even once somebody has.
  let hasWritten = false;
  return Atom.make((get): ReadonlyArray<ServerConfig> | null => {
    const catalog = get(sources.catalog);
    const presentations = get(sources.presentations);
    if (hasWritten || !catalog.isReady || presentations.size < catalog.entries.size) return null;
    const configs: ServerConfig[] = [];
    for (const [environmentId, { connection }] of presentations) {
      const config = get(sources.config(environmentId));
      if (config?.awaitsFirstMessage !== true || connection.phase !== "connected") return null;
      // An answer could not reach the threads of a list that is still loading.
      if (get(sources.listStatus(environmentId)) !== "live") return null;
      const session = AsyncResult.getOrElse(get(sources.session(environmentId)), () => null);
      if (session === null || !ANSWER_SCOPES.every((scope) => sessionGrantsScope(session, scope)))
        return null;
      configs.push(config);
    }
    hasWritten = get(sources.threads).some(hasStarted);
    return hasWritten ? null : configs;
  });
}

/**
 * Saves the answer to the full access notice for all devices, and returns the computers where
 * something still has full access. Asking first covers new threads and all that exist already.
 */
export async function answerFullAccess(input: {
  readonly configs: ReadonlyArray<ServerConfig>;
  readonly asksFirst: boolean;
  readonly readThreads: () => ReadonlyArray<Shell>;
  /** Whether the computer's thread list is complete at this moment. */
  readonly isListLive: (environmentId: EnvironmentId) => boolean;
  readonly save: (environmentId: EnvironmentId, patch: ServerSettingsPatch) => Promise<boolean>;
  readonly supervise: (environmentId: EnvironmentId, threadId: ThreadId) => Promise<boolean>;
}): Promise<ReadonlyArray<string>> {
  const { asksFirst, configs, isListLive, readThreads, save, supervise } = input;
  const askOn = async ({ environment: { environmentId } }: ServerConfig): Promise<boolean> => {
    // The default first, so no thread that opens meanwhile is missed.
    const isDefault = await save(environmentId, ASKS_FIRST);
    const isComplete = isListLive(environmentId);
    const changed = await Promise.all(
      readThreads()
        .filter(
          (thread) =>
            thread.environmentId === environmentId &&
            thread.runtimeMode === "full-access" &&
            !hasStarted(thread),
        )
        .map(({ id }) => supervise(environmentId, id)),
    );
    return isDefault && isComplete && changed.every(Boolean);
  };
  const done = asksFirst ? await Promise.all(configs.map(askOn)) : [];
  const failed = configs.filter((_, index) => done[index] === false);
  // Only a whole answer counts for good; otherwise the notice may come back.
  if (failed.length === 0)
    await Promise.all(configs.map(({ environment }) => save(environment.environmentId, EXPLAINED)));
  return failed.map(({ environment }) => environment.label);
}
