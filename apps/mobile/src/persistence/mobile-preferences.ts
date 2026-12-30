import { Persistence } from "@weave/client-runtime/platform";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import {
  EnvironmentId,
  EnvironmentTheme,
  PullRequestInvolvement,
  PullRequestListFilters,
  PullRequestListState,
  type ProviderInstanceId,
  PullRequestMergeMethod,
  type SidebarProjectGroupingMode,
} from "@weave/contracts";
import { migrateSidebarRowItems, ToolCallVisibility } from "@weave/contracts/settings";
import { SidebarGroupBy, SidebarThreadOrder } from "@weave/client-runtime/state/sidebar-grouping";
import type { AndroidNavigationStyle } from "../lib/androidNavigationStyle";
import type { ComposerEnterBehavior } from "../lib/composerEnterBehavior";
import type { FollowUpBehavior, ProviderFollowUpBehavior } from "../lib/followUpBehavior";
import { isMicrophoneKind, type MicrophoneEntry } from "../lib/microphonePriority";
import type { AppliedEnvironmentDefaults } from "../lib/mobileEnvironmentThemes";
import { isMobileThemeId, type MobileThemeId, type MobileThemeMode } from "../lib/mobileTheme";
import * as MobileDatabase from "./mobile-database";
import * as MobileSecureStorage from "./mobile-secure-storage";
import { MobileStorageDecodeError, MobileStorageEncodeError } from "./mobile-storage";

const PREFERENCES_KEY = "weave.preferences";
const PREFERENCES_FALLBACK_KEY = "weave.preferences.fallback";
const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const isSidebarGroupBy = Schema.is(SidebarGroupBy);
const isSidebarThreadOrder = Schema.is(SidebarThreadOrder);

export const PullRequestListControls = Schema.Struct({
  state: PullRequestListState,
  involvement: PullRequestInvolvement,
  filters: PullRequestListFilters,
  projectId: Schema.optional(Schema.String),
  projectEnvironmentId: Schema.optional(Schema.String),
  sort: Schema.Literals(["updated", "created", "oldest"]),
});
export type PullRequestListControls = typeof PullRequestListControls.Type;

const ThreadListFilters = Schema.Struct({
  environmentId: Schema.NullOr(EnvironmentId),
  projectKey: Schema.NullOr(Schema.String),
  label: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type ThreadListFilters = typeof ThreadListFilters.Type;

const PullRequestListPreferences = Schema.Struct({
  environmentId: Schema.NullOr(Schema.String),
  controls: Schema.Record(Schema.String, PullRequestListControls),
});
export type PullRequestListPreferences = typeof PullRequestListPreferences.Type;

/**
 * The page each workspace tab last showed, reopened when the tab returns with columns. `key` is
 * that page's route key: reopening under the same key reuses the screen a tab kept mounted.
 */
const WorkspaceSelections = Schema.Struct({
  threads: Schema.optional(
    Schema.Struct({
      environmentId: Schema.String,
      threadId: Schema.String,
      key: Schema.optional(Schema.String),
    }),
  ),
  pullRequests: Schema.optional(
    Schema.Struct({
      environmentId: Schema.String,
      projectId: Schema.String,
      repository: Schema.String,
      number: Schema.Number,
      host: Schema.optional(Schema.String),
      key: Schema.optional(Schema.String),
    }),
  ),
  settings: Schema.optional(Schema.String),
  settingsKey: Schema.optional(Schema.String),
  /** A draft the threads tab showed after its last chat; only meaningful in its session. */
  threadsDraft: Schema.optional(Schema.Struct({ key: Schema.String, params: Schema.Unknown })),
});
export type WorkspaceSelections = typeof WorkspaceSelections.Type;

const PullRequestActivityVisibility = Schema.Struct({
  bots: Schema.Boolean,
  resolved: Schema.Boolean,
});
export type PullRequestActivityVisibility = typeof PullRequestActivityVisibility.Type;

const isThreadListFilters = Schema.is(ThreadListFilters);
const isPullRequestActivityVisibility = Schema.is(PullRequestActivityVisibility);
const isWorkspaceSelections = Schema.is(WorkspaceSelections);
const isPullRequestListPreferences = Schema.is(PullRequestListPreferences);
const ThreadProject = Schema.Struct({
  environmentId: Schema.NonEmptyString,
  projectId: Schema.NonEmptyString,
});
const isThreadProject = Schema.is(ThreadProject);
const EnvironmentThemeCache = Schema.Struct({
  environmentId: Schema.String,
  themes: Schema.Array(EnvironmentTheme),
});
export type EnvironmentThemeCache = typeof EnvironmentThemeCache.Type;
const isEnvironmentThemeCache = Schema.is(EnvironmentThemeCache);
const AppliedEnvironmentDefaultsRecord = Schema.Record(
  Schema.String,
  Schema.Struct({
    theme: Schema.optionalKey(Schema.String),
    appearance: Schema.optionalKey(Schema.String),
  }),
);
const isAppliedEnvironmentDefaultsRecord = Schema.is(AppliedEnvironmentDefaultsRecord);
const isColorNames = Schema.is(Schema.Record(Schema.String, Schema.String));
const isOverrideReceiptsSeenThrough = Schema.is(
  Schema.Record(Schema.String, Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
);

export interface Preferences {
  readonly navigationTabOrder?: readonly string[];
  readonly hiddenNavigationTabs?: readonly string[];
  readonly pullRequestHideTestFiles?: boolean;
  /** Which hidden-by-default PR activity is shown: bot comments and resolved or dismissed ones. */
  readonly pullRequestActivityVisibility?: PullRequestActivityVisibility;
  readonly pullRequestMergeMethod?: PullRequestMergeMethod;
  readonly themeId?: MobileThemeId;
  readonly lightThemeId?: MobileThemeId;
  readonly darkThemeId?: MobileThemeId;
  readonly themeMode?: MobileThemeMode;
  /** The themes the theme source environment last published, painted while it reconnects. */
  readonly environmentThemeCache?: EnvironmentThemeCache;
  /** Per environment, the default theme and appearance generations this device applied. */
  readonly environmentDefaultsApplied?: Readonly<Record<string, AppliedEnvironmentDefaults>>;
  /** Accent color names by environment id, chosen on this device. */
  readonly environmentAccents?: Readonly<Record<string, string>>;
  /** Color names by thread label, given once on this device. */
  readonly threadLabelColors?: Readonly<Record<string, string>>;
  /** The labels that act as headings when grouped by label, in order. Empty takes them all. */
  readonly sidebarLabelHeadings?: readonly string[];
  readonly androidNavigationStyle?: AndroidNavigationStyle;
  readonly baseFontSize?: number;
  readonly terminalFontSize?: number | null;
  readonly markdownFontSize?: number;
  readonly codeFontSize?: number | null;
  readonly codeWordBreak?: boolean;
  readonly mathRenderingEnabled?: boolean;
  readonly collapsedProjectGroups?: readonly string[];
  readonly dismissedDatabaseStorageNotices?: readonly string[];
  /** Hardware-keyboard Return behavior in the composer. */
  readonly composerEnterBehavior?: ComposerEnterBehavior;
  readonly followUpBehavior?: FollowUpBehavior;
  readonly followUpBehaviorByProvider?: Readonly<Record<string, ProviderFollowUpBehavior>>;
  /** The client `language` setting: a locale code or "system". Unset means English. */
  readonly language?: string;
  readonly microphones?: ReadonlyArray<MicrophoneEntry>;
  readonly projectGroupingEnabled?: boolean;
  readonly projectGroupingMode?: SidebarProjectGroupingMode;
  readonly toolCallVisibility?: ToolCallVisibility;
  readonly useLastProjectForNewThreads?: boolean;
  readonly lastThreadProject?: typeof ThreadProject.Type;
  readonly modelFavorites?: ReadonlyArray<{
    readonly provider: ProviderInstanceId;
    readonly model: string;
  }>;
  readonly threadListSettledShelfExpanded?: boolean;
  readonly threadListSnoozedShelfExpanded?: boolean;
  readonly sidebarGroupBy?: SidebarGroupBy;
  readonly sidebarThreadOrder?: SidebarThreadOrder;
  readonly sidebarCollapsedSections?: readonly string[];
  readonly sidebarNamedOrder?: readonly string[];
  readonly sidebarNamedGroups?: readonly string[];
  readonly sidebarUngroupedHeader?: boolean;
  /** Unset means on: thread rows show their details line. */
  readonly threadRowDetailsLine?: boolean;
  readonly threadTitleWrap?: boolean;
  /** Sparse placement overrides for thread row items, by item id. */
  readonly threadRowItems?: Readonly<Record<string, string>>;
  /** Thread row item ids in the chosen order; unset or empty for the default order. */
  readonly threadRowItemOrder?: readonly string[];
  readonly threadListFilters?: ThreadListFilters;
  /** Servers whose removal has begun; the next start deletes what is left of them. */
  readonly pendingEnvironmentRemovals?: readonly Persistence.PendingEnvironmentRemoval[];
  /** Attachment files by server that could not be deleted, because nothing else names them now. */
  readonly undeletedAttachmentFiles?: Readonly<Record<string, readonly string[]>>;
  readonly pullRequestListFilters?: PullRequestListPreferences;
  readonly workspaceSelections?: WorkspaceSelections;
  /**
   * Per thread, keyed by environment and thread, the newest agent override change the user
   * dismissed above its composer. History in the thread's Overrides keeps every change.
   */
  readonly overrideReceiptsSeenThrough?: Readonly<Record<string, number>>;
}

export class MobilePreferencesLoadError extends Schema.TaggedError<MobilePreferencesLoadError>()(
  "MobilePreferencesLoadError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Failed to load mobile preferences.";
  }
}

export class MobilePreferencesSaveError extends Schema.TaggedError<MobilePreferencesSaveError>()(
  "MobilePreferencesSaveError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Failed to save mobile preferences.";
  }
}

const isMobilePreferencesSaveError = Schema.is(MobilePreferencesSaveError);

interface PreferencesFallback {
  readonly payload: string;
  readonly updatedAt: number;
  readonly preferences: Preferences;
}

export class MobilePreferencesStore extends Context.Service<
  MobilePreferencesStore,
  {
    readonly load: Effect.Effect<Preferences, MobilePreferencesLoadError>;
    readonly savePatch: (
      patch: Partial<Preferences>,
    ) => Effect.Effect<Preferences, MobilePreferencesSaveError>;
    readonly update: (
      transform: (current: Preferences) => Partial<Preferences>,
    ) => Effect.Effect<Preferences, MobilePreferencesSaveError>;
  }
>()("@weave/mobile/persistence/mobile-preferences/MobilePreferencesStore") {}

const isPendingRemoval = Schema.is(Persistence.PendingEnvironmentRemoval);
const isFilesByEnvironment = Schema.is(Schema.Record(Schema.String, Schema.Array(Schema.String)));
const isToolCallVisibility = Schema.is(ToolCallVisibility);
const isPullRequestMergeMethod = Schema.is(PullRequestMergeMethod);

function sanitizePreferences(parsed: Preferences): Preferences {
  const preferences: {
    navigationTabOrder?: readonly string[];
    hiddenNavigationTabs?: readonly string[];
    pullRequestHideTestFiles?: boolean;
    pullRequestActivityVisibility?: PullRequestActivityVisibility;
    pullRequestMergeMethod?: PullRequestMergeMethod;
    themeId?: MobileThemeId;
    lightThemeId?: MobileThemeId;
    darkThemeId?: MobileThemeId;
    themeMode?: MobileThemeMode;
    environmentThemeCache?: EnvironmentThemeCache;
    environmentDefaultsApplied?: Readonly<Record<string, AppliedEnvironmentDefaults>>;
    environmentAccents?: Readonly<Record<string, string>>;
    threadLabelColors?: Readonly<Record<string, string>>;
    sidebarLabelHeadings?: readonly string[];
    androidNavigationStyle?: AndroidNavigationStyle;
    baseFontSize?: number;
    terminalFontSize?: number | null;
    markdownFontSize?: number;
    codeFontSize?: number | null;
    codeWordBreak?: boolean;
    mathRenderingEnabled?: boolean;
    collapsedProjectGroups?: readonly string[];
    dismissedDatabaseStorageNotices?: readonly string[];
    composerEnterBehavior?: ComposerEnterBehavior;
    followUpBehavior?: FollowUpBehavior;
    followUpBehaviorByProvider?: Readonly<Record<string, ProviderFollowUpBehavior>>;
    language?: string;
    microphones?: ReadonlyArray<MicrophoneEntry>;
    projectGroupingEnabled?: boolean;
    projectGroupingMode?: SidebarProjectGroupingMode;
    toolCallVisibility?: ToolCallVisibility;
    useLastProjectForNewThreads?: boolean;
    lastThreadProject?: typeof ThreadProject.Type;
    modelFavorites?: Preferences["modelFavorites"];
    threadListSettledShelfExpanded?: boolean;
    threadListSnoozedShelfExpanded?: boolean;
    sidebarGroupBy?: SidebarGroupBy;
    sidebarThreadOrder?: SidebarThreadOrder;
    sidebarCollapsedSections?: readonly string[];
    sidebarNamedOrder?: readonly string[];
    sidebarNamedGroups?: readonly string[];
    sidebarUngroupedHeader?: boolean;
    threadRowDetailsLine?: boolean;
    threadTitleWrap?: boolean;
    threadRowItems?: Readonly<Record<string, string>>;
    threadRowItemOrder?: readonly string[];
    threadListFilters?: ThreadListFilters;
    pendingEnvironmentRemovals?: readonly Persistence.PendingEnvironmentRemoval[];
    undeletedAttachmentFiles?: Readonly<Record<string, readonly string[]>>;
    pullRequestListFilters?: PullRequestListPreferences;
    workspaceSelections?: WorkspaceSelections;
    overrideReceiptsSeenThrough?: Readonly<Record<string, number>>;
  } = {};

  if (Array.isArray(parsed.hiddenNavigationTabs)) {
    preferences.hiddenNavigationTabs = parsed.hiddenNavigationTabs.filter(
      (tab): tab is string => typeof tab === "string",
    );
  }

  if (Array.isArray(parsed.navigationTabOrder)) {
    preferences.navigationTabOrder = parsed.navigationTabOrder.filter(
      (tab): tab is string => typeof tab === "string",
    );
  }

  if (typeof parsed.pullRequestHideTestFiles === "boolean") {
    preferences.pullRequestHideTestFiles = parsed.pullRequestHideTestFiles;
  }

  if (isPullRequestActivityVisibility(parsed.pullRequestActivityVisibility)) {
    preferences.pullRequestActivityVisibility = parsed.pullRequestActivityVisibility;
  }

  if (isPullRequestMergeMethod(parsed.pullRequestMergeMethod)) {
    preferences.pullRequestMergeMethod = parsed.pullRequestMergeMethod;
  }

  if (isMobileThemeId(parsed.themeId)) preferences.themeId = parsed.themeId;
  if (isMobileThemeId(parsed.lightThemeId)) preferences.lightThemeId = parsed.lightThemeId;
  if (isMobileThemeId(parsed.darkThemeId)) preferences.darkThemeId = parsed.darkThemeId;
  if (
    parsed.themeMode === "system" ||
    parsed.themeMode === "light" ||
    parsed.themeMode === "dark"
  ) {
    preferences.themeMode = parsed.themeMode;
  }
  if (isEnvironmentThemeCache(parsed.environmentThemeCache)) {
    preferences.environmentThemeCache = parsed.environmentThemeCache;
  }
  if (isAppliedEnvironmentDefaultsRecord(parsed.environmentDefaultsApplied)) {
    preferences.environmentDefaultsApplied = parsed.environmentDefaultsApplied;
  }
  if (isColorNames(parsed.environmentAccents)) {
    preferences.environmentAccents = parsed.environmentAccents;
  }
  if (isColorNames(parsed.threadLabelColors)) {
    preferences.threadLabelColors = parsed.threadLabelColors;
  }
  if (Array.isArray(parsed.sidebarLabelHeadings)) {
    preferences.sidebarLabelHeadings = parsed.sidebarLabelHeadings.filter(
      (entry): entry is string => typeof entry === "string",
    );
  }
  if (parsed.androidNavigationStyle === "one-ui" || parsed.androidNavigationStyle === "material") {
    preferences.androidNavigationStyle = parsed.androidNavigationStyle;
  }
  if (typeof parsed.baseFontSize === "number") preferences.baseFontSize = parsed.baseFontSize;
  if (typeof parsed.terminalFontSize === "number" || parsed.terminalFontSize === null) {
    preferences.terminalFontSize = parsed.terminalFontSize;
  }
  if (typeof parsed.markdownFontSize === "number") {
    preferences.markdownFontSize = parsed.markdownFontSize;
  }
  if (typeof parsed.codeFontSize === "number" || parsed.codeFontSize === null) {
    preferences.codeFontSize = parsed.codeFontSize;
  }
  if (typeof parsed.codeWordBreak === "boolean") preferences.codeWordBreak = parsed.codeWordBreak;
  if (typeof parsed.mathRenderingEnabled === "boolean")
    preferences.mathRenderingEnabled = parsed.mathRenderingEnabled;
  if (Array.isArray(parsed.collapsedProjectGroups)) {
    preferences.collapsedProjectGroups = parsed.collapsedProjectGroups.filter(
      (key): key is string => typeof key === "string",
    );
  }
  if (Array.isArray(parsed.dismissedDatabaseStorageNotices)) {
    preferences.dismissedDatabaseStorageNotices = parsed.dismissedDatabaseStorageNotices.filter(
      (value): value is string => typeof value === "string",
    );
  }
  if (parsed.composerEnterBehavior === "send" || parsed.composerEnterBehavior === "newline") {
    preferences.composerEnterBehavior = parsed.composerEnterBehavior;
  }
  if (
    parsed.followUpBehavior === "auto" ||
    parsed.followUpBehavior === "queue" ||
    parsed.followUpBehavior === "steer"
  ) {
    preferences.followUpBehavior = parsed.followUpBehavior;
  }
  if (
    typeof parsed.followUpBehaviorByProvider === "object" &&
    parsed.followUpBehaviorByProvider !== null &&
    !Array.isArray(parsed.followUpBehaviorByProvider)
  ) {
    const byProvider: Record<string, ProviderFollowUpBehavior> = {};
    for (const [instanceId, value] of Object.entries(parsed.followUpBehaviorByProvider)) {
      if (value === "queue" || value === "steer") {
        byProvider[instanceId] = value;
      }
    }
    preferences.followUpBehaviorByProvider = byProvider;
  }
  if (typeof parsed.language === "string") preferences.language = parsed.language;
  if (Array.isArray(parsed.microphones)) {
    preferences.microphones = parsed.microphones.flatMap((entry): MicrophoneEntry[] => {
      if (typeof entry !== "object" || entry === null || !isMicrophoneKind(entry.kind)) return [];
      if (!("uid" in entry)) return [{ kind: entry.kind }];
      return typeof entry.uid === "string" && typeof entry.name === "string"
        ? [{ kind: entry.kind, uid: entry.uid, name: entry.name }]
        : [];
    });
  }
  if (typeof parsed.projectGroupingEnabled === "boolean") {
    preferences.projectGroupingEnabled = parsed.projectGroupingEnabled;
  }
  if (
    parsed.projectGroupingMode === "repository" ||
    parsed.projectGroupingMode === "repository_path" ||
    parsed.projectGroupingMode === "separate"
  ) {
    preferences.projectGroupingMode = parsed.projectGroupingMode;
  }
  if (isToolCallVisibility(parsed.toolCallVisibility)) {
    preferences.toolCallVisibility = parsed.toolCallVisibility;
  }
  if (typeof parsed.useLastProjectForNewThreads === "boolean") {
    preferences.useLastProjectForNewThreads = parsed.useLastProjectForNewThreads;
  }
  if (isThreadProject(parsed.lastThreadProject)) {
    preferences.lastThreadProject = parsed.lastThreadProject;
  }
  if (Array.isArray(parsed.modelFavorites)) {
    preferences.modelFavorites = parsed.modelFavorites.filter(
      (favorite) =>
        typeof favorite === "object" &&
        favorite !== null &&
        typeof favorite.provider === "string" &&
        favorite.provider.length > 0 &&
        typeof favorite.model === "string" &&
        favorite.model.trim().length > 0,
    );
  }
  if (typeof parsed.threadListSettledShelfExpanded === "boolean") {
    preferences.threadListSettledShelfExpanded = parsed.threadListSettledShelfExpanded;
  }
  if (typeof parsed.threadListSnoozedShelfExpanded === "boolean") {
    preferences.threadListSnoozedShelfExpanded = parsed.threadListSnoozedShelfExpanded;
  }
  if (isSidebarGroupBy(parsed.sidebarGroupBy)) {
    preferences.sidebarGroupBy = parsed.sidebarGroupBy;
  }
  if (isSidebarThreadOrder(parsed.sidebarThreadOrder)) {
    preferences.sidebarThreadOrder = parsed.sidebarThreadOrder;
  }
  if (Array.isArray(parsed.sidebarCollapsedSections)) {
    preferences.sidebarCollapsedSections = parsed.sidebarCollapsedSections.filter(
      (entry): entry is string => typeof entry === "string",
    );
  }
  if (Array.isArray(parsed.sidebarNamedOrder)) {
    preferences.sidebarNamedOrder = parsed.sidebarNamedOrder.filter(
      (entry): entry is string => typeof entry === "string",
    );
  }
  if (Array.isArray(parsed.sidebarNamedGroups)) {
    preferences.sidebarNamedGroups = parsed.sidebarNamedGroups.filter(
      (entry): entry is string => typeof entry === "string",
    );
  }
  if (typeof parsed.sidebarUngroupedHeader === "boolean") {
    preferences.sidebarUngroupedHeader = parsed.sidebarUngroupedHeader;
  }

  if (typeof parsed.threadRowDetailsLine === "boolean") {
    preferences.threadRowDetailsLine = parsed.threadRowDetailsLine;
  }

  if (typeof parsed.threadTitleWrap === "boolean") {
    preferences.threadTitleWrap = parsed.threadTitleWrap;
  }

  if (
    typeof parsed.threadRowItems === "object" &&
    parsed.threadRowItems !== null &&
    !Array.isArray(parsed.threadRowItems)
  ) {
    preferences.threadRowItems = Object.fromEntries(
      Object.entries(parsed.threadRowItems).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  }

  if (Array.isArray(parsed.threadRowItemOrder)) {
    preferences.threadRowItemOrder = parsed.threadRowItemOrder.filter(
      (id): id is string => typeof id === "string",
    );
  }
  if (Array.isArray(parsed.pendingEnvironmentRemovals)) {
    preferences.pendingEnvironmentRemovals =
      parsed.pendingEnvironmentRemovals.filter(isPendingRemoval);
  }
  if (isFilesByEnvironment(parsed.undeletedAttachmentFiles)) {
    preferences.undeletedAttachmentFiles = parsed.undeletedAttachmentFiles;
  }
  if (isThreadListFilters(parsed.threadListFilters)) {
    preferences.threadListFilters = parsed.threadListFilters;
  }
  if (isPullRequestListPreferences(parsed.pullRequestListFilters)) {
    preferences.pullRequestListFilters = parsed.pullRequestListFilters;
  }
  if (isWorkspaceSelections(parsed.workspaceSelections)) {
    preferences.workspaceSelections = parsed.workspaceSelections;
  }
  if (isOverrideReceiptsSeenThrough(parsed.overrideReceiptsSeenThrough)) {
    preferences.overrideReceiptsSeenThrough = parsed.overrideReceiptsSeenThrough;
  }
  return preferences;
}

const make = Effect.fn("MobilePreferencesStore.make")(function* () {
  const database = yield* MobileDatabase.MobileDatabase;
  const secureStorage = yield* MobileSecureStorage.MobileSecureStorage;
  const lock = yield* Semaphore.make(1);
  const lastUpdatedAt = yield* Ref.make(0);

  const parsePayload = (raw: string | null): Preferences | null => {
    if (raw === null || !raw.trim()) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (cause) {
      console.warn(
        "[mobile-storage] ignored invalid JSON",
        new MobileStorageDecodeError({ key: PREFERENCES_KEY, cause }),
      );
      return null;
    }
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (migrateSidebarRowItems(parsed, "threadRowItems") as Preferences)
      : null;
  };

  const parseFallback = (raw: string | null): PreferencesFallback | null => {
    if (raw === null || !raw.trim()) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (cause) {
      console.warn(
        "[mobile-storage] ignored invalid JSON",
        new MobileStorageDecodeError({ key: PREFERENCES_FALLBACK_KEY, cause }),
      );
      return null;
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("payload" in parsed) ||
      typeof parsed.payload !== "string" ||
      !("updatedAt" in parsed) ||
      typeof parsed.updatedAt !== "number"
    ) {
      return null;
    }
    const preferences = parsePayload(parsed.payload);
    return preferences === null
      ? null
      : { payload: parsed.payload, updatedAt: parsed.updatedAt, preferences };
  };

  const encode = Effect.fn("MobilePreferencesStore.encode")(function* (
    key: string,
    value: unknown,
  ) {
    return yield* encodeJson(value).pipe(
      Effect.mapError((cause) => new MobileStorageEncodeError({ key, cause })),
    );
  });

  const nextUpdatedAt = Ref.modify(lastUpdatedAt, (last) => {
    const next = Math.max(Date.now(), last + 1);
    return [next, next] as const;
  });

  const saveJson = Effect.fn("MobilePreferencesStore.saveJson")(function* (
    payload: string,
    updatedAt?: number,
  ) {
    const timestamp = updatedAt ?? (yield* nextUpdatedAt);
    yield* Ref.update(lastUpdatedAt, (last) => Math.max(last, timestamp));
    const databaseResult = yield* Effect.result(database.savePreferencesJson(payload, timestamp));
    if (databaseResult._tag === "Failure") {
      yield* Effect.logWarning("Database unavailable; saving preferences to secure storage.").pipe(
        Effect.annotateLogs({ cause: databaseResult.failure }),
      );
      const fallback = yield* encode(PREFERENCES_FALLBACK_KEY, { payload, updatedAt: timestamp });
      yield* secureStorage.setItem(PREFERENCES_FALLBACK_KEY, fallback);
      return;
    }
    yield* secureStorage
      .removeItem(PREFERENCES_FALLBACK_KEY)
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not remove the mobile preferences fallback.").pipe(
            Effect.annotateLogs({ error }),
          ),
        ),
      );
  });

  const loadUnlocked = Effect.gen(function* () {
    const databaseResult = yield* Effect.result(database.loadPreferencesJson);
    const databaseAvailable = databaseResult._tag === "Success";
    const storedJson = databaseAvailable
      ? databaseResult.success
      : Option.none<MobileDatabase.StoredPreferencesJson>();
    if (databaseResult._tag === "Failure") {
      yield* Effect.logWarning("Database unavailable; loading fallback preferences.").pipe(
        Effect.annotateLogs({ cause: databaseResult.failure }),
      );
    }

    const fallbackResult = yield* Effect.result(secureStorage.getItem(PREFERENCES_FALLBACK_KEY));
    let fallbackJson: string | null = null;
    if (fallbackResult._tag === "Success") {
      fallbackJson = fallbackResult.success;
    } else if (Option.isNone(storedJson)) {
      return yield* fallbackResult.failure;
    } else {
      yield* Effect.logWarning("Could not inspect the mobile preferences fallback.").pipe(
        Effect.annotateLogs({ error: fallbackResult.failure }),
      );
    }

    const fallback = parseFallback(fallbackJson);
    const storedPreferences = Option.isSome(storedJson)
      ? parsePayload(storedJson.value.payload)
      : null;
    const fallbackIsNewer =
      fallback !== null &&
      (storedPreferences === null ||
        (Option.isSome(storedJson) && fallback.updatedAt > storedJson.value.updatedAt));

    let parsed: Preferences | null = null;
    if (fallbackIsNewer) {
      parsed = fallback.preferences;
      yield* Ref.update(lastUpdatedAt, (last) => Math.max(last, fallback.updatedAt));
      if (databaseAvailable) yield* saveJson(fallback.payload, fallback.updatedAt);
    } else if (storedPreferences !== null && Option.isSome(storedJson)) {
      parsed = storedPreferences;
      yield* Ref.update(lastUpdatedAt, (last) => Math.max(last, storedJson.value.updatedAt));
      if (fallbackJson !== null) {
        yield* secureStorage
          .removeItem(PREFERENCES_FALLBACK_KEY)
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("Could not remove a stale mobile preferences fallback.").pipe(
                Effect.annotateLogs({ error }),
              ),
            ),
          );
      }
    }

    if (parsed === null) {
      const legacyJson = yield* secureStorage.getItem(PREFERENCES_KEY);
      const legacyPreferences = parsePayload(legacyJson);
      parsed = legacyPreferences;
      if (legacyJson !== null && legacyPreferences !== null && databaseAvailable) {
        yield* saveJson(legacyJson);
        yield* secureStorage
          .removeItem(PREFERENCES_KEY)
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("Could not remove migrated mobile preferences.").pipe(
                Effect.annotateLogs({ error }),
              ),
            ),
          );
      }
    }

    return parsed === null ? {} : sanitizePreferences(parsed);
  });

  const load = lock
    .withPermits(1)(loadUnlocked)
    .pipe(Effect.mapError((cause) => new MobilePreferencesLoadError({ cause })));

  const update = Effect.fn("MobilePreferencesStore.update")(
    (transform: (current: Preferences) => Partial<Preferences>) =>
      lock
        .withPermits(1)(
          Effect.gen(function* () {
            const current = yield* loadUnlocked;
            const patch = yield* Effect.try({
              try: () => transform(current),
              catch: (cause) => new MobilePreferencesSaveError({ cause }),
            });
            const next: Preferences = { ...current, ...patch };
            const payload = yield* encode(PREFERENCES_KEY, next);
            yield* saveJson(payload);
            return next;
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            isMobilePreferencesSaveError(cause) ? cause : new MobilePreferencesSaveError({ cause }),
          ),
        ),
  );

  return MobilePreferencesStore.of({
    load,
    update,
    savePatch: Effect.fn("MobilePreferencesStore.savePatch")((patch) => update(() => patch)),
  });
});

export const layer = Layer.effect(MobilePreferencesStore, make());
