import {
  AntigravitySettings,
  isProviderNativeSubagentThread,
  OrchestrationV2GetNativeChildWorkError,
  type OrchestrationV2GetNativeChildWorkInput,
  type OrchestrationV2GetNativeChildWorkResult,
} from "@t3tools/contracts";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { readAntigravityChildWork } from "../provider/acp/AntigravityChildWork.ts";
import * as ServerConfig from "../config.ts";
import { resolveAntigravityProfiles } from "../provider/antigravityAuthSupport.ts";
import { resolveAntigravityUserHome } from "../provider/Drivers/AntigravitySkills.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const decodeAntigravitySettings = Schema.decodeUnknownOption(AntigravitySettings);

/** Reads what a provider-native subagent's children did, on demand. Other providers stream real child sessions. */
export class NativeChildWorkQuery extends Context.Service<
  NativeChildWorkQuery,
  {
    readonly getNativeChildWork: (
      input: OrchestrationV2GetNativeChildWorkInput,
    ) => Effect.Effect<
      OrchestrationV2GetNativeChildWorkResult,
      OrchestrationV2GetNativeChildWorkError
    >;
  }
>()("t3/orchestration-v2/NativeChildWorkQuery") {}

const NO_CHILDREN: OrchestrationV2GetNativeChildWorkResult = { children: [] };

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const settings = yield* ServerSettingsService;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const digest = yield* Digest.Digest;
  const path = yield* Path.Path;

  const getNativeChildWork = Effect.fn("NativeChildWorkQuery.getNativeChildWork")(
    function* (input: OrchestrationV2GetNativeChildWorkInput) {
      const { thread } = yield* threads.getThreadRecords(input.threadId, []);
      const parentThreadId = thread.lineage.parentThreadId;
      if (
        !isProviderNativeSubagentThread(thread) ||
        parentThreadId === null ||
        thread.forkedFrom?.type !== "node"
      ) {
        return NO_CHILDREN;
      }
      const subagentId = thread.forkedFrom.nodeId;
      const { subagents } = yield* threads.getThreadRecords(parentThreadId, ["subagents"]);
      const subagent = subagents.find(
        (candidate) => candidate.id === subagentId && candidate.childThreadId === thread.id,
      );
      const nativeTaskId = subagent?.nativeTaskRef?.nativeId;
      if (
        subagent?.driver !== "antigravity" ||
        subagent.origin !== "provider_native" ||
        subagent.runId === null ||
        !nativeTaskId
      ) {
        return NO_CHILDREN;
      }
      const others = subagents.filter(
        (candidate) =>
          candidate.id !== subagent.id &&
          candidate.driver === "antigravity" &&
          candidate.origin === "provider_native" &&
          candidate.providerInstanceId === subagent.providerInstanceId,
      );
      const { runs, providerThreads, attempts } = yield* threads.getThreadRecords(
        parentThreadId,
        ["runs", "providerThreads", "attempts"],
        { runIds: [subagent.runId, ...others.flatMap((other) => other.runId ?? [])] },
      );
      const providerThreadOf = (runId: string | null) => {
        const providerThreadId = runs.find((run) => run.id === runId)?.providerThreadId;
        return providerThreads.find((candidate) => candidate.id === providerThreadId);
      };
      // A recovered run replaces the provider thread's native session, so a batch is read from
      // the sessions its run's attempts ran in before the thread's current one.
      const nativeSessionsOf = (runId: string | null) => {
        const providerThread = providerThreadOf(runId);
        if (providerThread?.providerInstanceId !== subagent.providerInstanceId) return [];
        const attempted = attempts
          .filter((attempt) => attempt.runId === runId)
          .toSorted((left, right) => right.attemptOrdinal - left.attemptOrdinal)
          .flatMap((attempt) =>
            attempt.nativeThreadId === undefined || attempt.nativeThreadId.startsWith("pending:")
              ? []
              : [attempt.nativeThreadId],
          );
        const current = providerThread.nativeThreadRef?.nativeId;
        return [...new Set([...attempted, ...(current ? [current] : [])])];
      };
      const rootSessionIds = nativeSessionsOf(subagent.runId);
      if (rootSessionIds.length === 0) return NO_CHILDREN;
      const entry = (yield* settings.getSettings).providerInstances[subagent.providerInstanceId];
      const environment = yield* mergeProviderInstanceEnvironment(
        entry?.environment,
        yield* HostProcess.Environment,
      );
      const profiles = yield* resolveAntigravityProfiles({
        stateDir,
        instanceId: subagent.providerInstanceId,
        settings: Option.getOrElse(decodeAntigravitySettings(entry?.config ?? {}), () => ({
          homePath: "",
          authMethod: "oauth-personal" as const,
        })),
        userHome: resolveAntigravityUserHome(
          yield* HostProcess.Platform,
          environment,
          yield* HostProcess.HomeDirectory,
        ),
      }).pipe(Effect.provideService(Digest.Digest, digest), Effect.provideService(Path.Path, path));
      for (const rootSessionId of rootSessionIds) {
        const children = yield* readAntigravityChildWork({
          appDataDirectories: profiles.sessionDirectories,
          rootSessionId,
          nativeTaskId,
          launch: { title: subagent.title, prompt: subagent.prompt },
          // Only batches from the same agent session can share its records.
          siblings: others.flatMap((other) => {
            const id = other.nativeTaskRef?.nativeId;
            return id && nativeSessionsOf(other.runId).includes(rootSessionId)
              ? [{ nativeTaskId: id, title: other.title, prompt: other.prompt }]
              : [];
          }),
        });
        if (children.length > 0) return { children };
      }
      return NO_CHILDREN;
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetNativeChildWorkError({ threadId: input.threadId, cause }),
        ),
      ),
  );

  return NativeChildWorkQuery.of({ getNativeChildWork });
});

export const layer = Layer.effect(NativeChildWorkQuery, make);
