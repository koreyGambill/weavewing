import { CommentAnswerPoolSize, CommentChecksMode, CommentRebuildAfter } from "./comments.ts";
import { EasDeviceHostConfigs, SimlockDeviceHostConfigs, SshDeviceHostConfigs } from "./device.ts";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  type AuthEnvironmentScope,
} from "./auth.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Duration from "effect/Duration";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as SchemaTransformation from "effect/SchemaTransformation";
import {
  EnvironmentId,
  ForwardCompatibleNullable,
  ForwardCompatibleOptional,
  OmittedWhenNull,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
  LiteralsWithLegacy,
  NonNegativeInt,
} from "./baseSchemas.ts";
import { UsageLimitSourceId } from "./usageLimitSourceId.ts";
import { UsageModelFilter } from "./usage.ts";
import { SecretProviderId, SecretProviderSlug } from "./secretReference.ts";
import { SettingsSecretValue } from "./settingsSecretValue.ts";
import {
  EnvironmentMachineKind,
  ScopedProjectRef,
  ThreadEnvMode,
  WorktreeSubmodules,
} from "./environment.ts";
import { OrchestrationV2ForkHistoryPolicy } from "./orchestrationV2.ts";
import { CodexCompactionOverride } from "./compactionSettings.ts";
import {
  CLAUDE_REMOVABLE_BUILTIN_TOOLS,
  ClaudeRemovableBuiltinTool,
  parseMcpServerNameList,
} from "./threadToolOverrides.ts";
import { KeybindingShortcut } from "./keybindings.ts";
import {
  CustomModelSetting,
  DEFAULT_TEXT_GENERATION_MODEL,
  DEFAULT_TEXT_GENERATION_REASONING_EFFORT,
  ProviderOptionSelections,
} from "./model.ts";
import { ModelSelection } from "./modelSelection.ts";
import {
  OutsideWorkspaceEditGrant,
  projectCreateHasDefaults,
  ProjectScript,
  type ProjectMutation,
} from "./project.ts";
import { DEFAULT_LOAD_WATCHERS, LoadWatchers } from "./agentContext.ts";
import { DEFAULT_RUNTIME_MODE, RuntimeMode } from "./providerPolicy.ts";
import { BrowserProfile, BrowserProfileId, DEFAULT_BROWSER_PROFILE_ID } from "./browserProfile.ts";
import {
  BrowserRecordingFrameRate,
  DEFAULT_BROWSER_RECORDING_FRAME_RATE,
  DEFAULT_PREVIEW_APPEARANCE,
  DEFAULT_PREVIEW_ZOOM_FACTOR,
  FILL_PREVIEW_VIEWPORT,
  PreviewAppearancePreference,
  PreviewViewportSetting,
  PreviewZoomFactor,
} from "./preview.ts";
import {
  ProviderInstanceConfig,
  ProviderInstanceId,
  ProviderDriverKind,
} from "./providerInstance.ts";
import { PullRequestMergeMethod } from "./pullRequest.ts";
import { WingToolsSettings, WingToolsSettingsPatch } from "./wingTools.ts";
import {
  CloudSpeechModelId,
  SpeechAcceleration,
  SpeechCorrectionCue,
  SpeechCustomWords,
  SpeechLanguage,
  SpeechModelUnloadTimeout,
  SpeechPostProcessingPromptSettings,
} from "./speech.ts";
import {
  DisabledSkills,
  DisabledSkillsProjectOverride,
  McpServerConfig,
  McpServerName,
  McpServerProjectOverrides,
  McpServers,
} from "./agentTools.ts";

export const TimestampFormat = Schema.Literals(["locale", "12-hour", "24-hour"]);
export type TimestampFormat = typeof TimestampFormat.Type;
const DEFAULT_TIMESTAMP_FORMAT: TimestampFormat = "locale";

export const DiffLayout = Schema.Literals(["stacked", "split"]);
export type DiffLayout = typeof DiffLayout.Type;
const DEFAULT_DIFF_LAYOUT: DiffLayout = "stacked";

export const SidebarProjectSortOrder = Schema.Literals(["updated_at", "created_at", "manual"]);
export type SidebarProjectSortOrder = typeof SidebarProjectSortOrder.Type;
export const DEFAULT_SIDEBAR_PROJECT_SORT_ORDER: SidebarProjectSortOrder = "updated_at";

export const SidebarThreadSortOrder = Schema.Literals(["updated_at", "created_at"]);
export type SidebarThreadSortOrder = typeof SidebarThreadSortOrder.Type;
const DEFAULT_SIDEBAR_THREAD_SORT_ORDER: SidebarThreadSortOrder = "updated_at";

export const SidebarProjectGroupingMode = Schema.Literals([
  "repository",
  "repository_path",
  "separate",
]);
export type SidebarProjectGroupingMode = typeof SidebarProjectGroupingMode.Type;
const DEFAULT_SIDEBAR_PROJECT_GROUPING_MODE: SidebarProjectGroupingMode = "repository";
export const MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS = 1;
export const MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS = 90;
/** Percent of the compaction point at which an agent is asked to refresh a stale brief. */
export const BriefRefreshThresholdPercent = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 99 }),
);
export type BriefRefreshThresholdPercent = typeof BriefRefreshThresholdPercent.Type;
export const DEFAULT_BRIEF_REFRESH_THRESHOLD_PERCENT: BriefRefreshThresholdPercent = 75;
/** Estimated tokens of recent chat replayed on the first turn after a compaction. */
export const CHAT_REPLAY_TOKEN_CHOICES = [2_000, 5_000, 10_000, 20_000] as const;
export const ChatReplayTokens = Schema.Literals(CHAT_REPLAY_TOKEN_CHOICES);
export type ChatReplayTokens = typeof ChatReplayTokens.Type;
const DEFAULT_CHAT_REPLAY_TOKENS: ChatReplayTokens = 5_000;
/**
 * Which chat a replay keeps first when it cannot keep everything: `chronological` the newest
 * unbroken stretch, `user_first` the user's messages and their answered questions before reports.
 */
export const ChatReplayPriority = Schema.Literals(["chronological", "user_first"]);
export type ChatReplayPriority = typeof ChatReplayPriority.Type;
const DEFAULT_CHAT_REPLAY_PRIORITY: ChatReplayPriority = "user_first";

export const SidebarAutoSettleAfterDays = Schema.Number.check(
  Schema.isBetween({
    minimum: MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
    maximum: MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
  }),
);
export type SidebarAutoSettleAfterDays = typeof SidebarAutoSettleAfterDays.Type;

export const MAX_SNOOZE_PRESET_MINUTES = 30 * 24 * 60;
export const MAX_SNOOZE_PRESETS = 8;
export const SnoozePresetDay = Schema.Literals([
  "today",
  "tomorrow",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
]);
export type SnoozePresetDay = typeof SnoozePresetDay.Type;
/** `after` wakes a fixed time from now. `at` wakes at a local time; a weekday is its next occurrence after today. */
export const SnoozePresetSetting = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("after"),
    minutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_SNOOZE_PRESET_MINUTES })),
  }),
  Schema.Struct({
    kind: Schema.Literal("at"),
    day: SnoozePresetDay,
    time: Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/)),
  }),
]);
export type SnoozePresetSetting = typeof SnoozePresetSetting.Type;
export const SnoozePresetSettings = Schema.Array(SnoozePresetSetting).check(
  Schema.isMaxLength(MAX_SNOOZE_PRESETS),
);
export const DEFAULT_SNOOZE_PRESETS: ReadonlyArray<SnoozePresetSetting> = [
  { kind: "after", minutes: 60 },
  { kind: "after", minutes: 180 },
  { kind: "at", day: "today", time: "18:00" },
  { kind: "at", day: "tomorrow", time: "09:00" },
  { kind: "at", day: "monday", time: "09:00" },
];

export const TileLayoutArea = Schema.Literals([
  "device",
  "side-chat",
  "pull-request",
  "chat",
  "browser",
  "terminal",
  "files",
  "notes",
  "diff",
  "pull-requests",
]);
export type TileLayoutArea = typeof TileLayoutArea.Type;
/**
 * A side panel view's area, `view:<id>`. The client owns the view ids and drops a tab whose id it
 * no longer knows, so a layout saved with a retired view still loads.
 */
export const ViewTileLayoutArea = Schema.TemplateLiteral([
  Schema.Literal("view:"),
  Schema.NonEmptyString.check(Schema.isMaxLength(64), Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/)),
]);
export type ViewTileLayoutArea = typeof ViewTileLayoutArea.Type;
type SavedTileTree<Area> =
  | { readonly kind: "group"; readonly areas: ReadonlyArray<Area> }
  | {
      readonly kind: "split";
      readonly axis: "horizontal" | "vertical";
      readonly ratio: number;
      readonly first: SavedTileTree<Area>;
      readonly second: SavedTileTree<Area>;
    };
export type SavedTileNode = SavedTileTree<TileLayoutArea>;
export type SavedTileViewNode = SavedTileTree<TileLayoutArea | ViewTileLayoutArea>;
export const MAX_SAVED_TILE_GROUPS = 16;
const countSavedTileGroups = (node: SavedTileTree<unknown>): number =>
  node.kind === "group" ? 1 : countSavedTileGroups(node.first) + countSavedTileGroups(node.second);
function savedTileTree<Area extends string>(
  area: Schema.Codec<Area>,
): Schema.Codec<SavedTileTree<Area>> {
  const node: Schema.Codec<SavedTileTree<Area>> = Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("group"),
      areas: Schema.Array(area).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
    }),
    Schema.Struct({
      kind: Schema.Literal("split"),
      axis: Schema.Literals(["horizontal", "vertical"]),
      ratio: Schema.Number.check(Schema.isBetween({ minimum: 0.001, maximum: 0.999 })),
      first: Schema.suspend(() => node),
      second: Schema.suspend(() => node),
    }),
  ]);
  return node;
}
export const SavedTileNode = savedTileTree(TileLayoutArea);
export const SavedTileViewNode = savedTileTree(Schema.Union([TileLayoutArea, ViewTileLayoutArea]));
const withinGroupLimit = Schema.makeFilter(
  (root: SavedTileTree<unknown>) => countSavedTileGroups(root) <= MAX_SAVED_TILE_GROUPS,
);
/** Tile tree, areas and split ratios only; applying one opens fresh surfaces. */
export const SavedTileLayout = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  /** The layout without side panel views, the only tree builds without views can decode. */
  root: SavedTileNode.check(withinGroupLimit),
  /**
   * The same layout with its views, present only when it has some. Builds without views ignore
   * it, and drop it when they save settings, which leaves `root`.
   */
  viewRoot: ForwardCompatibleOptional(SavedTileViewNode.check(withinGroupLimit)),
});
export type SavedTileLayout = typeof SavedTileLayout.Type;
export const SavedTileLayouts = Schema.Array(SavedTileLayout).check(Schema.isMaxLength(32));
export const DEFAULT_TILE_LAYOUTS: ReadonlyArray<SavedTileLayout> = [
  {
    id: "chat-notes-terminal",
    name: "Chat + Notes + Terminal",
    root: {
      kind: "split",
      axis: "horizontal",
      ratio: 0.5,
      first: { kind: "group", areas: ["chat"] },
      second: {
        kind: "split",
        axis: "vertical",
        ratio: 0.5,
        first: { kind: "group", areas: ["notes"] },
        second: { kind: "group", areas: ["terminal"] },
      },
    },
  },
];

export const MIN_GLASS_OPACITY = 40;
export const MAX_GLASS_OPACITY = 100;
export const GlassOpacity = Schema.Int.check(
  Schema.isBetween({
    minimum: MIN_GLASS_OPACITY,
    maximum: MAX_GLASS_OPACITY,
  }),
);
export type GlassOpacity = typeof GlassOpacity.Type;
const DEFAULT_GLASS_OPACITY: GlassOpacity = 80;

export const MIN_APPEARANCE_CONTRAST = 50;
export const MAX_APPEARANCE_CONTRAST = 200;
export const AppearanceContrast = Schema.Int.check(
  Schema.isBetween({ minimum: MIN_APPEARANCE_CONTRAST, maximum: MAX_APPEARANCE_CONTRAST }),
);
export type AppearanceContrast = typeof AppearanceContrast.Type;
const DEFAULT_APPEARANCE_CONTRAST: AppearanceContrast = 100;
export const MIN_PANEL_ANIMATION_DURATION_MS = 0;
export const MAX_PANEL_ANIMATION_DURATION_MS = 400;
export const PanelAnimationDurationMs = Schema.Int.check(
  Schema.isBetween({
    minimum: MIN_PANEL_ANIMATION_DURATION_MS,
    maximum: MAX_PANEL_ANIMATION_DURATION_MS,
  }),
);
export type PanelAnimationDurationMs = typeof PanelAnimationDurationMs.Type;
const DEFAULT_PANEL_ANIMATION_DURATION_MS: PanelAnimationDurationMs = 175;

export const MIN_INTERFACE_FONT_SIZE = 12;
export const MAX_INTERFACE_FONT_SIZE = 20;
export const InterfaceFontSize = Schema.Int.check(
  Schema.isBetween({ minimum: MIN_INTERFACE_FONT_SIZE, maximum: MAX_INTERFACE_FONT_SIZE }),
);
export type InterfaceFontSize = typeof InterfaceFontSize.Type;
export const DEFAULT_INTERFACE_FONT_SIZE: InterfaceFontSize = 16;

export const MIN_PROMPT_FONT_SIZE = 12;
export const MAX_PROMPT_FONT_SIZE = 20;
export const PromptFontSize = Schema.Int.check(
  Schema.isBetween({ minimum: MIN_PROMPT_FONT_SIZE, maximum: MAX_PROMPT_FONT_SIZE }),
);
export type PromptFontSize = typeof PromptFontSize.Type;
export const DEFAULT_PROMPT_FONT_SIZE: PromptFontSize = 14;

export const MIN_CODE_FONT_SIZE = 10;
export const MAX_CODE_FONT_SIZE = 18;
export const CodeFontSize = Schema.Int.check(
  Schema.isBetween({ minimum: MIN_CODE_FONT_SIZE, maximum: MAX_CODE_FONT_SIZE }),
);
export type CodeFontSize = typeof CodeFontSize.Type;
export const DEFAULT_CODE_FONT_SIZE: CodeFontSize = 13;

export const MIN_TERMINAL_FONT_SIZE = 8;
export const MAX_TERMINAL_FONT_SIZE = 20;
export const TerminalFontSize = Schema.Int.check(
  Schema.isBetween({ minimum: MIN_TERMINAL_FONT_SIZE, maximum: MAX_TERMINAL_FONT_SIZE }),
);
export type TerminalFontSize = typeof TerminalFontSize.Type;
const DEFAULT_TERMINAL_FONT_SIZE: TerminalFontSize = 12;

// "artwork" follows the running channel and shows nothing on Latest. The fixed artwork
// modes let any channel opt into a specific channel's art.
export const EnvironmentIdentificationMode = Schema.Literals([
  "artwork",
  "nightly-artwork",
  "dev-artwork",
  "pill",
  "none",
]);
export type EnvironmentIdentificationMode = typeof EnvironmentIdentificationMode.Type;
export const DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE: EnvironmentIdentificationMode = "artwork";

export const SnapShotKeyChord = KeybindingShortcut.check(
  Schema.makeFilter(
    (shortcut) =>
      shortcut.metaKey ||
      shortcut.ctrlKey ||
      shortcut.shiftKey ||
      shortcut.altKey ||
      shortcut.modKey ||
      "Snapshot shortcut requires a modifier.",
  ),
);
export type SnapShotKeyChord = typeof SnapShotKeyChord.Type;
export const SNAP_SHOT_MODIFIERS = ["shift", "meta", "control", "alt"] as const;
export const SnapShotModifier = Schema.Literals(SNAP_SHOT_MODIFIERS);
export type SnapShotModifier = typeof SnapShotModifier.Type;
export const SnapShotShortcut = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("both-shift-keys") }),
  Schema.Struct({ kind: Schema.Literal("modifier-pair"), modifier: SnapShotModifier }),
  SnapShotKeyChord,
]);
export type SnapShotShortcut = typeof SnapShotShortcut.Type;
export const SnapShotSound = Schema.Literals(["soft-pop", "camera-shutter"]);
export type SnapShotSound = typeof SnapShotSound.Type;
const DEFAULT_SNAP_SHOT_SOUND: SnapShotSound = "soft-pop";

export type SnapShotModifierPairShortcut = Extract<SnapShotShortcut, { readonly kind: string }>;

export function isModifierPairShortcut(
  shortcut: SnapShotShortcut,
): shortcut is SnapShotModifierPairShortcut {
  return "kind" in shortcut;
}

export function snapShotShortcutModifierPair(
  shortcut: SnapShotModifierPairShortcut,
): SnapShotModifier {
  return shortcut.kind === "both-shift-keys" ? "shift" : shortcut.modifier;
}

const APPLE_MODIFIER_LABELS: Record<SnapShotModifier, string> = {
  shift: "Shift",
  meta: "Command",
  control: "Control",
  alt: "Option",
};
const OTHER_MODIFIER_LABELS: Record<SnapShotModifier, string> = {
  shift: "Shift",
  meta: "Super",
  control: "Ctrl",
  alt: "Alt",
};

export function snapShotModifierPairLabel(modifier: SnapShotModifier, apple: boolean): string {
  const label = (apple ? APPLE_MODIFIER_LABELS : OTHER_MODIFIER_LABELS)[modifier];
  return `${label} + ${label}`;
}
const DEFAULT_SNAP_SHOT_SHORTCUT: SnapShotShortcut = {
  kind: "both-shift-keys",
};

export const NotificationMode = Schema.Literals([
  "off",
  "notifications",
  "sound",
  "notifications-and-sound",
]);
export type NotificationMode = typeof NotificationMode.Type;

export const QuitConfirmationMode = Schema.Literals(["direct", "hold", "double-click"]);
export type QuitConfirmationMode = typeof QuitConfirmationMode.Type;
const DEFAULT_QUIT_CONFIRMATION_MODE: QuitConfirmationMode = "hold";

const LegacyConfirmQuit = Schema.Boolean.pipe(
  Schema.decodeTo(
    QuitConfirmationMode,
    SchemaTransformation.transform({
      decode: (confirmQuit): QuitConfirmationMode => (confirmQuit ? "hold" : "direct"),
      encode: (mode) => mode === "hold",
    }),
  ),
);

const QuitConfirmationModeSetting = Schema.Union([QuitConfirmationMode, LegacyConfirmQuit]);

export const FontFamilyPreference = Schema.String.check(Schema.isMaxLength(200));
export type FontFamilyPreference = typeof FontFamilyPreference.Type;

/** Clients apply each environment theme set once; later local choices persist until the next set. Empty clears it. */
export const DefaultThemePreference = Schema.String.check(Schema.isMaxLength(64));
// Excluded from RPC patches so `weavewing theme set` can validate syntax and resolvability.
export type DefaultThemePreference = typeof DefaultThemePreference.Type;

/** A mode clients apply once per set, like the default theme. Empty sets none. */
export const DefaultAppearancePreference = Schema.Literals(["", "light", "dark", "system"]);
export type DefaultAppearancePreference = typeof DefaultAppearancePreference.Type;

export const DEFAULT_BROWSER_VIEWPORT: PreviewViewportSetting = FILL_PREVIEW_VIEWPORT;
export const DEFAULT_BROWSER_AUTO_SHOW_FLOATING_PREVIEW = true;
export {
  BROWSER_RECORDING_FRAME_RATES,
  BrowserRecordingFrameRate,
  DEFAULT_BROWSER_RECORDING_FRAME_RATE,
} from "./preview.ts";
export const BrowserLinkTarget = Schema.Literals(["system", "app"]);
export type BrowserLinkTarget = typeof BrowserLinkTarget.Type;
export const DEFAULT_BROWSER_LINK_TARGET: BrowserLinkTarget = "app";
export const LinkTileDestination = Schema.Literals(["focused", "tile-1", "tile-2"]);
export type LinkTileDestination = typeof LinkTileDestination.Type;
/**
 * What the address bar searches with when the input is not an address.
 * "custom" uses `browserCustomSearchUrl`, a template with `%s` for the query.
 */
export const BrowserSearchEngine = Schema.Literals([
  "duckduckgo",
  "google",
  "bing",
  "brave",
  "kagi",
  "ecosia",
  "custom",
]);
export type BrowserSearchEngine = typeof BrowserSearchEngine.Type;
export const DEFAULT_BROWSER_SEARCH_ENGINE: BrowserSearchEngine = "duckduckgo";
export const BROWSER_CUSTOM_SEARCH_URL_MAX_LENGTH = 2048;
export const BrowserCustomSearchUrl = Schema.String.check(
  Schema.isMaxLength(BROWSER_CUSTOM_SEARCH_URL_MAX_LENGTH),
);

export const LoadBalancingWeights = Schema.Record(
  TrimmedNonEmptyString,
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
);

export const DiffColorScheme = Schema.Literals(["red-green", "blue-orange"]);

export const ChatWidth = Schema.Literals(["comfortable", "wide", "full"]);
export type ChatWidth = typeof ChatWidth.Type;

/** How the composer shows reasoning effort: the level's name, or rising bars. */
export const EffortDisplay = Schema.Literals(["label", "bars"]);
export type EffortDisplay = typeof EffortDisplay.Type;

export const ToolCallVisibility = Schema.Literals(["showAll", "hideSuccessful", "hideAll", "zen"]);
export type ToolCallVisibility = typeof ToolCallVisibility.Type;

/** What the open thread reads to a screen reader: turn status, the agent's in-between messages too, or every step. */
export const ScreenReaderAnnouncements = Schema.Literals(["status", "messages", "everything"]);
export type ScreenReaderAnnouncements = typeof ScreenReaderAnnouncements.Type;

export const ModelFavorite = Schema.Struct({
  provider: ProviderInstanceId,
  model: TrimmedNonEmptyString,
});
export const ModelFavorites = Schema.Array(ModelFavorite);
export const ProviderModelPreferences = Schema.Record(
  ProviderInstanceId,
  Schema.Struct({
    hiddenModels: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
    modelOrder: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  }),
);
export type ModelPreferences = {
  readonly favorites: typeof ModelFavorites.Type;
  readonly providerModelPreferences: typeof ProviderModelPreferences.Type;
};

export const VoiceShortcutMode = Schema.Literals(["auto", "hold", "toggle"]);
export type VoiceShortcutMode = typeof VoiceShortcutMode.Type;

export const VoiceMicrophoneEntry = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("default") }),
  Schema.Struct({ kind: Schema.Literal("device"), deviceId: Schema.String, label: Schema.String }),
]);
export type VoiceMicrophoneEntry = typeof VoiceMicrophoneEntry.Type;

/**
 * Where this device sends microphone audio. A cloud grant names the forwarding environment and
 * the provider; an OpenRouter grant also names the exact model, since OpenRouter has no default.
 */
export const VoiceTranscriptionDestination = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("environment"), environmentId: EnvironmentId }),
  Schema.Struct({
    kind: Schema.Literal("cloud"),
    environmentId: EnvironmentId,
    provider: Schema.Literals(["openai", "xai"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("cloud"),
    environmentId: EnvironmentId,
    provider: Schema.Literal("openrouter"),
    model: CloudSpeechModelId,
  }),
]);
export type VoiceTranscriptionDestination = typeof VoiceTranscriptionDestination.Type;

// Folders were once a grouping of their own.
const SidebarListGroup = LiteralsWithLegacy(
  ["arcs", "none", "project", "computer", "provider", "model", "label"],
  { named: "none" },
);
/** Shows the user's folders around whatever the list is grouped by. */
const SidebarListFolders = Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true)));
/** The labels that act as headings when grouped by label, first match first. Empty takes them all. */
const SidebarLabelHeadings = Schema.optional(Schema.Array(Schema.String));
const SidebarListDensity = Schema.Literals(["compact", "detailed"]);
const SidebarListOrder = Schema.Literals(["recency", "fixed"]);
/** Fields the user turned on or off, by id, where they differ from the density's defaults. */
const SidebarFieldChanges = Schema.Record(Schema.String, Schema.Boolean);

/** How the thread list is grouped, how dense it is, how it is ordered and what each row shows. */
export const SidebarList = Schema.Struct({
  group: SidebarListGroup,
  folders: SidebarListFolders,
  density: SidebarListDensity,
  order: SidebarListOrder,
  /**
   * Under Fixed, holds only the headings, while the threads in and outside them follow recency. It
   * is a key of its own because an older version drops the whole list over an order it cannot read.
   */
  threadsByRecency: Schema.optionalKey(Schema.Boolean),
  /** Where Fixed puts a thread the user has not placed. */
  newThreads: Schema.Literals(["top", "bottom"]),
  labelHeadings: SidebarLabelHeadings,
  changes: Schema.Struct({ compact: SidebarFieldChanges, detailed: SidebarFieldChanges }),
});
export type SidebarList = typeof SidebarList.Type;

const SidebarShowFilter = Schema.Literals(["show", "hide", "only"]);

export const SidebarFilters = Schema.Struct({
  projects: Schema.Array(Schema.String),
  computers: Schema.Array(Schema.String),
  automation: SidebarShowFilter,
  remoteSubagents: SidebarShowFilter,
  label: Schema.NullOr(Schema.String),
  arc: Schema.NullOr(Schema.String),
  /** These replace the one label and arc above, which stay for versions that read only those. */
  labels: Schema.optionalKey(Schema.Array(Schema.String)),
  arcs: Schema.optionalKey(Schema.Array(Schema.String)),
  providers: Schema.optionalKey(Schema.Array(Schema.String)),
  /** What the list leaves out, by kind. */
  hidden: Schema.optionalKey(
    Schema.Struct({
      project: Schema.Array(Schema.String),
      computer: Schema.Array(Schema.String),
      provider: Schema.Array(Schema.String),
      label: Schema.Array(Schema.String),
    }),
  ),
});
export type SidebarFilters = typeof SidebarFilters.Type;

/**
 * How the list looks, as a saved view remembers it. The hand order, and where it puts new threads,
 * belong to every view. What the list is filtered to is saved apart, as `SidebarSavedFilters`.
 */
export const SidebarViewContent = Schema.Struct({
  group: SidebarListGroup,
  folders: SidebarListFolders,
  density: SidebarListDensity,
  order: SidebarListOrder,
  threadsByRecency: Schema.optionalKey(Schema.Boolean),
  labelHeadings: SidebarLabelHeadings,
  fields: SidebarFieldChanges,
});
export type SidebarViewContent = typeof SidebarViewContent.Type;

/** Named copies the user saved. One this version cannot read is left out, and the rest stay. */
const keepReadableCopies = <Copy extends { readonly id: string }>(
  isReadable: (copy: unknown) => copy is Copy,
) =>
  SchemaTransformation.transform<
    { readonly views: ReadonlyArray<Copy>; readonly appliedId: string | null },
    { readonly views: ReadonlyArray<unknown>; readonly appliedId: string | null }
  >({
    decode: ({ views, appliedId }) => {
      const readable = views.filter(isReadable);
      const applied = readable.some(({ id }) => id === appliedId);
      return { views: readable, appliedId: applied ? appliedId : null };
    },
    encode: (saved) => saved,
  });
const SavedCopiesWire = Schema.Struct({
  views: Schema.Array(Schema.Unknown),
  appliedId: Schema.NullOr(Schema.String),
});

const SidebarSavedView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  content: SidebarViewContent,
});
const decodeSidebarSavedView = Schema.decodeUnknownOption(SidebarSavedView);
const isReadableSidebarView = (view: unknown): view is typeof SidebarSavedView.Encoded =>
  Option.isSome(decodeSidebarSavedView(view));
export const SidebarSavedViews = SavedCopiesWire.pipe(
  Schema.decodeTo(
    Schema.Struct({
      views: Schema.Array(SidebarSavedView),
      /** The view last applied, which later changes are measured against. */
      appliedId: Schema.NullOr(Schema.String),
    }),
    keepReadableCopies(isReadableSidebarView),
  ),
);
export type SidebarSavedViews = typeof SidebarSavedViews.Type;

const SidebarSavedFilter = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  content: SidebarFilters,
});
const decodeSidebarSavedFilter = Schema.decodeUnknownOption(SidebarSavedFilter);
const isReadableSidebarFilter = (filter: unknown): filter is typeof SidebarSavedFilter.Encoded =>
  Option.isSome(decodeSidebarSavedFilter(filter));
/** Named sets of filters, which work on top of any view. */
export const SidebarSavedFilters = SavedCopiesWire.pipe(
  Schema.decodeTo(
    Schema.Struct({
      views: Schema.Array(SidebarSavedFilter),
      appliedId: Schema.NullOr(Schema.String),
    }),
    keepReadableCopies(isReadableSidebarFilter),
  ),
);
export type SidebarSavedFilters = typeof SidebarSavedFilters.Type;

const SidebarIds = Schema.Array(Schema.String);
const SidebarArcHomes = Schema.Record(Schema.String, Schema.String);

export const SidebarRowItems = Schema.Record(Schema.String, Schema.String);
export type SidebarRowItems = typeof SidebarRowItems.Type;

const isSidebarRowItemRecord = Schema.is(SidebarRowItems);
const isSettingsRecord = Schema.is(Schema.Record(Schema.String, Schema.Unknown));
const legacyRowItemIds = {
  glyph: "glyph",
  project: "project",
  provider: "provider",
  environment: "machine",
  branchName: "branch",
  terminals: "terminal",
  pullRequests: "pullRequests",
  activityTime: "activityTime",
} as const;

/** Read placement overrides from device settings written before the shared row editor. */
export function migrateSidebarRowItems(
  input: unknown,
  key: "sidebarRowItems" | "threadRowItems" = "sidebarRowItems",
): unknown {
  if (!isSettingsRecord(input) || !Object.hasOwn(input, "sidebarThreadRowItems")) return input;
  const { sidebarThreadRowItems, ...settings } = input;
  if (!isSettingsRecord(sidebarThreadRowItems)) return settings;
  const placements = settings[key];
  if (placements !== undefined && !isSidebarRowItemRecord(placements)) return settings;
  const migrated: Record<string, string> = {};
  for (const [oldId, id] of Object.entries(legacyRowItemIds)) {
    const visible = sidebarThreadRowItems[oldId];
    if (visible === false) migrated[id] = "hidden";
  }
  return { ...settings, [key]: { ...migrated, ...placements } };
}

export const FollowUpBehavior = Schema.Literals(["auto", "queue", "steer"]);
export type FollowUpBehavior = typeof FollowUpBehavior.Type;

export const ProviderFollowUpBehavior = Schema.Literals(["queue", "steer"]);
export type ProviderFollowUpBehavior = typeof ProviderFollowUpBehavior.Type;

export const FollowUpBehaviorByProvider = Schema.Record(
  ProviderInstanceId,
  ProviderFollowUpBehavior,
);
export type FollowUpBehaviorByProvider = typeof FollowUpBehaviorByProvider.Type;

export const ClientSettingsSchema = Schema.Struct({
  notificationMode: NotificationMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("off" as const)),
  ),
  inAppNotificationsEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  showNextEvent: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  remindMeetingStart: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Events that never remind, each named for all its occurrences. */
  silencedMeetings: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  threadGlyphAlertsEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  cacheFightEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  diffColorScheme: DiffColorScheme.pipe(
    Schema.withDecodingDefault(Effect.succeed("red-green" as const)),
  ),
  chatWidth: ChatWidth.pipe(Schema.withDecodingDefault(Effect.succeed("comfortable" as const))),
  effortDisplay: EffortDisplay.pipe(Schema.withDecodingDefault(Effect.succeed("label" as const))),
  loadBalancingEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  loadBalancingWeights: LoadBalancingWeights.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  appearanceContrast: AppearanceContrast.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_APPEARANCE_CONTRAST)),
  ),
  panelAnimationDurationMs: PanelAnimationDurationMs.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PANEL_ANIMATION_DURATION_MS)),
  ),
  browserDefaultViewport: PreviewViewportSetting.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BROWSER_VIEWPORT)),
  ),
  browserDefaultZoomFactor: PreviewZoomFactor.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PREVIEW_ZOOM_FACTOR)),
  ),
  browserDefaultAppearance: PreviewAppearancePreference.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PREVIEW_APPEARANCE)),
  ),
  browserRecordingFrameRate: BrowserRecordingFrameRate.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BROWSER_RECORDING_FRAME_RATE)),
  ),
  browserRecordingShowKeyPresses: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
  browserRecordingShowMousePresses: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),

  browserLinkTarget: BrowserLinkTarget.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BROWSER_LINK_TARGET)),
  ),

  linkTileDestination: LinkTileDestination.pipe(
    Schema.withDecodingDefault(Effect.succeed("tile-2")),
  ),

  browserSearchEngine: BrowserSearchEngine.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BROWSER_SEARCH_ENGINE)),
  ),

  // Kept when the engine is switched away from "custom" so switching back restores it.
  browserCustomSearchUrl: BrowserCustomSearchUrl.pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),

  browserAutoShowFloatingPreview: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BROWSER_AUTO_SHOW_FLOATING_PREVIEW)),
  ),

  browserProfiles: Schema.Array(BrowserProfile).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),

  browserDefaultProfileId: BrowserProfileId.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BROWSER_PROFILE_ID)),
  ),

  confirmQuit: QuitConfirmationModeSetting.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_QUIT_CONFIRMATION_MODE)),
  ),
  confirmThreadArchive: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  confirmThreadDelete: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  confirmThreadUnpin: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  diffFilesCollapsed: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  diffIgnoreWhitespace: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  diffLayout: DiffLayout.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_DIFF_LAYOUT))),
  environmentIdentificationMode: EnvironmentIdentificationMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE)),
  ),
  // Accent color names by environment id, chosen on this device. Unknown names read as none.
  environmentAccents: Schema.Record(Schema.String, Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  /** Color names by thread label, given once on this device. */
  threadLabelColors: Schema.Record(Schema.String, Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  glassOpacity: GlassOpacity.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_GLASS_OPACITY)),
  ),
  fontSizeInterface: InterfaceFontSize.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_INTERFACE_FONT_SIZE)),
  ),
  fontSizePrompt: PromptFontSize.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROMPT_FONT_SIZE)),
  ),
  fontSizeCode: CodeFontSize.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_CODE_FONT_SIZE)),
  ),
  fontSizeTerminal: TerminalFontSize.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_TERMINAL_FONT_SIZE)),
  ),
  fontFamilyCode: FontFamilyPreference.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  fontFamilyComposer: FontFamilyPreference.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  fontFamilySans: FontFamilyPreference.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  fontFamilyTerminal: FontFamilyPreference.pipe(Schema.withDecodingDefault(Effect.succeed(""))),

  fontSmoothing: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // Older installs also decode to null; onboarding must additionally require an empty workspace.
  onboardingCompletedAt: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  // Machine for new work that names none; distinct from the primary connection, which
  // is only how this client reaches its own server. Null keeps primary-first defaults.
  preferredEnvironmentId: ForwardCompatibleNullable(EnvironmentId).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  // The project new threads start in on this device; null starts them in the default folder.
  defaultProject: ForwardCompatibleNullable(ScopedProjectRef).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),

  favorites: ModelFavorites.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  providerModelPreferences: ProviderModelPreferences.pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  pullRequestMergeMethodOverrides: Schema.Record(
    TrimmedNonEmptyString,
    PullRequestMergeMethod,
  ).pipe(Schema.withDecodingDefault(Effect.succeed({}))),

  pullRequestLinksOpenInApp: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Exact hosts, including the port, whose links in posts open without a question. */
  linkHostsOpenedDirectly: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),

  composerRichTextEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  sendShortcut: Schema.Literals(["enter", "mod-enter-multiline", "mod-enter"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("enter")),
  ),
  followUpBehavior: FollowUpBehavior.pipe(
    Schema.withDecodingDefault(Effect.succeed("auto" as const)),
  ),
  followUpBehaviorByProvider: FollowUpBehaviorByProvider.pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  proactivePanelsEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  showSkillsInSlashMenu: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  boringSidebarEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  boringSidebarMultilineRows: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
  toolCallVisibility: ToolCallVisibility.pipe(
    Schema.withDecodingDefault(Effect.succeed("showAll" as const)),
  ),
  screenReaderAnnouncements: ScreenReaderAnnouncements.pipe(
    Schema.withDecodingDefault(Effect.succeed("status" as const)),
  ),
  screenReaderWindowTitle: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  forkHistoryPolicy: OrchestrationV2ForkHistoryPolicy.pipe(
    Schema.withDecodingDefault(Effect.succeed("automatic" as const)),
  ),
  // Retired Labs toggle. Still read as the default for the Usage item in threadDetailsItems.
  threadDetailsUsageEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  // Sparse show/hide overrides for thread details card items. Missing ids use the client's
  // default, so new items appear for everyone and unknown ids survive a downgrade.
  threadDetailsItems: Schema.Record(Schema.String, Schema.Boolean).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  initiativesEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // Absent until the web client carries over what it kept in browser storage and older settings.
  sidebarList: ForwardCompatibleOptional(SidebarList),
  sidebarSavedViews: ForwardCompatibleOptional(SidebarSavedViews),
  sidebarSavedFilters: ForwardCompatibleOptional(SidebarSavedFilters),
  // The hand order of active threads, by scoped thread key.
  sidebarThreadOrder: ForwardCompatibleOptional(SidebarIds),
  sidebarArcOrder: ForwardCompatibleOptional(SidebarIds),
  // Closed arcs and folders.
  sidebarClosedArcs: ForwardCompatibleOptional(SidebarIds),
  // The arc that lists a thread's full row, by scoped thread key, where the user chose one.
  sidebarArcHomes: ForwardCompatibleOptional(SidebarArcHomes),
  sidebarThreadTitleWrap: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  sidebarThreadDenseRows: Schema.optionalKey(Schema.Boolean),
  sidebarThreadSmallText: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  sidebarThreadHideLabels: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  // Null until chosen, so the retired two-line folder rows toggle still decides it.
  sidebarRowDetailsLine: Schema.NullOr(Schema.Boolean).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  // Sparse placement overrides and item order for sidebar thread rows. Values stay strings, and
  // missing or unknown ids and placements fall back to the client's defaults, so new items appear
  // for everyone and a downgrade never fails to decode.
  sidebarRowItems: SidebarRowItems.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  sidebarRowItemOrder: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  sidebarProjectGroupingMode: SidebarProjectGroupingMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SIDEBAR_PROJECT_GROUPING_MODE)),
  ),
  sidebarProjectGroupingOverrides: Schema.Record(
    TrimmedNonEmptyString,
    SidebarProjectGroupingMode,
  ).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  sidebarProjectSortOrder: SidebarProjectSortOrder.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SIDEBAR_PROJECT_SORT_ORDER)),
  ),
  sidebarThreadSortOrder: SidebarThreadSortOrder.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SIDEBAR_THREAD_SORT_ORDER)),
  ),
  timestampFormat: TimestampFormat.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_TIMESTAMP_FORMAT)),
  ),
  // Superseded by voiceMicrophones; read only to seed an empty order.
  voiceMicrophone: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  // Device-local microphone order. Recording uses the first connected entry.
  voiceMicrophones: Schema.Array(VoiceMicrophoneEntry).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  voiceShortcutMode: VoiceShortcutMode.pipe(Schema.withDecodingDefault(Effect.succeed("auto"))),
  speechLanguage: SpeechLanguage.pipe(Schema.withDecodingDefault(Effect.succeed("auto"))),
  speechTranslateToEnglish: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  speechCustomWords: SpeechCustomWords.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  speechSilenceFiltering: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  speechRemoveFillerWords: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  speechPostProcessingPrompt: SpeechPostProcessingPromptSettings.pipe(
    Schema.withDecodingDefault(
      Effect.succeed({ mode: "default" as const, customInstructions: "" }),
    ),
  ),
  speechCorrectionWord: SpeechCorrectionCue.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  // A locale code or "system". Open string so new locales and downgrades need no migration.
  language: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed("en"))),
  snapShotEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  snapShotIncludeAccessibility: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(true)),
  ),
  snapShotShortcut: SnapShotShortcut.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SNAP_SHOT_SHORTCUT)),
  ),
  snapShotPlaySound: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  snapShotSound: SnapShotSound.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SNAP_SHOT_SOUND)),
  ),
  snapShotFlash: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  snapShotAnimations: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  wordWrap: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // Opt-in TeX typesetting in rendered Markdown. Off keeps math parsing and
  // KaTeX out of the render path entirely.
  mathRenderingEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
});
export type ClientSettings = typeof ClientSettingsSchema.Type;

export const DEFAULT_CLIENT_SETTINGS: ClientSettings = Schema.decodeSync(ClientSettingsSchema)({});

const UsageModelTokenPrice = Schema.Number.check(
  Schema.isFinite(),
  Schema.isGreaterThanOrEqualTo(0),
);

/** Omitted cache rates use the input rate. */
export const UsageModelPriceOverride = Schema.Struct({
  inputCostPerMillionTokens: UsageModelTokenPrice,
  outputCostPerMillionTokens: UsageModelTokenPrice,
  cacheReadCostPerMillionTokens: Schema.optionalKey(UsageModelTokenPrice),
  cacheWriteCostPerMillionTokens: Schema.optionalKey(UsageModelTokenPrice),
});
export type UsageModelPriceOverride = typeof UsageModelPriceOverride.Type;

export const makeBinaryPathSetting = (fallback: string) =>
  TrimmedString.pipe(
    Schema.decodeTo(
      Schema.String,
      SchemaTransformation.transformEffect({
        decode: (value) => Effect.succeed(value || fallback),
        encode: (value) => Effect.succeed(value),
      }),
    ),
    Schema.withDecodingDefault(Effect.succeed(fallback)),
  );

export type ProviderSettingsFormControl =
  | "text"
  | "password"
  | "textarea"
  | "switch"
  | "select"
  | "checklist";

export interface ProviderSettingsFormOption {
  readonly value: string;
  readonly label: string;
  /** Shown under the option in a checklist. */
  readonly description?: string | undefined;
  /** An estimate of the context the option adds, shown beside it in a checklist. */
  readonly estimatedTokens?: number | undefined;
}

/**
 * A checklist button that replaces the stored list with `values`, or removes the saved value so the
 * field follows its schema default.
 */
export type ProviderSettingsFormPreset =
  | { readonly label: string; readonly values: ReadonlyArray<string> }
  | { readonly label: string; readonly resetToDefault: true };

export interface ProviderSettingsFormAnnotation {
  readonly control?: ProviderSettingsFormControl | undefined;
  readonly placeholder?: string | undefined;
  readonly hidden?: boolean | undefined;
  readonly clearWhenEmpty?: "omit" | "persist" | undefined;

  readonly options?: ReadonlyArray<ProviderSettingsFormOption> | undefined;
  readonly presets?: ReadonlyArray<ProviderSettingsFormPreset> | undefined;
  /** Which options a checklist's stored list holds; `unchecked` ticks every option not in it. */
  readonly checklistStores?: "checked" | "unchecked" | undefined;
  /**
   * For a select whose schema decodes any value it does not offer as its first option: the form
   * shows that option for such a stored value instead of the value itself.
   */
  readonly unofferedValuesReadAsFirst?: boolean | undefined;
  /** The value Weavewing recommends for a switch or select; the form marks it "Recommended". */
  readonly recommended?: boolean | string | undefined;
  /** The tradeoffs behind the choice, in plain sentences, shown under a "Why" disclosure. */
  readonly why?: string | undefined;
}

export function secretSettingsFields(schema: {
  readonly fields: Readonly<Record<string, Schema.Top>>;
}): ReadonlyArray<string> {
  return Object.entries(schema.fields).flatMap(([field, fieldSchema]) => {
    return isSecretSetting(fieldSchema) ? [field] : [];
  });
}

export interface ProviderSettingsFormSchemaAnnotation {
  readonly order?: readonly string[] | undefined;
}

declare module "effect/Schema" {
  namespace Annotations {
    interface Annotations {
      /** Store this credential separately and expose only whether it is configured to clients. */
      readonly settingsSecret?: boolean | undefined;
      /** Set by `SettingsSecretValue`: the credential may name a secret provider reference. */
      readonly settingsSecretReference?: boolean | undefined;
      readonly providerSettingsForm?: ProviderSettingsFormAnnotation | undefined;
      readonly providerSettingsFormSchema?: ProviderSettingsFormSchemaAnnotation | undefined;
    }
  }
}

export function secretSetting<S extends Schema.Top>(schema: S): S["Rebuild"] {
  return schema.annotateKey({ settingsSecret: true });
}

/** A masked form field is a credential too, so none is saved or sent to clients as plain text. */
export function isSecretSetting(schema: Schema.Top): boolean {
  const annotations = Schema.resolveAnnotationsKey(schema) ?? Schema.resolveAnnotations(schema);
  return (
    annotations?.settingsSecret === true ||
    annotations?.providerSettingsForm?.control === "password"
  );
}

export type ProviderSettingsOrder<Fields extends Schema.Struct.Fields> = readonly Extract<
  keyof Fields,
  string
>[];

export function makeProviderSettingsSchema<const Fields extends Schema.Struct.Fields>(
  fields: Fields,
  options?: {
    readonly order?: ProviderSettingsOrder<Fields> | undefined;
  },
): Schema.Struct<Fields> {
  return Schema.Struct(fields).pipe(
    Schema.annotate({
      providerSettingsFormSchema:
        options?.order === undefined ? undefined : { order: options.order },
    }),
  );
}

export const CodexSettings = makeProviderSettingsSchema(
  {
    setupMode: Schema.optionalKey(Schema.Literals(["managed", "existing"])).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("codex").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the Codex binary used by this instance.",
        providerSettingsForm: { placeholder: "codex", clearWhenEmpty: "omit" },
      }),
    ),
    homePath: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "CODEX_HOME path",
        description: "Custom Codex home and config directory.",
        providerSettingsForm: {
          placeholder: "~/.codex",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    shadowHomePath: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Shadow home path",
        description:
          "Account-specific Codex home. Keeps auth.json separate while sharing state from CODEX_HOME.",
        providerSettingsForm: {
          placeholder: "~/.codex-weave/personal",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    launchArgs: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Launch arguments",
        description: "Additional CLI arguments passed to codex app-server on session start.",
      }),
    ),
    autoCompaction: Schema.optionalKey(CodexCompactionOverride).pipe(
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    customModels: Schema.Array(CustomModelSetting).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    contextRewind: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({
        title: "Let Codex rewind its context",
        description:
          "Offers the context_rewind_turn tool: Codex can replace everything it did since your last message with a summary it writes, and the thread keeps every item. Applies when a thread's Codex session next starts.",
        providerSettingsForm: { control: "switch", clearWhenEmpty: "omit" },
      }),
    ),
    nativeSubagents: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({
        title: "Let Codex run its own subagents",
        description:
          "On lets Codex start its own subagents inside a turn. Off removes that ability whenever Weave's tools are attached, so Codex uses Weave's delegated agents instead. Applies when a thread's Codex session next starts.",
        providerSettingsForm: {
          control: "switch",
          clearWhenEmpty: "omit",
          recommended: false,
          why: "Codex's own subagents live inside the turn that started them: stopping or restarting that turn stops them too, and a change that restarts the Codex session waits until they finish. Delegated agents are separate threads that work the same way with every provider. You can open one, send it a message or stop it on its own, and it reports back when it finishes.",
        },
      }),
    ),
  },
  {
    order: [
      "binaryPath",
      "homePath",
      "shadowHomePath",
      "launchArgs",
      "contextRewind",
      "nativeSubagents",
    ],
  },
);
export type CodexSettings = typeof CodexSettings.Type;

const CLAUDE_AUTO_COMPACT_WINDOW_PATTERN = /^(?:|[1-9]\d{5}|1000000)$/;

const IDLE_COMPACTION_MODES = [
  { value: "onReturn", label: "When you return" },
  { value: "beforeCacheExpires", label: "Before the cache expires (beta)" },
  { value: "off", label: "Never" },
] as const;
export const IdleCompactionMode = Schema.Literals(IDLE_COMPACTION_MODES.map((mode) => mode.value));
export type IdleCompactionMode = typeof IdleCompactionMode.Type;

// Shipped clients reject the whole server config unless `compactIdleThreads` is boolean.
// Keep the mode in `idleCompaction`, but accept strings from older servers.
const LegacyCompactIdleThreads = Schema.Union([Schema.Boolean, IdleCompactionMode]);

const INSTANCE_IDLE_COMPACTION_MODES = [
  { value: "default", label: "Use default" },
  ...IDLE_COMPACTION_MODES,
] as const;
const InstanceIdleCompaction = Schema.Literals(
  INSTANCE_IDLE_COMPACTION_MODES.map((mode) => mode.value),
);

const isClaudeRemovableBuiltinTool = Schema.is(ClaudeRemovableBuiltinTool);

const CLAUDE_AI_CONNECTOR_MODES = [
  { value: "off", label: "Off" },
  { value: "on", label: "On" },
] as const satisfies ReadonlyArray<ProviderSettingsFormOption>;
export const ClaudeAiConnectorMode = Schema.Literals(
  CLAUDE_AI_CONNECTOR_MODES.map((mode) => mode.value),
);
export type ClaudeAiConnectorMode = typeof ClaudeAiConnectorMode.Type;

// "inherit" left the connectors to Claude Code's own settings; Weavewing now always decides, and
// that old default, like any value other than "on", reads as the new default, Off.
const ClaudeAiConnectorsSetting = Schema.Unknown.pipe(
  Schema.decodeTo(
    ClaudeAiConnectorMode,
    SchemaTransformation.transform<ClaudeAiConnectorMode, unknown>({
      decode: (mode) => (mode === "on" ? "on" : "off"),
      encode: (mode) => mode,
    }),
  ),
);

/** Left out when the setting was never saved: every removable tool. */
const CLAUDE_RECOMMENDED_OMITTED_BUILTIN_TOOLS = CLAUDE_REMOVABLE_BUILTIN_TOOLS.map(
  (tool) => tool.value,
);

const CLAUDE_ARTIFACT_BUILTIN_TOOLS: ReadonlyArray<ClaudeRemovableBuiltinTool> = [
  "Artifact",
  "ArtifactData",
  "ArtifactComments",
];

// An absent key means the recommended set and a saved empty array means none. Unknown names are
// dropped and a non-array value falls back to the recommended set, so a hand-edited or outdated
// entry never disables the whole Claude instance.
const OmittedBuiltinTools = Schema.Unknown.pipe(
  Schema.decodeTo(
    Schema.Array(ClaudeRemovableBuiltinTool),
    SchemaTransformation.transform<ReadonlyArray<ClaudeRemovableBuiltinTool>, unknown>({
      decode: (tools) =>
        Array.isArray(tools)
          ? [...new Set(tools.filter(isClaudeRemovableBuiltinTool))]
          : CLAUDE_RECOMMENDED_OMITTED_BUILTIN_TOOLS,
      encode: (tools) => tools,
    }),
  ),
);

export const ClaudeSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("claude").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the Claude binary used by this instance.",
        providerSettingsForm: { placeholder: "claude", clearWhenEmpty: "omit" },
      }),
    ),
    homePath: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "CLAUDE_CONFIG_DIR path",
        description:
          "Custom Claude home and config directory. Keeps .claude.json and .claude separate.",
        providerSettingsForm: { placeholder: "~/.claude", clearWhenEmpty: "omit" },
      }),
    ),
    customModels: Schema.Array(CustomModelSetting).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    launchArgs: Schema.String.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Launch arguments",
        description: "Additional CLI arguments passed on session start.",
        providerSettingsForm: {
          placeholder: "e.g. --chrome",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    autoCompactWindow: TrimmedString.check(
      Schema.isPattern(CLAUDE_AUTO_COMPACT_WINDOW_PATTERN),
    ).pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Auto-compact after",
        description:
          "The conversation size, from 100,000 to 1,000,000 tokens, at which Claude summarizes older messages. Leave empty to use Claude's default.",
        providerSettingsForm: {
          placeholder: "e.g. 300000",
          clearWhenEmpty: "omit",
          why: "Claude decides when to compact; this only sets the size it aims for. It compacts about 33,000 tokens before the number you enter, and a number at or above the model's context limit has no effect. A smaller number keeps the conversation shorter, but Claude replaces older detail with its summary sooner.",
        },
      }),
    ),
    idleCompaction: InstanceIdleCompaction.pipe(
      Schema.withDecodingDefault(Effect.succeed("default" as const)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    omittedBuiltinTools: OmittedBuiltinTools.pipe(
      Schema.withDecodingDefault(Effect.succeed(CLAUDE_RECOMMENDED_OMITTED_BUILTIN_TOOLS)),
      Schema.annotateKey({
        title: "Built-in tools",
        description:
          "Claude has the ticked tools. Unticked tools are left out of Claude's context to save tokens; the figures are estimates. Recommended, the default, leaves out every one; a tool that duplicates a Weave tool goes only while Weave offers that tool. Applies when a thread's Claude process next starts.",
        providerSettingsForm: {
          control: "checklist",
          options: CLAUDE_REMOVABLE_BUILTIN_TOOLS,
          // The stored list is the tools left out, so ticking a box removes it from the list.
          checklistStores: "unchecked",
          // All tools saves an empty list, which keeps every tool instead of restoring the default.
          clearWhenEmpty: "persist",
          presets: [
            // Removing the saved list keeps the install on future changes to the default.
            { label: "Recommended", resetToDefault: true },
            {
              label: "Artifact tools only",
              values: CLAUDE_RECOMMENDED_OMITTED_BUILTIN_TOOLS.filter(
                (tool) => !CLAUDE_ARTIFACT_BUILTIN_TOOLS.includes(tool),
              ),
            },
            { label: "All tools", values: [] },
          ],
        },
      }),
    ),
    contextRewind: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({
        title: "Let Claude rewind its context",
        description:
          "Lets Claude replace the output of lookups it no longer needs with a summary it writes. The thread still shows every item. Applies when a thread's Claude process next starts.",
        providerSettingsForm: {
          control: "switch",
          clearWhenEmpty: "omit",
          recommended: true,
          why: "Claude re-reads its whole context at every step, so dropping large search and file output makes later steps cheaper. A rewind restarts Claude's process and pays for the summary, so it is refused when it would remove less than about 15,000 tokens. Afterwards Claude remembers only its summary of what it removed.",
        },
      }),
    ),
    claudeAiConnectors: ClaudeAiConnectorsSetting.pipe(
      Schema.withDecodingDefault(Effect.succeed("off" as const)),
      Schema.annotateKey({
        title: "claude.ai connectors in new threads",
        description:
          "Whether new threads load the connectors on your Claude account. Each thread can switch them on or off for itself with its Tools control; one that has not follows this default. Claude Code in a terminal is unaffected. Applies when a thread's Claude process next starts.",
        providerSettingsForm: {
          control: "select",
          recommended: "off",
          why: "Connectors are loaded when a thread's Claude process starts and add about 3,200 tokens (an estimate) to its context, whether the thread uses them or not. Leaving them off saves that in most threads; turn them on in the threads that need one.",
          options: CLAUDE_AI_CONNECTOR_MODES,
          // The decoder reads "inherit", from before this setting, and any other value as Off.
          unofferedValuesReadAsFirst: true,
          clearWhenEmpty: "omit",
        },
      }),
    ),
    onRequestMcpServers: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "MCP servers on request",
        description:
          "Names of MCP servers and claude.ai connectors that new threads leave out until the agent asks for one, separated by commas. The agent sees only their names; asking restarts its session with the server when its turn ends, then it continues. Asking for a connector while the connectors above are off turns them on for that connector alone. Applies when a thread's Claude process next starts.",
        providerSettingsForm: { placeholder: "e.g. datadog, linear", clearWhenEmpty: "omit" },
      }),
    ),
  },
  {
    order: [
      "binaryPath",
      "homePath",
      "autoCompactWindow",
      "launchArgs",
      "omittedBuiltinTools",
      "contextRewind",
      "claudeAiConnectors",
      "onRequestMcpServers",
    ],
  },
);
export type ClaudeSettings = typeof ClaudeSettings.Type;

export const ANTIGRAVITY_AUTH_METHODS = [
  { value: "oauth-personal", label: "Google account" },
  { value: "oauth-business", label: "Gemini Enterprise" },
  { value: "gemini-api-key", label: "Gemini API key" },
  { value: "agent-platform", label: "Agent Platform (Vertex AI)" },
] as const satisfies ReadonlyArray<ProviderSettingsFormOption>;
export const AntigravityAuthMethod = Schema.Literals(
  ANTIGRAVITY_AUTH_METHODS.map((method) => method.value),
);
export type AntigravityAuthMethod = typeof AntigravityAuthMethod.Type;

export const AntigravitySettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    homePath: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Private profile path",
        description:
          "Leave empty to share the Antigravity CLI sign-in in ~/.gemini when the sign-in method is Google account; other methods then keep this instance's own profile. Set a folder to give this instance its own sign-in there.",
        providerSettingsForm: { placeholder: "Automatic", clearWhenEmpty: "omit" },
      }),
    ),
    authMethod: AntigravityAuthMethod.pipe(
      Schema.withDecodingDefault(Effect.succeed("oauth-personal" as const)),
      Schema.annotateKey({
        title: "Sign-in method",
        description:
          "A Google account without a private profile path uses the Antigravity CLI sign-in. Google accounts use your subscription; API keys and Agent Platform bill usage.",
        providerSettingsForm: {
          control: "select",
          options: ANTIGRAVITY_AUTH_METHODS,
          clearWhenEmpty: "omit",
        },
      }),
    ),
    apiKey: SettingsSecretValue.pipe(
      secretSetting,
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "API key",
        description: "Gemini or Vertex AI express key. Stored separately on the host.",
        providerSettingsForm: {
          control: "password",
          placeholder: "Optional",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    gcpProject: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "GCP project",
        description:
          "Required for Gemini Enterprise. Agent Platform uses it when no API key is set.",
        providerSettingsForm: { placeholder: "my-project-id", clearWhenEmpty: "omit" },
      }),
    ),
    gcpLocation: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "GCP location",
        description: "Region for Gemini Enterprise or Agent Platform.",
        providerSettingsForm: { placeholder: "us-central1", clearWhenEmpty: "omit" },
      }),
    ),
    binaryPath: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Binary path",
        description: "Custom ACP executable. Leave empty to select automatically.",
        providerSettingsForm: { placeholder: "Automatic", clearWhenEmpty: "persist" },
      }),
    ),
    customModels: Schema.Array(CustomModelSetting).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  { order: ["homePath", "authMethod", "apiKey", "gcpProject", "gcpLocation", "binaryPath"] },
);
export type AntigravitySettings = typeof AntigravitySettings.Type;

export const UsageLimitSourceConfig = Schema.Struct({
  kind: Schema.Literal("cliproxy"),
  label: Schema.optional(TrimmedNonEmptyString),
  url: TrimmedNonEmptyString,
  managementKey: SettingsSecretValue.pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
    secretSetting,
  ),
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
});
export type UsageLimitSourceConfig = typeof UsageLimitSourceConfig.Type;

export const TextGeneratorKind = Schema.Literals(["openaiCompatible", "anthropic"]);
export type TextGeneratorKind = typeof TextGeneratorKind.Type;

const TextGeneratorBaseUrl = TrimmedNonEmptyString.check(
  Schema.isMaxLength(2048),
  Schema.makeFilter((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === "http:" || url.protocol === "https:") &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      );
    } catch {
      return false;
    }
  }),
);

/** A model API that only generates text. Its key shares the id namespace with provider instances. */
export const TextGeneratorConfig = Schema.Struct({
  kind: TextGeneratorKind,
  label: Schema.optional(TrimmedNonEmptyString),
  baseUrl: TextGeneratorBaseUrl,
  apiKey: SettingsSecretValue.pipe(Schema.withDecodingDefault(Effect.succeed("")), secretSetting),
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
});
export type TextGeneratorConfig = typeof TextGeneratorConfig.Type;

export const TextGeneratorModel = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
});
export type TextGeneratorModel = typeof TextGeneratorModel.Type;

export const ListTextGeneratorModelsInput = Schema.Struct({
  id: ProviderInstanceId,
  /**
   * Unsaved settings to check before saving, such as from the add dialog. A redacted key keeps
   * the one saved under `id`.
   */
  config: Schema.optional(TextGeneratorConfig),
  /** Skip the server's cached list and ask the API again. */
  refresh: Schema.optional(Schema.Boolean),
  /** Also have a model answer a tiny prompt, which proves the key, endpoint, and model. */
  test: Schema.optional(Schema.Boolean),
  /** With `test`, the model to try; a cheap listed one when omitted. */
  model: Schema.optional(TrimmedNonEmptyString),
});
export type ListTextGeneratorModelsInput = typeof ListTextGeneratorModelsInput.Type;

export const ListTextGeneratorModelsResult = Schema.Struct({
  models: Schema.Array(TextGeneratorModel),
  /** The model that answered, when `test` was set. */
  testedModel: Schema.optional(TrimmedNonEmptyString),
});
export type ListTextGeneratorModelsResult = typeof ListTextGeneratorModelsResult.Type;

export class TextGeneratorError extends Schema.TaggedError<TextGeneratorError>()(
  "TextGeneratorError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export const SecretProviderKind = SecretProviderSlug.pipe(Schema.brand("SecretProviderKind"));
export type SecretProviderKind = typeof SecretProviderKind.Type;

export const SecretProviderLabel = TrimmedNonEmptyString.check(Schema.isMaxLength(64));

/** Kinds decode their own config; unknown-kind envelopes round-trip verbatim across versions. */
export const SecretProviderConfig = Schema.Struct({
  kind: SecretProviderKind,
  label: TrimmedNonEmptyString,
  config: Schema.optionalKey(Schema.Unknown),
});
export type SecretProviderConfig = typeof SecretProviderConfig.Type;

// Limits that may change later are enforced on writes only, never on the stored envelope. The
// server also checks the kind and its config against the secret providers it has loaded.
const SecretProviderConfigWrite = Schema.Struct({
  ...SecretProviderConfig.fields,
  label: SecretProviderLabel,
});

export const SourceControlHostSettings = Schema.Record(Schema.String, Schema.Unknown);
export type SourceControlHostSettings = typeof SourceControlHostSettings.Type;

export const ObservabilitySettings = Schema.Struct({
  otlpTracesUrl: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  otlpMetricsUrl: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  otlpLogsUrl: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
});
export type ObservabilitySettings = typeof ObservabilitySettings.Type;

export const SourceControlWritingStyleMode = Schema.Literals([
  "repo_conventions",
  "conventional_commits",
  "custom",
]);
export type SourceControlWritingStyleMode = typeof SourceControlWritingStyleMode.Type;

export const SourceControlWritingStyleSettings = Schema.Struct({
  mode: SourceControlWritingStyleMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("repo_conventions" as const)),
  ),
  customInstructions: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  followChangeRequestTemplates: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(true)),
  ),
});
export type SourceControlWritingStyleSettings = typeof SourceControlWritingStyleSettings.Type;

const LegacySourceControlWritingStyle = TrimmedString.pipe(
  Schema.decodeTo(
    Schema.toType(SourceControlWritingStyleSettings),
    SchemaTransformation.transform({
      decode: (value): SourceControlWritingStyleSettings => ({
        mode: value.length > 0 ? "custom" : "repo_conventions",
        customInstructions: value,
        followChangeRequestTemplates: true,
      }),
      encode: (value) => value.customInstructions,
    }),
  ),
);

// The struct member comes first so encoding uses its defaulted fields: the server strips
// default sub-fields before writing settings.json, and a toType target would reject them.
const SourceControlWritingStyleSetting = Schema.Union([
  SourceControlWritingStyleSettings,
  LegacySourceControlWritingStyle,
]);

export const BranchNamingMode = Schema.Literals(["static", "semantic", "custom"]);
export type BranchNamingMode = typeof BranchNamingMode.Type;

export interface BranchNamingOptions {
  mode: BranchNamingMode;
  prefix: string;
  instructions: string;
}

export const DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL = Duration.seconds(30);
export const DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL = Duration.minutes(5);

export const BackgroundActivityProfile = Schema.Literals([
  "balanced",
  "performance",
  "battery-saver",
]);
export type BackgroundActivityProfile = typeof BackgroundActivityProfile.Type;
export const DEFAULT_BACKGROUND_ACTIVITY_PROFILE: BackgroundActivityProfile = "balanced";

export const BackgroundActivityProfileSelection = Schema.Literals([
  "balanced",
  "performance",
  "battery-saver",
  "custom",
]);
export type BackgroundActivityProfileSelection = typeof BackgroundActivityProfileSelection.Type;

export const BackgroundActivityOverrides = Schema.Struct({
  automaticGitFetchInterval: Schema.optionalKey(Schema.DurationFromMillis),
  providerHealthRefreshInterval: Schema.optionalKey(Schema.DurationFromMillis),
  hostPowerMonitorActiveInterval: Schema.optionalKey(Schema.DurationFromMillis),
  hostPowerMonitorIdleInterval: Schema.optionalKey(Schema.DurationFromMillis),
  pauseWhenHostLocked: Schema.optionalKey(Schema.Boolean),
  pauseWhenHostLowPower: Schema.optionalKey(Schema.Boolean),
  pauseWhenClientLowPower: Schema.optionalKey(Schema.Boolean),
  pauseWhenOnBattery: Schema.optionalKey(Schema.Boolean),
});
export type BackgroundActivityOverrides = typeof BackgroundActivityOverrides.Type;

export const BackgroundActivitySettings = Schema.Struct({
  schemaVersion: Schema.Literal(1).pipe(Schema.withDecodingDefault(Effect.succeed(1 as const))),
  profile: BackgroundActivityProfileSelection.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BACKGROUND_ACTIVITY_PROFILE)),
  ),
  baseProfile: Schema.optionalKey(BackgroundActivityProfile),
  overrides: BackgroundActivityOverrides.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
}).pipe(Schema.withDecodingDefault(Effect.succeed({})));
export type BackgroundActivitySettings = typeof BackgroundActivitySettings.Type;

export const ResponseStreamingMode = Schema.Literals(["turn", "paragraph"]);
export type ResponseStreamingMode = typeof ResponseStreamingMode.Type;

const StorageRetentionDays = Schema.NullOr(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3650 })),
);
const SettledWorktreeRetentionDays = Schema.NullOr(
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3650 })),
);

export const WorktreeKeepWhen = Schema.Literals([
  "any-local-files",
  "uncommitted-changes",
  "tracked-changes",
]);
export type WorktreeKeepWhen = typeof WorktreeKeepWhen.Type;

export const WorktreeCleanupRules = Schema.Struct({
  worktreeKeepWhen: WorktreeKeepWhen.pipe(
    Schema.withDecodingDefault(Effect.succeed("uncommitted-changes")),
  ),
  worktreeAfterDays: StorageRetentionDays,
  worktreeSettledAfterDays: SettledWorktreeRetentionDays.pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  worktreeOnMerge: Schema.Boolean,
  worktreeOnDelete: Schema.Boolean,
  worktreeUnchanged: Schema.Boolean,
});
export type WorktreeCleanupRules = typeof WorktreeCleanupRules.Type;

export const WorktreeCleanup = Schema.NullOr(
  Schema.Union([
    Schema.Struct({ mode: Schema.Literal("off") }),
    Schema.Struct({ mode: Schema.Literal("custom"), rules: WorktreeCleanupRules }),
  ]),
);
export type WorktreeCleanup = typeof WorktreeCleanup.Type;

/**
 * Who may create isolated checkouts on this machine. `weave` creates Weave worktrees; `xwing` routes new
 * isolated threads to Xwing environments; `off` refuses isolation. The server enforces it.
 */
export const WorktreeProvider = LiteralsWithLegacy(["weave", "xwing", "off"], { t3: "weave" });
export type WorktreeProvider = typeof WorktreeProvider.Type;

export const PROJECT_SCOPED_SERVER_SETTING_KEYS = [
  "worktreeCleanup",
  "defaultModelSelection",
  "defaultRuntimeMode",
  "defaultThreadEnvMode",
  "newWorktreesStartFromOrigin",
  "worktreeSubmodules",
  "defaultAutoPull",
  "defaultProjectScripts",
  "enableAgentBrowserAccess",
  "enableAgentDeviceAccess",
  "textGenerationModelSelection",
  "textGenerationFollowsThread",
  "threadTitleInstructions",
  "sourceControlWriterModelSelection",
  "reviewGuideModelSelection",
  "reviewGuideInstructions",
  "sourceControlWritingStyle",
  "removeAgentCreditsOnMerge",
  "branchNamingMode",
  "branchNamePrefix",
  "branchNameInstructions",
  "pullRequestMergeMethod",
  "sidebarAutoSettleOnMerge",
  "sidebarAutoSettleAfterDays",
  "sidebarAutoSettleKeepPullRequests",
  "continueThreadsAfterServerUpdate",
  "responseStreamingMode",
  "speechProjectCustomWords",
  "defaultTileLayoutId",
  "mcpServers",
  "disabledSkills",
] as const;
export type ProjectScopedServerSettingKey = (typeof PROJECT_SCOPED_SERVER_SETTING_KEYS)[number];

/** The parts of Weavewing's prompt a person may replace with their own text. */
export const PromptSectionId = Schema.Literals(["questions", "trackedAnswers"]);
export type PromptSectionId = typeof PromptSectionId.Type;

/** UTF-8 bytes. Codex silently cuts a prompt entry over 4,000, and Weave adds a heading. */
export const PROMPT_SECTION_MAX_BYTES = 3_950;
export const promptSectionBytes = (text: string) => new TextEncoder().encode(text).byteLength;

/** Some providers get the text through a process environment, which cannot hold a NUL. */
const PromptSectionText = Schema.String.pipe(
  Schema.decodeTo(
    Schema.String,
    SchemaTransformation.transform({
      decode: (text) => text.replace(/[^\P{Cc}\t\n\r]/gu, ""),
      encode: (text) => text,
    }),
  ),
);

/** No length check here: a check that fails would discard the text, or every setting beside it. */
export const PromptSectionEdit = Schema.Struct({
  /** Empty leaves the section out. */
  text: PromptSectionText,
  /** Weavewing's suggestion when the text was saved. */
  basedOn: Schema.optionalKey(Schema.String),
  /** Revision of the newer suggestion the person decided against. */
  keptOver: Schema.optionalKey(Schema.String),
});
export type PromptSectionEdit = typeof PromptSectionEdit.Type;

export const PromptSectionEdits = Schema.Struct({
  questions: ForwardCompatibleOptional(PromptSectionEdit),
  trackedAnswers: ForwardCompatibleOptional(PromptSectionEdit),
});
export type PromptSectionEdits = typeof PromptSectionEdits.Type;

const PromptSectionEditPatch = Schema.optional(
  Schema.NullOr(
    PromptSectionEdit.check(
      Schema.makeFilter(
        ({ text }) =>
          promptSectionBytes(text) <= PROMPT_SECTION_MAX_BYTES ||
          `A prompt section holds at most ${PROMPT_SECTION_MAX_BYTES} bytes.`,
      ),
    ),
  ),
);

export const ProjectProviderInstanceOverride = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
});
export type ProjectProviderInstanceOverride = typeof ProjectProviderInstanceOverride.Type;

/** Absent keys inherit; null is a value for nullable settings.
 * providerInstances overrides fields per instance; other keys replace the whole setting. */
export const ProjectSettingsOverrides = Schema.Struct({
  worktreeCleanup: Schema.optionalKey(WorktreeCleanup),
  defaultModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  defaultRuntimeMode: Schema.optionalKey(RuntimeMode),
  defaultThreadEnvMode: Schema.optionalKey(ThreadEnvMode),
  newWorktreesStartFromOrigin: Schema.optionalKey(Schema.Boolean),
  worktreeSubmodules: ForwardCompatibleOptional(WorktreeSubmodules),
  defaultAutoPull: Schema.optionalKey(Schema.Boolean),
  defaultProjectScripts: Schema.optionalKey(Schema.Array(ProjectScript)),
  enableAgentBrowserAccess: Schema.optionalKey(Schema.Boolean),
  enableAgentDeviceAccess: Schema.optionalKey(Schema.Boolean),
  textGenerationModelSelection: Schema.optionalKey(ModelSelection),
  textGenerationFollowsThread: Schema.optionalKey(Schema.Boolean),
  threadTitleInstructions: Schema.optionalKey(TrimmedString),
  sourceControlWriterModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  reviewGuideModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  reviewGuideInstructions: Schema.optionalKey(TrimmedString),
  sourceControlWritingStyle: Schema.optionalKey(SourceControlWritingStyleSetting),
  removeAgentCreditsOnMerge: Schema.optionalKey(Schema.Boolean),
  branchNamingMode: Schema.optionalKey(BranchNamingMode),
  branchNamePrefix: Schema.optionalKey(TrimmedString),
  branchNameInstructions: Schema.optionalKey(TrimmedString),
  pullRequestMergeMethod: Schema.optionalKey(Schema.NullOr(PullRequestMergeMethod)),
  sidebarAutoSettleOnMerge: Schema.optionalKey(Schema.Boolean),
  sidebarAutoSettleAfterDays: Schema.optionalKey(Schema.NullOr(SidebarAutoSettleAfterDays)),
  sidebarAutoSettleKeepPullRequests: Schema.optionalKey(Schema.Boolean),
  continueThreadsAfterServerUpdate: Schema.optionalKey(Schema.Boolean),
  responseStreamingMode: Schema.optionalKey(ResponseStreamingMode),
  speechProjectCustomWords: Schema.optionalKey(SpeechCustomWords),
  defaultTileLayoutId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  providerInstances: Schema.optionalKey(
    Schema.Record(ProviderInstanceId, ProjectProviderInstanceOverride),
  ),

  // Sparse: merged per name over the environment's value, not a replacement.
  mcpServers: ForwardCompatibleOptional(McpServerProjectOverrides),
  disabledSkills: ForwardCompatibleOptional(DisabledSkillsProjectOverride),
} satisfies Record<ProjectScopedServerSettingKey | "providerInstances", unknown>);

export type ProjectSettingsOverrides = typeof ProjectSettingsOverrides.Type;

// Whole-entry writers must round-trip unknown keys; keep the type closed to catch misspellings.
export const keepUnknownOverrideKeys = <Entry extends Schema.Struct<Schema.Struct.Fields>>(
  entry: Entry,
): Schema.Codec<
  Entry["Type"],
  Entry["Encoded"],
  Entry["DecodingServices"],
  Entry["EncodingServices"]
> => Schema.StructWithRest(entry, [Schema.Record(Schema.String, Schema.Unknown)]);

/** True if null stores an override; otherwise null removes it. */
export function isNullableProjectSettingsOverride(key: ProjectScopedServerSettingKey): boolean {
  return NULLABLE_PROJECT_SETTINGS_OVERRIDES.has(key);
}
const NULLABLE_PROJECT_SETTINGS_OVERRIDES: ReadonlySet<ProjectScopedServerSettingKey> = new Set<
  {
    [K in ProjectScopedServerSettingKey]: null extends ProjectSettingsOverrides[K] ? K : never;
  }[ProjectScopedServerSettingKey]
>([
  "defaultModelSelection",
  "sourceControlWriterModelSelection",
  "reviewGuideModelSelection",
  "pullRequestMergeMethod",
  "sidebarAutoSettleAfterDays",
  "defaultTileLayoutId",
]);

/** Reclaimable bytes from which the offline `weavewing doctor` repair is worth suggesting. */
export const DATABASE_COMPACTION_RECOMMENDED_BYTES = 1024 ** 3;

export const DatabaseStorageStatus = Schema.Struct({
  databaseBytes: Schema.Number,
  /** Free pages inside the file that an offline VACUUM (or incremental auto_vacuum) returns to disk. */
  reclaimableBytes: Schema.Number,
  /** False on databases created before incremental auto_vacuum; `weavewing doctor` converts them. */
  incrementalVacuumEnabled: Schema.Boolean,
  /** Run on the host while offline. */
  compactCommand: Schema.String,
  /** The server can run the repair itself: the desktop app or background service restarts it. */
  canReclaim: Schema.optionalKey(Schema.Boolean),
  /** Why the last repair started from Settings failed. */
  reclaimFailure: Schema.optionalKey(Schema.String),
});
export type DatabaseStorageStatus = typeof DatabaseStorageStatus.Type;

export class DatabaseReclaimError extends Schema.TaggedError<DatabaseReclaimError>()(
  "DatabaseReclaimError",
  { reason: Schema.String },
) {
  override get message() {
    return this.reason;
  }
}

export function shouldRecommendDatabaseCompaction(status: DatabaseStorageStatus): boolean {
  return (
    !status.incrementalVacuumEnabled &&
    status.reclaimableBytes >= DATABASE_COMPACTION_RECOMMENDED_BYTES
  );
}

/** Offline minutes the repair takes, at 30 s per GiB of live data (a BB-1 NVMe disk took 21 s). */
export function databaseReclaimMinutes(status: DatabaseStorageStatus): number {
  const liveGiB = (status.databaseBytes - status.reclaimableBytes) / 1024 ** 3;
  return Math.max(1, Math.ceil(liveGiB / 2));
}

export const StorageCleanupReportEntry = Schema.Struct({
  kind: Schema.Literals(["worktree", "browser-artifacts", "logs"]),
  outcome: Schema.Literals(["removed", "kept", "failed"]),
  reason: Schema.String,
  path: Schema.NullOr(Schema.String),
  projectPath: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  threadId: Schema.NullOr(ThreadId),
  threadTitle: Schema.NullOr(Schema.String),
  bytes: Schema.NullOr(Schema.Number).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  files: Schema.NullOr(Schema.Number).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
});
export type StorageCleanupReportEntry = typeof StorageCleanupReportEntry.Type;
export const StorageCleanupReport = Schema.Struct({
  trigger: Schema.Literals(["automatic", "manual"]),
  startedAt: Schema.String,
  finishedAt: Schema.String,
  entries: Schema.Array(StorageCleanupReportEntry),
  counts: Schema.Struct({ removed: Schema.Number, kept: Schema.Number, failed: Schema.Number }),
  omittedCount: Schema.Number,
  bytesFreed: Schema.Number.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
});
export type StorageCleanupReport = typeof StorageCleanupReport.Type;

/** One worktree that cleanup deleted. Its branch and commit stay in the repository. */
export const StorageCleanupRemoval = Schema.Struct({
  id: Schema.Number,
  removedAt: Schema.String,
  path: Schema.String,
  projectPath: Schema.String,
  threadId: ThreadId,
  threadTitle: Schema.String,
  branch: Schema.String,
  commit: Schema.String,
  bytes: Schema.NullOr(Schema.Number),
  reason: Schema.String,
  /** Where the rest is when the deletion didn't finish. Weavewing never deletes it later. */
  remains: Schema.NullOr(Schema.String),
  /** Whether the rest passed every check, so that nothing in it is lost by deleting it by hand. */
  remainsChecked: Schema.Boolean,
});
export type StorageCleanupRemoval = typeof StorageCleanupRemoval.Type;

export const StorageCleanupSettings = Schema.Struct({
  worktreeKeepWhen: WorktreeKeepWhen.pipe(
    Schema.withDecodingDefault(Effect.succeed("uncommitted-changes")),
  ),
  worktreeAfterDays: StorageRetentionDays.pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  worktreeSettledAfterDays: SettledWorktreeRetentionDays.pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  worktreeOnMerge: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  worktreeOnDelete: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  worktreeUnchanged: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  browserArtifactsAfterDays: StorageRetentionDays.pipe(
    Schema.withDecodingDefault(Effect.succeed(14)),
  ),
  logsAfterDays: StorageRetentionDays.pipe(Schema.withDecodingDefault(Effect.succeed(14))),
});
export type StorageCleanupSettings = typeof StorageCleanupSettings.Type;

const CloudSpeechCredential = SettingsSecretValue.pipe(
  Schema.withDecodingDefault(Effect.succeed("")),
);
export const CloudSpeechCredentials = Schema.Struct({
  openai: CloudSpeechCredential,
  xai: CloudSpeechCredential,
  openrouter: CloudSpeechCredential,
});

const TailnetConnectPort = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 }));

/** Ports the tailnet page probes on each of the caller's machines, besides this server's own. */
const DEFAULT_TAILNET_CONNECT_DISCOVERY_PORTS = [3773, 3774] as const;

/**
 * Lets the user's own tailnet devices open `/tailnet` and pair without copying a token. Callers
 * are identified by Tailscale, never by request headers. An empty `allowedLogins` admits only the
 * login that owns this machine's Tailscale node.
 */
export const TailnetConnectSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  allowedLogins: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  discoveryPorts: Schema.Array(TailnetConnectPort).pipe(
    Schema.withDecodingDefault(Effect.succeed([...DEFAULT_TAILNET_CONNECT_DISCOVERY_PORTS])),
  ),
});
export type TailnetConnectSettings = typeof TailnetConnectSettings.Type;

export const DEFAULT_TEXT_GENERATION_MODEL_SELECTION = {
  instanceId: ProviderInstanceId.make("codex"),
  model: DEFAULT_TEXT_GENERATION_MODEL,
  options: [{ id: "reasoningEffort", value: DEFAULT_TEXT_GENERATION_REASONING_EFFORT }],
};

const FeedName = Schema.String.check(
  Schema.isPattern(/^(?:[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?)?$/, {
    expected: "up to 32 small letters, digits and hyphens",
  }),
);

/** `compare` switches the helper on and off by the hour, to tell what it gains. */
export const GitStarterMode = Schema.Literals(["off", "on", "compare"]);
export type GitStarterMode = typeof GitStarterMode.Type;

export const ServerSettings = Schema.Struct({
  // Null means unmigrated; empty is authoritative and must not resurrect cleared preferences.
  favorites: Schema.NullOr(ModelFavorites).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  providerModelPreferences: Schema.NullOr(ProviderModelPreferences).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  worktreeCleanup: WorktreeCleanup.pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  storageCleanup: StorageCleanupSettings.pipe(
    Schema.withDecodingDefault(Effect.succeed(Schema.decodeSync(StorageCleanupSettings)({}))),
  ),

  worktreeProvider: WorktreeProvider.pipe(Schema.withDecodingDefault(Effect.succeed("weave"))),
  worktreesDirectory: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** The owner's name in this machine's feeds: `@name` in a message addresses them. Empty: none. */
  feedName: FeedName.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** macOS only, Labs beta: clone new worktrees from a cached checkout instead of writing every file. */
  fastWorktreeCheckout: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Set only through the grant RPCs, which resolve real paths and refuse protected files. */
  outsideWorkspaceEditGrants: Schema.Array(OutsideWorkspaceEditGrant).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  /** Which tool calls the Context panel records as knowledge loads. A stored list that no longer decodes, such as the earlier regex format, falls back to the defaults. */
  loadWatchers: LoadWatchers.pipe(
    Schema.catchDecoding(() => Effect.succeedSome(DEFAULT_LOAD_WATCHERS)),
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_LOAD_WATCHERS)),
  ),
  /** Server-maintained history keeps old worktrees eligible for cleanup and review diffs. */
  previousWorktreesDirectories: Schema.Array(TrimmedString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  responseStreamingMode: ResponseStreamingMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("paragraph" as const)),
  ),
  enableProviderUpdateChecks: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
  // Weavewing: external chat media stays behind consent unless the user opts in.
  autoLoadRemoteMedia: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  continueThreadsAfterServerUpdate: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(true)),
  ),
  /** Holds an OS sleep inhibitor while any run is active; closing a laptop lid still sleeps it. */
  keepAwakeWhileAgentsWork: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Lets the phone app store how fast it responds in this server's trace file, and only there. */
  recordPhoneTimings: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),

  enableAgentBrowserAccess: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  cloudSpeechCredentials: CloudSpeechCredentials.pipe(
    Schema.withDecodingDefault(Effect.succeed({ openai: "", xai: "", openrouter: "" })),
  ),
  speechModelId: Schema.String.pipe(
    Schema.withDecodingDefault(Effect.succeed("handy-computer/parakeet-unified-en-0.6b-gguf")),
  ),
  speechAcceleration: SpeechAcceleration.pipe(Schema.withDecodingDefault(Effect.succeed("auto"))),
  speechModelUnloadTimeout: SpeechModelUnloadTimeout.pipe(
    Schema.withDecodingDefault(Effect.succeed("min_15")),
  ),
  // Vocabulary shared by everyone who dictates in a project; it lives with the project's environment.
  speechProjectCustomWords: SpeechCustomWords.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  tileLayouts: SavedTileLayouts.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_TILE_LAYOUTS)),
  ),
  /** Applied to drafts the user starts; null opens new threads without a saved layout. */
  defaultTileLayoutId: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  // Null follows textGenerationModelSelection; a selection pins transcript cleanup to its own model.
  speechPostProcessingModelSelection: Schema.NullOr(ModelSelection).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  projectAgentBrowserAccessOverrides: Schema.Record(ProjectId, Schema.Boolean).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  defaultAutoPull: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  defaultProjectScripts: Schema.Array(ProjectScript).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  projectScriptOverrides: Schema.Record(ProjectId, Schema.NullOr(Schema.Array(ProjectScript))).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  projectAutoPullOverrides: Schema.Record(ProjectId, Schema.Boolean).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  defaultModelSelection: Schema.NullOr(ModelSelection).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  fallbackModelSelection: Schema.NullOr(ModelSelection).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  defaultRuntimeMode: RuntimeMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_RUNTIME_MODE)),
  ),
  /** The user has answered what full access means, on any device. */
  fullAccessExplained: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),

  projectSettingsOverrides: Schema.Record(
    ProjectId,
    keepUnknownOverrideKeys(ProjectSettingsOverrides),
  ).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  /** Fold once so restarts cannot undo later UI resets. */
  projectSettingsFolded: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /**
   * Claude built-in tools already added to saved tool lists, each once, so restarts cannot undo a
   * later choice to give Claude one back.
   */
  claudeBuiltinToolsFolded: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),

  enableAgentDeviceAccess: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Enabling the Device panel must not grant providers device control. */
  enableDeviceSupport: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  deviceOnboardingCompleted: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  deviceHosts: SshDeviceHostConfigs.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  easDeviceHosts: EasDeviceHostConfigs.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  simlockDeviceHosts: SimlockDeviceHostConfigs.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** Alpha: Simlock device hosts. Off, the server ignores `simlockDeviceHosts`. */
  simlockDeviceHostsEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Null never settles an idle thread. Settling hides work, so both rules are off until chosen. */
  sidebarAutoSettleAfterDays: Schema.NullOr(SidebarAutoSettleAfterDays).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  compactIdleThreads: LegacyCompactIdleThreads.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
  idleCompaction: Schema.optionalKey(IdleCompactionMode),
  snoozeLimitedThreads: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  autoResumeLimitedThreads: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  snoozePresets: SnoozePresetSettings.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SNOOZE_PRESETS)),
  ),
  /** Clients hide threads with these tags while `hideTaggedThreads` is on. Bad entries drop alone, so a hand edit cannot reset settings. */
  hiddenThreadTags: Schema.Array(Schema.Unknown).pipe(
    Schema.decodeTo(
      Schema.Array(Schema.String),
      SchemaTransformation.transform<ReadonlyArray<string>, ReadonlyArray<unknown>>({
        decode: (values) => values.filter((value) => typeof value === "string"),
        encode: (values) => values,
      }),
    ),
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  hideTaggedThreads: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /**
   * Beta: links to the user's other machines, both ways. Off refuses new links, calls over links
   * and tasks on another machine; tasks already running there finish.
   */
  linkedEnvironmentsEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /**
   * Agents' questions and tasks only the user can do show as cards and
   * in the strip above the composer, and agents get the question tools. New agent sessions follow
   * a change.
   */
  waitingCardsEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Guide topics agents may not read; a topic missing here is on, so new topics start on. */
  disabledGuideTopics: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  /** The person's own text for parts of Weavewing's prompt; a missing part follows the suggestion. */
  promptSectionEdits: PromptSectionEdits.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  tailnetConnect: TailnetConnectSettings.pipe(
    Schema.withDecodingDefault(Effect.succeed(Schema.decodeSync(TailnetConnectSettings)({}))),
  ),
  /**
   * Runs tailcat so desktops paired with this server reach it from any network. The server applies
   * a change at once; `weavewing connect` and the desktop's Settings write it.
   */
  tailcatEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /**
   * Raising it asks the server to replace its tailcat key, so the old address stops working. A
   * counter rather than an off-and-on toggle, which the settings watcher could merge into nothing.
   */
  tailcatKeyGeneration: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  /** Beta: Claude and Codex predict the next prompt after completed turns. Codex follows a change at once; open Claude threads after they restart. */
  promptSuggestionsEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Beta: agents can plan a goal's phases. Off hides plans and their tool; stored plans stay. */
  goalPlansEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Trial: a helper process starts Git. Linux only, elsewhere ignored. */
  gitStarter: GitStarterMode.pipe(Schema.withDecodingDefault(Effect.succeed("off" as const))),
  sidebarAutoSettleKeepPullRequests: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
  sidebarAutoSettleOnMerge: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /**
   * On: settling stops what a thread's terminals run and keeps each terminal and its history.
   * Off: it closes terminals waiting at a prompt and leaves running commands alone.
   */
  settleKeepsTerminals: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  backgroundActivity: BackgroundActivitySettings,

  automaticGitFetchInterval: Schema.DurationFromMillis.pipe(
    Schema.withDecodingDefault(
      Effect.succeed(Duration.toMillis(DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL)),
    ),
  ),
  providerHealthRefreshInterval: Schema.DurationFromMillis.pipe(
    Schema.withDecodingDefault(
      Effect.succeed(Duration.toMillis(DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL)),
    ),
  ),
  backgroundActivityProfile: BackgroundActivityProfile.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BACKGROUND_ACTIVITY_PROFILE)),
  ),
  defaultTheme: DefaultThemePreference.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** Distinguishes repeated sets of the same theme so clients apply each one. */
  defaultThemeSetAt: Schema.String.check(Schema.isMaxLength(64)).pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
  defaultAppearance: DefaultAppearancePreference.pipe(
    Schema.withDecodingDefault(Effect.succeed("" as const)),
  ),
  defaultAppearanceSetAt: Schema.String.check(Schema.isMaxLength(64)).pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
  environmentIcon: ForwardCompatibleNullable(EnvironmentMachineKind).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  /** Null inherits weave.json, then local; omit it on the wire for older clients requiring a literal. */
  defaultThreadEnvMode: OmittedWhenNull(ThreadEnvMode),
  newWorktreesStartFromOrigin: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(true)),
  ),
  /** Null inherits weave.json, then recursive; unknown values decode to null for older clients. */
  worktreeSubmodules: ForwardCompatibleNullable(WorktreeSubmodules).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  scratchStartDirectory: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed("~/code"))),
  addProjectBaseDirectory: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  designDocumentsDirectory: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** Clones default to `<addProjectBaseDirectory>/<host>/<owner>/<repo>`, like ghq. */
  ghqCloneLayout: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Summarize long messages from other threads and tasks into one line for their cards. */
  incomingCardSummaries: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** When a background agent checks each comment's quick answer against the code. */
  commentChecks: CommentChecksMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("always" as const)),
  ),
  /** How many warm sessions answer comments at once, across threads. */
  commentAnswerPoolSize: CommentAnswerPoolSize.pipe(Schema.withDecodingDefault(Effect.succeed(3))),
  /** How many checked comments a thread gathers before a rebuild folds them into its base. */
  commentRebuildAfter: CommentRebuildAfter.pipe(Schema.withDecodingDefault(Effect.succeed(8))),
  /**
   * When a thread nears compaction, the share of the compaction point at which its next ordinary
   * turn asks the agent to refresh a stale brief; null turns the request off.
   */
  briefRefreshThresholdPercent: Schema.NullOr(BriefRefreshThresholdPercent).pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BRIEF_REFRESH_THRESHOLD_PERCENT)),
  ),
  /**
   * How much of the chat before a compaction the first turn after it replays verbatim;
   * null replays none.
   */
  chatReplayTokens: Schema.NullOr(ChatReplayTokens).pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_CHAT_REPLAY_TOKENS)),
  ),
  chatReplayPriority: ChatReplayPriority.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_CHAT_REPLAY_PRIORITY)),
  ),
  textGenerationModelSelection: ModelSelection.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_TEXT_GENERATION_MODEL_SELECTION)),
  ),
  /** While the selection is still the default, background text goes to each thread's own provider. */
  textGenerationFollowsThread: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(true)),
  ),
  threadTitleInstructions: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  branchNamingMode: BranchNamingMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("static" as const)),
  ),
  branchNamePrefix: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed("weave"))),
  branchNameInstructions: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  removeAgentCreditsOnMerge: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  sourceControlWritingStyle: SourceControlWritingStyleSetting.pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  sourceControlWriterModelSelection: Schema.NullOr(ModelSelection).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  reviewGuidesEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  reviewGuideModelSelection: Schema.NullOr(ModelSelection).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  reviewGuideInstructions: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),

  pullRequestMergeMethod: Schema.NullOr(PullRequestMergeMethod).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),

  // Schema.Unknown preserves unknown-driver configs across versions; see providerInstance.ts.
  providerInstances: Schema.Record(ProviderInstanceId, ProviderInstanceConfig).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  // Retained across removals so a recreated connection cannot inherit old thread overrides.
  compactionConnectionGenerations: Schema.Record(ProviderInstanceId, Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  observability: ObservabilitySettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  sourceControlHosts: Schema.Record(Schema.String, SourceControlHostSettings).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  /** Hosts the add and publish project pickers offer, by kind. An unset host is off, except the default one. */
  offeredSourceControlProviders: Schema.Record(Schema.String, Schema.Boolean).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  // User-chosen ids preserve rows across edits; undecodable entries round-trip untouched.
  usageLimitSources: Schema.Record(UsageLimitSourceId, UsageLimitSourceConfig).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  textGenerators: Schema.Record(ProviderInstanceId, TextGeneratorConfig).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  secretProviders: Schema.Record(SecretProviderId, SecretProviderConfig).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),

  usagePriceOverrides: Schema.Record(TrimmedNonEmptyString, UsageModelPriceOverride).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),

  usageModelAliases: Schema.Record(TrimmedNonEmptyString, TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),

  /** Sent by the Usage tab with each summary request to this environment; edit in settings.json. Invalid values are ignored. */
  usageModelFilter: ForwardCompatibleOptional(UsageModelFilter),
  /** MCP servers Weave adds to every provider session, keyed by server name. */
  mcpServers: McpServers.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  /** Skill names hidden from every agent on this environment. */
  disabledSkills: DisabledSkills.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /**
   * Sign-ins this profile doesn't offer. They stay on the computer for the others, and no agent of
   * this profile runs with one, even where a project switches it on.
   */
  withheldProviderInstances: Schema.Array(ProviderInstanceId).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  /**
   * How a profile was created. Each device keeps app settings of its own, so it copies the first
   * profile's when it first sees one made with `copy`. Set once; no patch changes it.
   */
  appSettingsStart: Schema.Literals(["fresh", "copy"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("fresh" as const)),
  ),
  wingTools: WingToolsSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
});
export type ServerSettings = typeof ServerSettings.Type;

export const DEFAULT_SERVER_SETTINGS: ServerSettings = Schema.decodeSync(ServerSettings)({});

export const providerInstanceConfigEnabledFlag = (config: unknown): boolean | undefined => {
  if (config === null || typeof config !== "object" || Array.isArray(config)) {
    return undefined;
  }
  const enabled = (config as { readonly enabled?: unknown }).enabled;
  return typeof enabled === "boolean" ? enabled : undefined;
};

// Must match each driver's enabled decoding default.
const DEFAULT_DISABLED_PROVIDER_DRIVERS: ReadonlySet<ProviderDriverKind> = new Set(
  ["cursor", "grok", "fx", "kiro", "muse", "pi", "opencode", "antigravity"].map((driver) =>
    ProviderDriverKind.make(driver),
  ),
);

const DEFAULT_ENABLED_DEFAULT_INSTANCES: ReadonlySet<ProviderInstanceId> = new Set(
  ["codex", "claudeAgent"].map((instanceId) => ProviderInstanceId.make(instanceId)),
);

export const isUnconfiguredDefaultInstanceEnabled = (instanceId: ProviderInstanceId): boolean =>
  DEFAULT_ENABLED_DEFAULT_INSTANCES.has(instanceId);

const defaultEnabledForDriver = (driver: ProviderDriverKind): boolean =>
  !DEFAULT_DISABLED_PROVIDER_DRIVERS.has(driver);

export const resolveProviderInstanceEnabled = (
  instance: Pick<ProviderInstanceConfig, "driver" | "enabled" | "config">,
): boolean => {
  const configEnabled = providerInstanceConfigEnabledFlag(instance.config);
  if (instance.enabled === false || configEnabled === false) {
    return false;
  }
  return instance.enabled ?? configEnabled ?? defaultEnabledForDriver(instance.driver);
};

/** What decides which sign-ins a thread may use, from the settings of its own profile. */
export type SignInSettings = Pick<
  ServerSettings,
  "providerInstances" | "projectSettingsOverrides" | "withheldProviderInstances"
>;

export const resolveProjectProviderInstanceEnabled = (
  settings: SignInSettings,
  projectId: ProjectId | null,
  instanceId: ProviderInstanceId,
): boolean => {
  if (settings.withheldProviderInstances.includes(instanceId)) return false;
  const override =
    projectId === null
      ? undefined
      : settings.projectSettingsOverrides[projectId]?.providerInstances?.[instanceId]?.enabled;
  if (override !== undefined) return override;
  const instanceConfig = Object.hasOwn(settings.providerInstances, instanceId)
    ? settings.providerInstances[instanceId]
    : undefined;
  return instanceConfig !== undefined
    ? resolveProviderInstanceEnabled(instanceConfig)
    : isUnconfiguredDefaultInstanceEnabled(instanceId);
};

/** The text generator a selection names, if any; it takes precedence over a provider instance. */
export const textGeneratorForSelection = (
  settings: Pick<ServerSettings, "textGenerators">,
  instanceId: ProviderInstanceId,
): TextGeneratorConfig | undefined =>
  Object.hasOwn(settings.textGenerators, instanceId)
    ? settings.textGenerators[instanceId]
    : undefined;

/** Whether a text generation selection can run: an enabled text generator or provider instance. */
export const resolveTextGenerationSelectionEnabled = (
  settings: SignInSettings & Pick<ServerSettings, "textGenerators">,
  projectId: ProjectId | null,
  instanceId: ProviderInstanceId,
): boolean =>
  !settings.withheldProviderInstances.includes(instanceId) &&
  (textGeneratorForSelection(settings, instanceId)?.enabled ??
    resolveProjectProviderInstanceEnabled(settings, projectId, instanceId));

const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);

type IdleCompactionSettings = Pick<ServerSettings, "compactIdleThreads" | "idleCompaction">;

/** The environment-wide idle compaction mode, from whichever field the settings carry. */
export const globalIdleCompaction = (settings: IdleCompactionSettings): IdleCompactionMode =>
  settings.idleCompaction ??
  (typeof settings.compactIdleThreads === "string"
    ? settings.compactIdleThreads
    : settings.compactIdleThreads
      ? "beforeCacheExpires"
      : "off");

/** Sets the mode, and the legacy switch shipped clients still read alongside it. */
export const withIdleCompaction = <S extends IdleCompactionSettings>(
  settings: S,
  mode: IdleCompactionMode,
): S => ({ ...settings, idleCompaction: mode, compactIdleThreads: mode === "beforeCacheExpires" });

/** Whether a server reads modes, rather than only the boolean switch from before them. */
const readsIdleCompactionModes = (settings: IdleCompactionSettings) =>
  settings.idleCompaction !== undefined || typeof settings.compactIdleThreads === "string";

/**
 * The patch that sets `mode` in the form the server's settings show it reads:
 * the mode for a server that has `idleCompaction` or kept the mode in the legacy
 * field, the boolean switch for a server from before modes.
 */
export const idleCompactionPatch = (settings: IdleCompactionSettings, mode: IdleCompactionMode) =>
  settings.idleCompaction !== undefined
    ? { idleCompaction: mode }
    : readsIdleCompactionModes(settings)
      ? { compactIdleThreads: mode }
      : { compactIdleThreads: mode === "beforeCacheExpires" };

export const resolveIdleCompaction = (
  settings: Pick<ServerSettings, "providerInstances" | "compactIdleThreads" | "idleCompaction">,
  instanceId: ProviderInstanceId,
): IdleCompactionMode => {
  const instance = Object.hasOwn(settings.providerInstances, instanceId)
    ? settings.providerInstances[instanceId]
    : undefined;
  const override = decodeClaudeSettings(instance?.config ?? {}).pipe(
    Option.map((config) => config.idleCompaction),
    Option.getOrElse(() => "default" as const),
  );
  return override === "default" ? globalIdleCompaction(settings) : override;
};

/** A Claude instance's settings, or none when the instance runs another driver. */
export const claudeInstanceSettings = (
  settings: Pick<ServerSettings, "providerInstances">,
  instanceId: ProviderInstanceId,
): Option.Option<ClaudeSettings> => {
  const instance = Object.hasOwn(settings.providerInstances, instanceId)
    ? settings.providerInstances[instanceId]
    : undefined;
  // Default instances are keyed by their driver kind and need no saved entry.
  if ((instance?.driver ?? instanceId) !== "claudeAgent") return Option.none();
  return decodeClaudeSettings(instance?.config ?? {}).pipe(
    Option.orElse(() => decodeClaudeSettings({})),
  );
};

/** The servers a Claude instance's new threads keep on request; empty for any other driver. */
export const claudeOnRequestMcpServerDefaults = (
  settings: Pick<ServerSettings, "providerInstances">,
  instanceId: ProviderInstanceId,
): ReadonlyArray<string> =>
  claudeInstanceSettings(settings, instanceId).pipe(
    Option.map((config) => parseMcpServerNameList(config.onRequestMcpServers)),
    Option.getOrElse(() => []),
  );

export function compactionConnectionGeneration(
  settings: Pick<ServerSettings, "compactionConnectionGenerations">,
  instanceId: ProviderInstanceId,
): string | null {
  const generations = settings.compactionConnectionGenerations;
  return Object.hasOwn(generations, instanceId) ? (generations[instanceId] ?? null) : null;
}

export const ServerSettingsOperation = Schema.Literals([
  "preview-compaction-replacement",
  "stale-compaction-preview",
  "normalize",
  "check-exists",
  "create-provider-instance",
  "read-file",
  "read-provider-history",
  "read-project-settings",
  "read-secret",
  "remove-secret",
  "remove-stale-secret",
  "write-secret",
  "write-secret-provider",
  "write-file",
  "prepare-directory",
  "write-managed-setting",
  "use-disallowed-provider",
  "find-profile",
]);
export type ServerSettingsOperation = typeof ServerSettingsOperation.Type;

/** Why a provider the administrator's policy leaves out cannot be used. */
export const disallowedProviderMessage = (organization: string | undefined, label: string) =>
  `${organization === undefined ? "Your organization" : `${organization}'s`} policy does not allow the ${label} provider.`;

export class ServerSettingsError extends Schema.TaggedError<ServerSettingsError>()(
  "ServerSettingsError",
  {
    settingsPath: Schema.String,
    operation: ServerSettingsOperation,
    providerInstanceId: Schema.optional(Schema.String),
    environmentVariable: Schema.optional(Schema.String),
    /** For `write-managed-setting`: the locked dot path and who manages it. */
    managedSetting: Schema.optional(Schema.String),
    managedBy: Schema.optional(Schema.String),
    /** For `use-disallowed-provider`: the provider's name as users know it. */
    providerLabel: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    if (this.operation === "stale-compaction-preview") {
      return "Compaction settings changed. Review the current thread overrides before replacing them.";
    }
    if (this.operation === "write-managed-setting") {
      return `${this.managedSetting ?? "This setting"} is managed by ${this.managedBy ?? "your organization"} and cannot be changed.`;
    }
    if (this.operation === "use-disallowed-provider") {
      return disallowedProviderMessage(
        this.managedBy,
        this.providerLabel ?? this.providerInstanceId ?? "this",
      );
    }
    const provider =
      this.providerInstanceId === undefined ? "" : ` for provider ${this.providerInstanceId}`;
    const variable =
      this.environmentVariable === undefined
        ? ""
        : ` and environment variable ${this.environmentVariable}`;
    return `Server settings ${this.operation} failed${provider}${variable} at ${this.settingsPath}.`;
  }
}

export type UnifiedSettings = Omit<ServerSettings, keyof ModelPreferences> & ClientSettings;
export const DEFAULT_UNIFIED_SETTINGS: UnifiedSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  ...DEFAULT_CLIENT_SETTINGS,
};

const ModelSelectionPatch = Schema.Struct({
  instanceId: Schema.optionalKey(ProviderInstanceId),
  model: Schema.optionalKey(TrimmedNonEmptyString),
  options: Schema.optionalKey(ProviderOptionSelections),
});

export const ServerSettingsPatch = Schema.Struct({
  setModelFavorites: Schema.optionalKey(
    Schema.Array(Schema.Struct({ ...ModelFavorite.fields, favorite: Schema.Boolean })),
  ),
  setModelsHidden: Schema.optionalKey(
    Schema.Array(Schema.Struct({ ...ModelFavorite.fields, hidden: Schema.Boolean })),
  ),
  setProviderModelOrder: Schema.optionalKey(
    Schema.Struct({ provider: ProviderInstanceId, modelOrder: Schema.Array(TrimmedString) }),
  ),
  favorites: Schema.optionalKey(ModelFavorites),
  providerModelPreferences: Schema.optionalKey(ProviderModelPreferences),
  // Applied under the settings service's write lock, only while still unset.
  migrateModelPreferences: Schema.optionalKey(
    Schema.Struct({
      favorites: Schema.optionalKey(ModelFavorites),
      providerModelPreferences: Schema.optionalKey(ProviderModelPreferences),
    }),
  ),
  worktreeCleanup: Schema.optionalKey(
    Schema.NullOr(
      Schema.Union([
        Schema.Struct({ mode: Schema.Literal("off") }),
        Schema.Struct({
          mode: Schema.Literal("custom"),
          rules: Schema.Struct({
            worktreeKeepWhen: Schema.optionalKey(WorktreeKeepWhen),
            worktreeAfterDays: Schema.optionalKey(StorageRetentionDays),
            worktreeSettledAfterDays: Schema.optionalKey(SettledWorktreeRetentionDays),
            worktreeOnMerge: Schema.optionalKey(Schema.Boolean),
            worktreeOnDelete: Schema.optionalKey(Schema.Boolean),
            worktreeUnchanged: Schema.optionalKey(Schema.Boolean),
          }),
        }),
      ]),
    ),
  ),
  storageCleanup: Schema.optionalKey(
    Schema.Struct({
      worktreeKeepWhen: Schema.optionalKey(WorktreeKeepWhen),
      worktreeAfterDays: Schema.optionalKey(StorageRetentionDays),
      worktreeSettledAfterDays: Schema.optionalKey(SettledWorktreeRetentionDays),
      worktreeOnMerge: Schema.optionalKey(Schema.Boolean),
      worktreeOnDelete: Schema.optionalKey(Schema.Boolean),
      worktreeUnchanged: Schema.optionalKey(Schema.Boolean),
      browserArtifactsAfterDays: Schema.optionalKey(StorageRetentionDays),
      logsAfterDays: Schema.optionalKey(StorageRetentionDays),
    }),
  ),
  worktreeProvider: Schema.optionalKey(WorktreeProvider),
  worktreesDirectory: Schema.optionalKey(TrimmedString),
  feedName: Schema.optionalKey(FeedName),
  fastWorktreeCheckout: Schema.optionalKey(Schema.Boolean),
  responseStreamingMode: Schema.optionalKey(ResponseStreamingMode),
  enableProviderUpdateChecks: Schema.optionalKey(Schema.Boolean),
  autoLoadRemoteMedia: Schema.optionalKey(Schema.Boolean),
  continueThreadsAfterServerUpdate: Schema.optionalKey(Schema.Boolean),
  keepAwakeWhileAgentsWork: Schema.optionalKey(Schema.Boolean),
  recordPhoneTimings: Schema.optionalKey(Schema.Boolean),
  enableAgentBrowserAccess: Schema.optionalKey(Schema.Boolean),
  cloudSpeechCredentials: Schema.optionalKey(
    Schema.Struct({
      openai: Schema.optionalKey(SettingsSecretValue),
      xai: Schema.optionalKey(SettingsSecretValue),
      openrouter: Schema.optionalKey(SettingsSecretValue),
    }),
  ),
  speechModelId: Schema.optionalKey(Schema.String),
  speechAcceleration: Schema.optionalKey(SpeechAcceleration),
  speechModelUnloadTimeout: Schema.optionalKey(SpeechModelUnloadTimeout),
  speechProjectCustomWords: Schema.optionalKey(SpeechCustomWords),
  tileLayouts: Schema.optionalKey(SavedTileLayouts),
  defaultTileLayoutId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  speechPostProcessingModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  projectAgentBrowserAccessOverrides: Schema.optionalKey(
    Schema.Record(ProjectId, Schema.NullOr(Schema.Boolean)),
  ),
  defaultAutoPull: Schema.optionalKey(Schema.Boolean),
  defaultProjectScripts: Schema.optionalKey(Schema.Array(ProjectScript)),
  projectScriptOverrides: Schema.optionalKey(
    Schema.Record(ProjectId, Schema.NullOr(Schema.Array(ProjectScript))),
  ),
  projectAutoPullOverrides: Schema.optionalKey(
    Schema.Record(ProjectId, Schema.NullOr(Schema.Boolean)),
  ),
  defaultModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  defaultRuntimeMode: Schema.optionalKey(RuntimeMode),
  fallbackModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  /** Replaces each project's override set; null removes it. Omitted providerInstances retains its stored value. */
  projectSettingsOverrides: Schema.optionalKey(
    Schema.Record(
      ProjectId,
      Schema.NullOr(
        keepUnknownOverrideKeys(
          Schema.Struct({
            ...ProjectSettingsOverrides.fields,
            sourceControlWritingStyle: Schema.optionalKey(SourceControlWritingStyleSettings),
          }),
        ),
      ),
    ),
  ),
  enableAgentDeviceAccess: Schema.optionalKey(Schema.Boolean),
  enableDeviceSupport: Schema.optionalKey(Schema.Boolean),
  deviceOnboardingCompleted: Schema.optionalKey(Schema.Boolean),
  fullAccessExplained: Schema.optionalKey(Schema.Boolean),
  deviceHosts: Schema.optionalKey(SshDeviceHostConfigs),
  easDeviceHosts: Schema.optionalKey(EasDeviceHostConfigs),
  simlockDeviceHosts: Schema.optionalKey(SimlockDeviceHostConfigs),
  simlockDeviceHostsEnabled: Schema.optionalKey(Schema.Boolean),
  sidebarAutoSettleAfterDays: Schema.optionalKey(Schema.NullOr(SidebarAutoSettleAfterDays)),
  compactIdleThreads: Schema.optionalKey(LegacyCompactIdleThreads),
  idleCompaction: Schema.optionalKey(IdleCompactionMode),
  sidebarAutoSettleKeepPullRequests: Schema.optionalKey(Schema.Boolean),
  sidebarAutoSettleOnMerge: Schema.optionalKey(Schema.Boolean),
  settleKeepsTerminals: Schema.optionalKey(Schema.Boolean),
  autoResumeLimitedThreads: Schema.optionalKey(Schema.Boolean),
  snoozeLimitedThreads: Schema.optionalKey(Schema.Boolean),
  snoozePresets: Schema.optionalKey(SnoozePresetSettings),
  hiddenThreadTags: Schema.optionalKey(Schema.Array(Schema.String)),
  hideTaggedThreads: Schema.optionalKey(Schema.Boolean),
  linkedEnvironmentsEnabled: Schema.optionalKey(Schema.Boolean),
  waitingCardsEnabled: Schema.optionalKey(Schema.Boolean),
  disabledGuideTopics: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Replaces each named part whole; null goes back to the suggestion. */
  promptSectionEdits: Schema.optionalKey(
    Schema.Struct({ questions: PromptSectionEditPatch, trackedAnswers: PromptSectionEditPatch }),
  ),
  tailcatEnabled: Schema.optionalKey(Schema.Boolean),
  tailcatKeyGeneration: Schema.optionalKey(NonNegativeInt),
  tailnetConnect: Schema.optionalKey(
    Schema.Struct({
      enabled: Schema.optionalKey(Schema.Boolean),
      allowedLogins: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
      discoveryPorts: Schema.optionalKey(Schema.Array(TailnetConnectPort)),
    }),
  ),
  promptSuggestionsEnabled: Schema.optionalKey(Schema.Boolean),
  goalPlansEnabled: Schema.optionalKey(Schema.Boolean),
  gitStarter: Schema.optionalKey(GitStarterMode),
  backgroundActivity: Schema.optionalKey(
    Schema.Struct({
      schemaVersion: Schema.optionalKey(Schema.Literal(1)),
      profile: Schema.optionalKey(BackgroundActivityProfileSelection),
      baseProfile: Schema.optionalKey(BackgroundActivityProfile),
      overrides: Schema.optionalKey(BackgroundActivityOverrides),
    }),
  ),
  automaticGitFetchInterval: Schema.optionalKey(Schema.DurationFromMillis),
  providerHealthRefreshInterval: Schema.optionalKey(Schema.DurationFromMillis),
  backgroundActivityProfile: Schema.optionalKey(BackgroundActivityProfile),
  defaultTheme: Schema.optionalKey(DefaultThemePreference),
  defaultThemeSetAt: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  defaultAppearance: Schema.optionalKey(DefaultAppearancePreference),
  defaultAppearanceSetAt: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  environmentIcon: Schema.optionalKey(Schema.NullOr(EnvironmentMachineKind)),
  defaultThreadEnvMode: Schema.optionalKey(Schema.NullOr(ThreadEnvMode)),
  newWorktreesStartFromOrigin: Schema.optionalKey(Schema.Boolean),
  worktreeSubmodules: Schema.optionalKey(Schema.NullOr(WorktreeSubmodules)),
  scratchStartDirectory: Schema.optionalKey(TrimmedString),
  addProjectBaseDirectory: Schema.optionalKey(TrimmedString),
  designDocumentsDirectory: Schema.optionalKey(TrimmedString),
  ghqCloneLayout: Schema.optionalKey(Schema.Boolean),
  incomingCardSummaries: Schema.optionalKey(Schema.Boolean),
  commentChecks: Schema.optionalKey(CommentChecksMode),
  commentAnswerPoolSize: Schema.optionalKey(CommentAnswerPoolSize),
  commentRebuildAfter: Schema.optionalKey(CommentRebuildAfter),
  briefRefreshThresholdPercent: Schema.optionalKey(Schema.NullOr(BriefRefreshThresholdPercent)),
  chatReplayTokens: Schema.optionalKey(Schema.NullOr(ChatReplayTokens)),
  chatReplayPriority: Schema.optionalKey(ChatReplayPriority),
  textGenerationModelSelection: Schema.optionalKey(ModelSelectionPatch),
  textGenerationFollowsThread: Schema.optionalKey(Schema.Boolean),
  threadTitleInstructions: Schema.optionalKey(TrimmedString),
  branchNamingMode: Schema.optionalKey(BranchNamingMode),
  branchNamePrefix: Schema.optionalKey(TrimmedString),
  branchNameInstructions: Schema.optionalKey(TrimmedString),
  removeAgentCreditsOnMerge: Schema.optionalKey(Schema.Boolean),
  sourceControlWritingStyle: Schema.optionalKey(
    Schema.Struct({
      mode: Schema.optionalKey(SourceControlWritingStyleMode),
      customInstructions: Schema.optionalKey(TrimmedString),
      followChangeRequestTemplates: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  sourceControlWriterModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  reviewGuidesEnabled: Schema.optionalKey(Schema.Boolean),
  reviewGuideModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  reviewGuideInstructions: Schema.optionalKey(TrimmedString),
  pullRequestMergeMethod: Schema.optionalKey(Schema.NullOr(PullRequestMergeMethod)),
  observability: Schema.optionalKey(
    Schema.Struct({
      otlpTracesUrl: Schema.optionalKey(TrimmedString),
      otlpMetricsUrl: Schema.optionalKey(TrimmedString),
      otlpLogsUrl: Schema.optionalKey(TrimmedString),
    }),
  ),
  /** Merges per host, replacing patched fields whole; redaction markers retain secrets, empty secrets remove them. A non-empty token map keeps the saved tokens of hosts it omits; an empty map clears them all. */
  sourceControlHosts: Schema.optionalKey(Schema.Record(Schema.String, SourceControlHostSettings)),
  offeredSourceControlProviders: Schema.optionalKey(Schema.Record(Schema.String, Schema.Boolean)),
  // Replace whole maps to avoid half-merged driver configs.
  providerInstances: Schema.optionalKey(Schema.Record(ProviderInstanceId, ProviderInstanceConfig)),
  // Merge per source to avoid racing other edits; null removes an entry.
  usageLimitSources: Schema.optionalKey(
    Schema.Record(UsageLimitSourceId, Schema.NullOr(UsageLimitSourceConfig)),
  ),
  // Merge per entry like usageLimitSources; null removes an entry.
  textGenerators: Schema.optionalKey(
    Schema.Record(ProviderInstanceId, Schema.NullOr(TextGeneratorConfig)),
  ),
  secretProviders: Schema.optionalKey(
    Schema.Record(SecretProviderId, Schema.NullOr(SecretProviderConfigWrite)),
  ),

  usagePriceOverrides: Schema.optionalKey(
    Schema.Record(TrimmedNonEmptyString, Schema.NullOr(UsageModelPriceOverride)),
  ),

  usageModelAliases: Schema.optionalKey(
    Schema.Record(TrimmedNonEmptyString, Schema.NullOr(TrimmedNonEmptyString)),
  ),
  outsideWorkspaceEditGrants: Schema.optionalKey(Schema.Array(OutsideWorkspaceEditGrant)),
  loadWatchers: Schema.optionalKey(LoadWatchers),
  /**
   * Each entry replaces one server; `null` removes it. A sensitive variable
   * sent back with `valueRedacted` and no value keeps its stored secret.
   */
  mcpServers: Schema.optionalKey(Schema.Record(McpServerName, Schema.NullOr(McpServerConfig))),
  disabledSkills: Schema.optionalKey(DisabledSkills),
  withheldProviderInstances: Schema.optionalKey(Schema.Array(ProviderInstanceId)),
  wingTools: Schema.optionalKey(WingToolsSettingsPatch),
});
export type ServerSettingsPatch = typeof ServerSettingsPatch.Type;

/** Services set these after validating them, so clients cannot patch them directly. */
export const ClientServerSettingsPatch = ServerSettingsPatch.mapFields(
  Struct.omit([
    "defaultTheme",
    "defaultThemeSetAt",
    "defaultAppearance",
    "defaultAppearanceSetAt",
    "outsideWorkspaceEditGrants",
  ]),
);

export function requiredScopesForServerSettingsPatch(
  patch: ServerSettingsPatch,
  current?: Pick<ServerSettings, "projectSettingsOverrides">,
): ReadonlyArray<AuthEnvironmentScope> {
  let changesProviders = false;
  let changesSettings = false;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (
      key === "providers" ||
      key === "providerInstances" ||
      key === "usageLimitSources" ||
      key === "textGenerators" ||
      key === "secretProviders" ||
      key === "mcpServers"
    ) {
      changesProviders = true;
    } else {
      changesSettings = true;
    }
  }
  // Removing a secret provider also clears the settings fields that read from it.
  if (Object.values(patch.secretProviders ?? {}).some((entry) => entry === null)) {
    changesSettings = true;
  }
  // So does a project entry that carries its own server. Switching an
  // inherited server off or on for a project is an ordinary setting.
  if (
    Object.entries(patch.projectSettingsOverrides ?? {}).some(([projectId, entry]) => {
      const previous = current?.projectSettingsOverrides[projectId as ProjectId]?.mcpServers ?? {};
      if (
        (entry === null || entry.mcpServers !== undefined) &&
        Object.entries(previous).some(
          ([name, server]) =>
            server.transport !== undefined && entry?.mcpServers?.[name]?.transport === undefined,
        )
      )
        return true;
      return Object.entries(entry?.mcpServers ?? {}).some(([name, server]) => {
        if (server.transport === undefined) return false;
        const stored =
          current?.projectSettingsOverrides[projectId as ProjectId]?.mcpServers?.[name]?.transport;
        const comparable = (transport: typeof stored, storedValue = false) =>
          transport === undefined
            ? undefined
            : {
                ...transport,
                ...(transport.type === "stdio"
                  ? {
                      env: transport.env.map((variable) => ({
                        ...variable,
                        value: storedValue && variable.sensitive ? "" : variable.value,
                      })),
                    }
                  : {
                      headers: transport.headers.map((variable) => ({
                        ...variable,
                        value: storedValue && variable.sensitive ? "" : variable.value,
                      })),
                    }),
              };
        return (
          stored === undefined ||
          JSON.stringify(comparable(stored, true)) !== JSON.stringify(comparable(server.transport))
        );
      });
    })
  ) {
    changesProviders = true;
  }
  return [
    ...(changesSettings || !changesProviders ? [AuthSettingsWriteScope] : []),
    ...(changesProviders ? [AuthProvidersManageScope] : []),
    // Tailnet pairing decides who may pair, and tailcat who may reach the server, so both need the
    // authority that creates pairing links.
    ...(patch.tailnetConnect !== undefined ||
    patch.tailcatEnabled !== undefined ||
    patch.tailcatKeyGeneration !== undefined
      ? [AuthAccessWriteScope]
      : []),
  ];
}

/** Editing project defaults requires the same authority as editing them in Settings. */
export function requiredScopesForProjectMutation(
  mutation: ProjectMutation,
): ReadonlyArray<AuthEnvironmentScope> {
  const changesDefaults =
    mutation.type === "project.create"
      ? projectCreateHasDefaults(mutation)
      : mutation.type === "project.update" &&
        (mutation.defaultModelSelection !== undefined ||
          mutation.scripts !== undefined ||
          mutation.defaultThreadEnvMode !== undefined ||
          mutation.autoPull !== undefined);
  return changesDefaults
    ? [AuthOrchestrationOperateScope, AuthSettingsWriteScope]
    : [AuthOrchestrationOperateScope];
}

export const ClientSettingsPatch = Schema.Struct({
  notificationMode: Schema.optionalKey(NotificationMode),
  inAppNotificationsEnabled: Schema.optionalKey(Schema.Boolean),
  showNextEvent: Schema.optionalKey(Schema.Boolean),
  remindMeetingStart: Schema.optionalKey(Schema.Boolean),
  silencedMeetings: Schema.optionalKey(Schema.Array(Schema.String)),
  threadGlyphAlertsEnabled: Schema.optionalKey(Schema.Boolean),
  cacheFightEnabled: Schema.optionalKey(Schema.Boolean),
  diffColorScheme: Schema.optionalKey(DiffColorScheme),
  chatWidth: Schema.optionalKey(ChatWidth),
  effortDisplay: Schema.optionalKey(EffortDisplay),
  loadBalancingEnabled: Schema.optionalKey(Schema.Boolean),
  loadBalancingWeights: Schema.optionalKey(LoadBalancingWeights),
  appearanceContrast: Schema.optionalKey(AppearanceContrast),
  panelAnimationDurationMs: Schema.optionalKey(PanelAnimationDurationMs),
  browserDefaultViewport: Schema.optionalKey(PreviewViewportSetting),
  browserDefaultZoomFactor: Schema.optionalKey(PreviewZoomFactor),
  browserDefaultAppearance: Schema.optionalKey(PreviewAppearancePreference),
  browserRecordingFrameRate: Schema.optionalKey(BrowserRecordingFrameRate),
  browserRecordingShowKeyPresses: Schema.optionalKey(Schema.Boolean),
  browserRecordingShowMousePresses: Schema.optionalKey(Schema.Boolean),
  browserLinkTarget: Schema.optionalKey(BrowserLinkTarget),
  linkTileDestination: Schema.optionalKey(LinkTileDestination),
  browserSearchEngine: Schema.optionalKey(BrowserSearchEngine),
  browserCustomSearchUrl: Schema.optionalKey(BrowserCustomSearchUrl),
  browserAutoShowFloatingPreview: Schema.optionalKey(Schema.Boolean),
  browserProfiles: Schema.optionalKey(Schema.Array(BrowserProfile)),
  browserDefaultProfileId: Schema.optionalKey(BrowserProfileId),
  confirmQuit: Schema.optionalKey(QuitConfirmationMode),
  confirmThreadArchive: Schema.optionalKey(Schema.Boolean),
  confirmThreadDelete: Schema.optionalKey(Schema.Boolean),
  confirmThreadUnpin: Schema.optionalKey(Schema.Boolean),
  diffFilesCollapsed: Schema.optionalKey(Schema.Boolean),
  diffIgnoreWhitespace: Schema.optionalKey(Schema.Boolean),
  diffLayout: Schema.optionalKey(DiffLayout),
  environmentIdentificationMode: Schema.optionalKey(EnvironmentIdentificationMode),
  environmentAccents: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  threadLabelColors: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  glassOpacity: Schema.optionalKey(GlassOpacity),
  onboardingCompletedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  preferredEnvironmentId: Schema.optionalKey(Schema.NullOr(EnvironmentId)),
  defaultProject: Schema.optionalKey(Schema.NullOr(ScopedProjectRef)),
  fontSizeInterface: Schema.optionalKey(InterfaceFontSize),
  fontSizePrompt: Schema.optionalKey(PromptFontSize),
  fontSizeCode: Schema.optionalKey(CodeFontSize),
  fontSizeTerminal: Schema.optionalKey(TerminalFontSize),
  fontFamilyCode: Schema.optionalKey(FontFamilyPreference),
  fontFamilyComposer: Schema.optionalKey(FontFamilyPreference),
  fontFamilySans: Schema.optionalKey(FontFamilyPreference),
  fontFamilyTerminal: Schema.optionalKey(FontFamilyPreference),
  fontSmoothing: Schema.optionalKey(Schema.Boolean),
  favorites: Schema.optionalKey(ModelFavorites),
  providerModelPreferences: Schema.optionalKey(ProviderModelPreferences),
  pullRequestMergeMethodOverrides: Schema.optionalKey(
    Schema.Record(TrimmedNonEmptyString, PullRequestMergeMethod),
  ),
  pullRequestLinksOpenInApp: Schema.optionalKey(Schema.Boolean),
  linkHostsOpenedDirectly: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  composerRichTextEnabled: Schema.optionalKey(Schema.Boolean),
  sendShortcut: Schema.optionalKey(Schema.Literals(["enter", "mod-enter-multiline", "mod-enter"])),
  followUpBehavior: Schema.optionalKey(FollowUpBehavior),
  followUpBehaviorByProvider: Schema.optionalKey(FollowUpBehaviorByProvider),
  proactivePanelsEnabled: Schema.optionalKey(Schema.Boolean),
  showSkillsInSlashMenu: Schema.optionalKey(Schema.Boolean),
  boringSidebarEnabled: Schema.optionalKey(Schema.Boolean),
  boringSidebarMultilineRows: Schema.optionalKey(Schema.Boolean),
  toolCallVisibility: Schema.optionalKey(ToolCallVisibility),
  screenReaderAnnouncements: Schema.optionalKey(ScreenReaderAnnouncements),
  screenReaderWindowTitle: Schema.optionalKey(Schema.Boolean),
  forkHistoryPolicy: Schema.optionalKey(OrchestrationV2ForkHistoryPolicy),
  threadDetailsUsageEnabled: Schema.optionalKey(Schema.Boolean),
  threadDetailsItems: Schema.optionalKey(Schema.Record(Schema.String, Schema.Boolean)),
  initiativesEnabled: Schema.optionalKey(Schema.Boolean),
  sidebarList: Schema.optional(SidebarList),
  sidebarSavedViews: Schema.optional(SidebarSavedViews),
  sidebarThreadOrder: Schema.optional(SidebarIds),
  sidebarArcOrder: Schema.optional(SidebarIds),
  sidebarClosedArcs: Schema.optional(SidebarIds),
  sidebarArcHomes: Schema.optional(SidebarArcHomes),
  sidebarThreadTitleWrap: Schema.optionalKey(Schema.Boolean),
  sidebarThreadDenseRows: Schema.optionalKey(Schema.Boolean),
  sidebarThreadSmallText: Schema.optionalKey(Schema.Boolean),
  sidebarThreadHideLabels: Schema.optionalKey(Schema.Boolean),
  sidebarRowDetailsLine: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  sidebarRowItems: Schema.optionalKey(SidebarRowItems),
  sidebarRowItemOrder: Schema.optionalKey(Schema.Array(Schema.String)),
  sidebarProjectGroupingMode: Schema.optionalKey(SidebarProjectGroupingMode),
  sidebarProjectGroupingOverrides: Schema.optionalKey(
    Schema.Record(TrimmedNonEmptyString, SidebarProjectGroupingMode),
  ),
  sidebarProjectSortOrder: Schema.optionalKey(SidebarProjectSortOrder),
  sidebarThreadSortOrder: Schema.optionalKey(SidebarThreadSortOrder),
  timestampFormat: Schema.optionalKey(TimestampFormat),
  voiceMicrophone: Schema.optionalKey(Schema.String),
  voiceMicrophones: Schema.optionalKey(Schema.Array(VoiceMicrophoneEntry)),
  voiceShortcutMode: Schema.optionalKey(VoiceShortcutMode),
  speechLanguage: Schema.optionalKey(SpeechLanguage),
  speechTranslateToEnglish: Schema.optionalKey(Schema.Boolean),
  speechCustomWords: Schema.optionalKey(SpeechCustomWords),
  speechSilenceFiltering: Schema.optionalKey(Schema.Boolean),
  speechRemoveFillerWords: Schema.optionalKey(Schema.Boolean),
  speechPostProcessingPrompt: Schema.optionalKey(SpeechPostProcessingPromptSettings),
  speechCorrectionWord: Schema.optionalKey(SpeechCorrectionCue),
  language: Schema.optionalKey(Schema.String),
  snapShotEnabled: Schema.optionalKey(Schema.Boolean),
  snapShotIncludeAccessibility: Schema.optionalKey(Schema.Boolean),
  snapShotShortcut: Schema.optionalKey(SnapShotShortcut),
  snapShotPlaySound: Schema.optionalKey(Schema.Boolean),
  snapShotSound: Schema.optionalKey(SnapShotSound),
  snapShotFlash: Schema.optionalKey(Schema.Boolean),
  snapShotAnimations: Schema.optionalKey(Schema.Boolean),
  wordWrap: Schema.optionalKey(Schema.Boolean),
  mathRenderingEnabled: Schema.optionalKey(Schema.Boolean),
});
export type ClientSettingsPatch = typeof ClientSettingsPatch.Type;
