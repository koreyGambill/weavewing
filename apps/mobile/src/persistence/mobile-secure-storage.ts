import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureStore from "expo-secure-store";

const MobileSecureStorageOperation = Schema.Literals(["read", "write", "delete"]);

export class MobileSecureStorageError extends Schema.TaggedError<MobileSecureStorageError>()(
  "MobileSecureStorageError",
  {
    operation: MobileSecureStorageOperation,
    key: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Mobile secure storage operation ${this.operation} failed for key ${this.key}.`;
  }
}

export class MobileSecureStorage extends Context.Service<
  MobileSecureStorage,
  {
    readonly getItem: (key: string) => Effect.Effect<string | null, MobileSecureStorageError>;
    readonly setItem: (key: string, value: string) => Effect.Effect<void, MobileSecureStorageError>;
    readonly removeItem: (key: string) => Effect.Effect<void, MobileSecureStorageError>;
  }
>()("@weave/mobile/persistence/mobile-secure-storage/MobileSecureStorage") {}

/** The key a value was saved under before the Weave rename, for keys that had one. */
export const legacySecureStoreKey = (key: string): string | undefined =>
  key.startsWith("weave.") ? `t3code.${key.slice("weave.".length)}` : undefined;

/**
 * Reads `key`, falling back to its pre-rename key and copying a value found there, so pairings
 * and preferences saved before the rename survive. The old key is kept for older builds.
 */
export async function getSecureItemWithLegacy(
  key: string,
  options?: SecureStore.SecureStoreOptions,
): Promise<string | null> {
  const value = await SecureStore.getItemAsync(key, options);
  const legacy = legacySecureStoreKey(key);
  if (value !== null || legacy === undefined) return value;
  const legacyValue = await SecureStore.getItemAsync(legacy, options);
  if (legacyValue !== null) await SecureStore.setItemAsync(key, legacyValue, options);
  return legacyValue;
}

const make = MobileSecureStorage.of({
  getItem: Effect.fn("MobileSecureStorage.getItem")((key) =>
    Effect.tryPromise({
      try: () => getSecureItemWithLegacy(key),
      catch: (cause) => new MobileSecureStorageError({ operation: "read", key, cause }),
    }),
  ),
  setItem: Effect.fn("MobileSecureStorage.setItem")((key, value) =>
    Effect.tryPromise({
      try: () => SecureStore.setItemAsync(key, value),
      catch: (cause) => new MobileSecureStorageError({ operation: "write", key, cause }),
    }),
  ),
  removeItem: Effect.fn("MobileSecureStorage.removeItem")((key) =>
    Effect.tryPromise({
      // The pre-rename copy goes too, or the next read would bring the value back.
      try: async () => {
        await SecureStore.deleteItemAsync(key);
        const legacy = legacySecureStoreKey(key);
        if (legacy !== undefined) await SecureStore.deleteItemAsync(legacy);
      },
      catch: (cause) => new MobileSecureStorageError({ operation: "delete", key, cause }),
    }),
  ),
});

export const layer = Layer.succeed(MobileSecureStorage, make);
