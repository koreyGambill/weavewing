import type { ClientSettings, ServerSettings, ServerSettingsPatch } from "./settings.ts";

/**
 * Whose each server setting is. `profile`: every profile has its own value. `computer`: one value
 * for the whole computer. `retired`: kept only for old files and older versions. A new setting doesn't
 * compile until it is listed. Choose `profile` unless two values can't exist side by side, or one
 * profile's value would break another's work.
 */
const SERVER_SETTING_HOMES = {
  favorites: "profile",
  providerModelPreferences: "profile",
  // One profile's rule would delete another profile's worktrees.
  worktreeCleanup: "computer",
  storageCleanup: "computer",
  worktreeProvider: "computer",
  worktreesDirectory: "computer",
  feedName: "profile",
  fastWorktreeCheckout: "computer",
  outsideWorkspaceEditGrants: "profile",
  loadWatchers: "profile",
  previousWorktreesDirectories: "computer",
  responseStreamingMode: "profile",
  enableProviderUpdateChecks: "computer",
  autoLoadRemoteMedia: "profile",
  continueThreadsAfterServerUpdate: "computer",
  keepAwakeWhileAgentsWork: "computer",
  recordPhoneTimings: "computer",
  enableAgentBrowserAccess: "profile",
  cloudSpeechCredentials: "computer",
  speechModelId: "computer",
  speechAcceleration: "computer",
  speechModelUnloadTimeout: "computer",
  speechProjectCustomWords: "profile",
  tileLayouts: "profile",
  defaultTileLayoutId: "profile",
  speechPostProcessingModelSelection: "profile",
  projectAgentBrowserAccessOverrides: "retired",
  defaultAutoPull: "profile",
  defaultProjectScripts: "profile",
  projectScriptOverrides: "retired",
  projectAutoPullOverrides: "retired",
  defaultModelSelection: "profile",
  fallbackModelSelection: "profile",
  defaultRuntimeMode: "profile",
  fullAccessExplained: "profile",
  // A project's own settings win in every profile.
  projectSettingsOverrides: "computer",
  projectSettingsFolded: "computer",
  claudeBuiltinToolsFolded: "computer",
  enableAgentDeviceAccess: "profile",
  enableDeviceSupport: "computer",
  deviceOnboardingCompleted: "computer",
  deviceHosts: "computer",
  easDeviceHosts: "computer",
  simlockDeviceHosts: "computer",
  simlockDeviceHostsEnabled: "computer",
  sidebarAutoSettleAfterDays: "profile",
  compactIdleThreads: "retired",
  idleCompaction: "profile",
  snoozeLimitedThreads: "profile",
  autoResumeLimitedThreads: "profile",
  snoozePresets: "profile",
  hiddenThreadTags: "profile",
  hideTaggedThreads: "profile",
  linkedEnvironmentsEnabled: "computer",
  waitingCardsEnabled: "profile",
  disabledGuideTopics: "profile",
  promptSectionEdits: "profile",
  tailnetConnect: "computer",
  tailcatEnabled: "computer",
  tailcatKeyGeneration: "computer",
  promptSuggestionsEnabled: "profile",
  goalPlansEnabled: "profile",
  gitStarter: "computer",
  sidebarAutoSettleKeepPullRequests: "profile",
  sidebarAutoSettleOnMerge: "profile",
  settleKeepsTerminals: "computer",
  backgroundActivity: "computer",
  automaticGitFetchInterval: "computer",
  providerHealthRefreshInterval: "computer",
  backgroundActivityProfile: "computer",
  defaultTheme: "profile",
  // Goes with defaultTheme, whose repeated sets it tells apart.
  defaultThemeSetAt: "profile",
  defaultAppearance: "profile",
  // Goes with defaultAppearance.
  defaultAppearanceSetAt: "profile",
  environmentIcon: "computer",
  defaultThreadEnvMode: "profile",
  newWorktreesStartFromOrigin: "profile",
  worktreeSubmodules: "profile",
  scratchStartDirectory: "computer",
  addProjectBaseDirectory: "computer",
  designDocumentsDirectory: "computer",
  ghqCloneLayout: "computer",
  incomingCardSummaries: "profile",
  commentChecks: "profile",
  commentAnswerPoolSize: "computer",
  commentRebuildAfter: "profile",
  briefRefreshThresholdPercent: "profile",
  chatReplayTokens: "profile",
  chatReplayPriority: "profile",
  textGenerationModelSelection: "profile",
  textGenerationFollowsThread: "profile",
  threadTitleInstructions: "profile",
  branchNamingMode: "profile",
  branchNamePrefix: "profile",
  branchNameInstructions: "profile",
  removeAgentCreditsOnMerge: "profile",
  sourceControlWritingStyle: "profile",
  sourceControlWriterModelSelection: "profile",
  reviewGuidesEnabled: "profile",
  reviewGuideModelSelection: "profile",
  reviewGuideInstructions: "profile",
  pullRequestMergeMethod: "profile",
  // The sign-ins lie on the computer. Which of them a profile offers will be a setting of its own.
  providerInstances: "computer",
  compactionConnectionGenerations: "computer",
  observability: "computer",
  sourceControlHosts: "computer",
  offeredSourceControlProviders: "profile",
  usageLimitSources: "computer",
  textGenerators: "computer",
  secretProviders: "computer",
  usagePriceOverrides: "computer",
  usageModelAliases: "computer",
  usageModelFilter: "profile",
  // One list for the computer. Which of its servers a profile offers will be a setting of its own.
  mcpServers: "computer",
  disabledSkills: "profile",
  appSettingsStart: "profile",
  withheldProviderInstances: "profile",
  wingTools: "computer",
} as const satisfies Record<keyof ServerSettings, "profile" | "computer" | "retired">;

/** Whose each app setting is. `device`: one value for every profile on this device. */
const CLIENT_SETTING_HOMES = {
  notificationMode: "profile",
  inAppNotificationsEnabled: "profile",
  showNextEvent: "device",
  remindMeetingStart: "device",
  silencedMeetings: "device",
  threadGlyphAlertsEnabled: "profile",
  cacheFightEnabled: "profile",
  diffColorScheme: "profile",
  chatWidth: "profile",
  effortDisplay: "profile",
  loadBalancingEnabled: "device",
  loadBalancingWeights: "device",
  appearanceContrast: "profile",
  panelAnimationDurationMs: "profile",
  browserDefaultViewport: "profile",
  browserDefaultZoomFactor: "profile",
  browserDefaultAppearance: "profile",
  browserRecordingFrameRate: "profile",
  browserRecordingShowKeyPresses: "profile",
  browserRecordingShowMousePresses: "profile",
  browserLinkTarget: "profile",
  linkTileDestination: "profile",
  browserSearchEngine: "profile",
  browserCustomSearchUrl: "profile",
  browserAutoShowFloatingPreview: "profile",
  browserProfiles: "device",
  // An agent's tab takes the one of whichever window reported last, so it can't differ by profile yet.
  browserDefaultProfileId: "device",
  confirmQuit: "device",
  confirmThreadArchive: "profile",
  confirmThreadDelete: "profile",
  confirmThreadUnpin: "profile",
  diffFilesCollapsed: "profile",
  diffIgnoreWhitespace: "profile",
  diffLayout: "profile",
  environmentIdentificationMode: "device",
  environmentAccents: "device",
  threadLabelColors: "profile",
  glassOpacity: "device",
  fontSizeInterface: "profile",
  fontSizePrompt: "profile",
  fontSizeCode: "profile",
  fontSizeTerminal: "profile",
  fontFamilyCode: "profile",
  fontFamilyComposer: "profile",
  fontFamilySans: "profile",
  fontFamilyTerminal: "profile",
  fontSmoothing: "device",
  onboardingCompletedAt: "device",
  preferredEnvironmentId: "device",
  defaultProject: "profile",
  favorites: "retired",
  providerModelPreferences: "retired",
  pullRequestMergeMethodOverrides: "profile",
  pullRequestLinksOpenInApp: "profile",
  linkHostsOpenedDirectly: "profile",
  composerRichTextEnabled: "profile",
  sendShortcut: "profile",
  followUpBehavior: "profile",
  followUpBehaviorByProvider: "profile",
  proactivePanelsEnabled: "profile",
  showSkillsInSlashMenu: "profile",
  boringSidebarEnabled: "profile",
  boringSidebarMultilineRows: "profile",
  toolCallVisibility: "profile",
  screenReaderAnnouncements: "device",
  screenReaderWindowTitle: "device",
  forkHistoryPolicy: "profile",
  threadDetailsUsageEnabled: "retired",
  threadDetailsItems: "profile",
  initiativesEnabled: "profile",
  sidebarList: "profile",
  sidebarSavedViews: "profile",
  sidebarSavedFilters: "profile",
  // These four hold ids of threads and arcs, each of which belongs to one profile.
  sidebarThreadOrder: "device",
  sidebarArcOrder: "device",
  sidebarClosedArcs: "device",
  sidebarArcHomes: "device",
  sidebarThreadTitleWrap: "profile",
  sidebarThreadDenseRows: "profile",
  sidebarThreadSmallText: "profile",
  sidebarThreadHideLabels: "profile",
  sidebarRowDetailsLine: "profile",
  sidebarRowItems: "profile",
  sidebarRowItemOrder: "profile",
  sidebarProjectGroupingMode: "profile",
  sidebarProjectGroupingOverrides: "profile",
  sidebarProjectSortOrder: "profile",
  sidebarThreadSortOrder: "profile",
  timestampFormat: "profile",
  voiceMicrophone: "retired",
  voiceMicrophones: "device",
  voiceShortcutMode: "profile",
  speechLanguage: "profile",
  speechTranslateToEnglish: "profile",
  speechCustomWords: "profile",
  speechSilenceFiltering: "profile",
  speechRemoveFillerWords: "profile",
  speechPostProcessingPrompt: "profile",
  speechCorrectionWord: "profile",
  language: "device",
  snapShotEnabled: "device",
  snapShotIncludeAccessibility: "device",
  snapShotShortcut: "device",
  snapShotPlaySound: "device",
  snapShotSound: "device",
  snapShotFlash: "device",
  snapShotAnimations: "device",
  wordWrap: "profile",
  mathRenderingEnabled: "profile",
} as const satisfies Record<keyof ClientSettings, "profile" | "device" | "retired">;

type KeysOf<Homes, Home> = {
  [Key in keyof Homes]: Homes[Key] extends Home ? Key : never;
}[keyof Homes];

export type ProfileServerSettingKey = KeysOf<typeof SERVER_SETTING_HOMES, "profile">;
export type ProfileClientSettingKey = KeysOf<typeof CLIENT_SETTING_HOMES, "profile">;

const isProfileKey = (key: string): key is ProfileServerSettingKey =>
  (SERVER_SETTING_HOMES as Readonly<Record<string, string>>)[key] === "profile";

export const PROFILE_SERVER_SETTING_KEYS = Object.keys(SERVER_SETTING_HOMES).filter(isProfileKey);

const isProfileClientKey = (key: string): key is ProfileClientSettingKey =>
  (CLIENT_SETTING_HOMES as Readonly<Record<string, string>>)[key] === "profile";

export const PROFILE_CLIENT_SETTING_KEYS =
  Object.keys(CLIENT_SETTING_HOMES).filter(isProfileClientKey);

/** Parts of a patch that change a profile's settings under another name. */
const PROFILE_PATCH_KEYS = {
  migrateModelPreferences: true,
  setModelFavorites: true,
  setModelsHidden: true,
  setProviderModelOrder: true,
  // Older apps send `idleCompaction` this way.
  compactIdleThreads: true,
} as const satisfies Record<
  Exclude<keyof ServerSettingsPatch, keyof ServerSettings> | "compactIdleThreads",
  true
>;

/** Splits a change into what is the profile's and what is the whole computer's. */
export function splitServerSettingsPatch(patch: ServerSettingsPatch): {
  readonly profile: ServerSettingsPatch;
  readonly computer: ServerSettingsPatch;
} {
  const isProfiles = (key: string) => isProfileKey(key) || key in PROFILE_PATCH_KEYS;
  const changes = Object.entries(patch).filter(([, value]) => value !== undefined);
  return {
    profile: Object.fromEntries(changes.filter(([key]) => isProfiles(key))),
    computer: Object.fromEntries(changes.filter(([key]) => !isProfiles(key))),
  };
}

/** What code may read without saying which profile it reads for. */
export type SharedServerSettings = Omit<ServerSettings, ProfileServerSettingKey>;
export type SharedClientSettings = Omit<ClientSettings, ProfileClientSettingKey>;
