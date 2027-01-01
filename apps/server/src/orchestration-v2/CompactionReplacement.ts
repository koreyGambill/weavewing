import {
  compactionOverrideAtGeneration,
  StoredThreadCompaction,
  type ProviderCompactionReplacement,
  type SharedServerSettings,
} from "@weave/contracts";
import { compactionConnectionGeneration, ServerSettingsError } from "@weave/contracts/settings";
import { Effect, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import type { SqlClient } from "effect/sql/SqlClient";
import { validateCompactionReplacement } from "../serverSettings.ts";

const decodeOverride = Schema.decodeUnknownEffect(Schema.fromJsonString(StoredThreadCompaction));
const encodeFingerprint = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const previewError = (cause: unknown) =>
  new ServerSettingsError({
    settingsPath: "compaction",
    operation: "preview-compaction-replacement",
    cause,
  });

export const readCompactionReplacementPreview = Effect.fn("compaction.readReplacementPreview")(
  function* (sql: SqlClient, settings: SharedServerSettings, input: ProviderCompactionReplacement) {
    yield* validateCompactionReplacement(settings, input);
    const generation = compactionConnectionGeneration(settings, input.instanceId);
    const path = `$.compactionOverrides.${input.instanceId}`;
    const rows = yield* sql<{ threadId: string; overrideJson: string }>`
      SELECT thread_id AS "threadId", json_extract(payload_json, ${path}) AS "overrideJson"
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND json_type(payload_json, ${path}) = 'object'
      ORDER BY thread_id
    `.pipe(Effect.mapError(previewError));
    const affected = yield* Effect.forEach(rows, ({ threadId, overrideJson }) =>
      decodeOverride(overrideJson).pipe(
        Effect.map((entry) => {
          const saved = compactionOverrideAtGeneration(entry, generation);
          return saved === undefined ? null : ([threadId, saved.revision, saved.value] as const);
        }),
      ),
    ).pipe(Effect.mapError(previewError));
    const overrides = affected.filter((entry) => entry !== null);
    const config = settings.providerInstances[input.instanceId]?.config;
    const currentDefault =
      typeof config === "object" && config !== null
        ? Reflect.get(config, input.driver === "codex" ? "autoCompaction" : "autoCompactWindow")
        : undefined;
    const payload = yield* encodeFingerprint([
      input.instanceId,
      input.driver,
      input.value,
      generation,
      currentDefault,
      overrides,
    ]).pipe(Effect.mapError(previewError));
    const digester = yield* Digest.Digest;
    const fingerprint = yield* digester
      .digest(Digest.sha256, new TextEncoder().encode(payload))
      .pipe(Effect.map(Hex.encode));
    return { count: overrides.filter(([, , value]) => value !== null).length, fingerprint };
  },
  Effect.provide(Digest.layerWebCrypto),
);
