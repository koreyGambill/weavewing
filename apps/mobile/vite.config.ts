import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import { defineConfig, normalizePath } from "vite-plus";
import "vite-plus/test/config";

const reactTests = [
  "src/features/archive/ArchivedThreadsScreen.test.tsx",
  "src/features/home/SettingsProblemEntry.test.tsx",
  "src/features/home/useFilterCountAnnouncement.test.tsx",
  "src/features/threads/ThreadActionSheet.test.tsx",
  "src/features/threads/git/GitBranchesSheet.test.tsx",
  "src/features/threads/new-task-flow-provider.test.tsx",
  "src/features/layout/workspace/workspace-tabs-state.test.ts",
  "src/state/environments.test.tsx",
  "src/state/use-thread-pr.demand.test.tsx",
  "src/state/thread-questions.test.tsx",
  "src/features/threads/requestedThreadAsk.test.tsx",
  "src/features/threads/useFullAccessNotice.test.tsx",
  "src/state/thread-lineage.test.tsx",
  "src/features/threads/git/GitBranchesSheet.occupancy.test.tsx",
  "src/features/files/useFileTreeEntries.test.tsx",
  "src/features/files/thread-file-navigator-pane.test.tsx",
  "src/features/files/source-file-document.test.ts",
  "src/features/projects/AddProjectScreen.test.ts",
  "src/lib/useMediaVideoPlayback.test.tsx",
  "src/lib/phoneTimings.test.tsx",
  "src/features/pull-requests/usePullRequestEnvironmentFallback.test.tsx",
  "src/lib/filePreview.test.ts",
  "src/features/threads/thread-inspector-navigation.test.tsx",
  "src/features/diffs/nativeReviewDiffSurface.test.tsx",
  "src/features/pull-requests/usePullRequestDiff.test.tsx",
  "src/components/ProjectFavicon.test.tsx",
  "src/components/ui/RowPressable.test.tsx",
  "src/components/ComposerContextSheet.test.tsx",
  "src/components/ui/Dialog.android.test.tsx",
  "src/features/pull-requests/usePullRequestList.test.tsx",
  "src/components/ui/AppBar.android.test.tsx",
  "src/features/files/ZipArchiveView.test.tsx",
  "src/features/files/WorkspaceFileWebPreview.test.tsx",
  "src/features/pull-requests/guide/useReviewGuide.test.tsx",
  "src/features/settings/SettingsServerControlsRouteScreen.test.tsx",
  "src/features/settings/settings-environment-filter.test.tsx",
  "src/features/settings/components/ThreadTitleInstructionsSettings.test.tsx",
  "src/features/settings/EnvironmentClientsSection.test.tsx",
  "src/features/settings/SettingsScheduledTasksRouteScreen.test.tsx",
  "src/features/settings/components/ScheduledTaskHistorySheet.test.tsx",
  "src/features/settings/components/ScheduledTaskWebhookDeliveriesSheet.test.tsx",
  "src/features/settings/components/BranchNamingSettings.test.tsx",
  "src/features/settings/components/SettingsDragHandle.test.tsx",
  "src/features/feed/feedRendering.test.tsx",
  "src/features/feed/feedPage.test.tsx",
  "src/native/EnrichedMarkdownText.test.tsx",
  "src/native/EnrichedMarkdownText.untrusted.test.tsx",
  "src/features/threads/ThreadMarkdownImage.test.tsx",
  "src/features/threads/ComposerContextMeter.test.tsx",
  "src/features/threads/chatFormField.test.tsx",
  "src/features/threads/ComposerLocationControl.test.tsx",
  "src/features/threads/ThreadFollowUps.test.tsx",
  "src/features/threads/ThreadFindBar.test.tsx",
  "src/features/threads/useMessageJumpHistory.test.tsx",
  "src/features/threads/useQuestionJump.test.tsx",
  "src/lib/steady.test.tsx",
  "src/features/layout/workspace/ChatEdgeSwipe.ios.test.tsx",
  "src/features/threads/useSidebarThreadGrouping.test.tsx",
  "src/features/threads/useGroupedThreadFeed.test.tsx",
  "src/features/threads/use-worktree-setup.test.tsx",
  "src/features/threads/WorkLogFailureRow.test.tsx",
  "src/features/layout/workspace/useNativeSearchRestore.test.tsx",
  "src/features/threads/tasks/ThreadTaskCard.test.tsx",
  "src/features/threads/useThreadHistoryPrefetch.test.tsx",
  "src/features/threads/usePreviousPromptNavigation.test.tsx",
  "src/features/threads/previous-prompt-control.test.tsx",
  "src/features/threads/ThreadNoteSheet.test.tsx",
  "src/features/threads/checklist/ThreadChecklistSheet.test.tsx",
  "src/state/thread-checklist.test.tsx",
  "src/features/threads/ThreadToolsControl.test.tsx",
  "src/features/threads/ThreadAutomationsSheet.test.tsx",
  "src/features/threads/RestartHoldNotice.test.tsx",
  "src/features/threads/SetAsideEditRow.test.tsx",
  "src/features/threads/ThreadWakesRow.test.tsx",
  "src/features/threads/decisions/DecisionCard.test.tsx",
  "src/features/threads/waiting/FlagCard.test.tsx",
  "src/features/threads/waiting/ThreadWaitingStrip.test.tsx",
  "src/features/threads/instructions/ThreadInstructions.test.tsx",
  "src/features/threads/instructions/OverrideReceipts.test.tsx",
  "src/features/threads/instructions/AddOverrideCard.test.tsx",
  "src/features/threads/ThreadDetailsSheet.test.tsx",
  "src/features/threads/waiting/WaitingThreadsSheet.test.tsx",
  "src/features/threads/waiting/MobileGoalsContent.test.tsx",
  "src/features/threads/waiting/TrackedAnswerCard.test.tsx",
  "src/features/threads/waiting/ArtifactHtmlView.test.tsx",
  "src/features/threads/waiting/AnswerArtifact.test.tsx",
  "src/features/threads/waiting/ArtifactAnswerEditor.test.tsx",
  "src/features/threads/thread-index/ThreadIndexSheet.test.tsx",
  "src/features/threads/lineage/ThreadLineageSheet.test.tsx",
  "src/features/threads/timeline/ThreadTimelineSheet.test.tsx",
  "src/features/threads/inspect/ThreadInspectSheet.test.tsx",
  "src/features/threads/questions/DesignGroupCard.test.tsx",
  "src/features/threads/questions/ThreadQuestionCard.test.tsx",
  "src/features/threads/questions/VisualQuestionOptions.test.tsx",
  "src/features/threads/questions/ThreadQuestionChatRows.test.tsx",
  "src/features/threads/questions/QuestionDismissedRow.test.tsx",
  "src/features/threads/questions/ThreadQuestionQueue.test.tsx",
  "src/features/threads/questions/ThreadQuestionsSheet.test.tsx",
  "src/features/threads/questions/questionEntryPoints.test.tsx",
  "src/features/threads/RemoteMediaGate.test.tsx",
  "src/components/ui/FilePreviewSession.test.tsx",
  "src/features/threads/UsageLimitRecoveryCard.test.tsx",
  "src/features/threads/PendingUserInputCard.test.tsx",
  "src/features/threads/PendingApprovalCard.test.tsx",
  "src/features/threads/ApprovalCardScroll.test.tsx",
  "src/features/threads/InlineSideChat.test.tsx",
  "src/features/threads/questions/VisualGridOptions.test.tsx",
  "src/features/threads/ThreadSideChatsRow.test.tsx",
  "src/features/threads/questions/useFocusedQuestionsRefresh.test.tsx",
  "src/features/threads/NewTaskDraftRouteScreen.test.tsx",
  "src/features/threads/DraftThreadHeader.test.tsx",
  "src/native/NativeHeaderToolbar.test.tsx",
  "src/components/ComposerEditor.ios.test.tsx",
  "src/native/V5StackHeader.ios.test.tsx",
  "src/native/createV5StackNavigator.ios.test.tsx",
  "src/native/useRetryingImageSource.test.tsx",
  "src/state/queries.debounce.test.tsx",
  "src/state/use-selected-thread-git-state.test.tsx",
  "src/features/terminal/useTerminalExitNavigation.test.tsx",
  "src/features/threads/use-thread-list-now.test.tsx",
  "src/features/threads/use-composer-command-menu.select.test.tsx",
  "src/features/threads/useThreadListV2.test.tsx",
  "src/features/home/home-list-options.test.tsx",
  "src/features/home/home-route-visibility.test.tsx",
  "src/features/layout/workspace/useSearchScrollRestoration.test.tsx",
  "src/features/connection/useRetryEnvironment.test.tsx",
  "src/features/connection/ConnectionsNewRouteScreen.test.tsx",
  "src/features/connection/EnvironmentConnectionNotice.test.tsx",
  "src/features/connection/LinkedEnvironmentsSection.test.tsx",
  "src/features/devices/device-stream.browser.test.ts",
  "src/features/keyboard/keyboardControllerState.test.tsx",
];

const sourceRoot = `${normalizePath(NodeURL.fileURLToPath(new URL("./src", import.meta.url)))}/`;
const require = NodeModule.createRequire(import.meta.url);
const babel: {
  transformAsync: (
    code: string,
    options: Record<string, unknown>,
  ) => Promise<{ code?: string | null; map?: object | null } | null>;
} = require("@babel/core");
const babelConfig = require("./babel.config.js")({ cache: () => {} });
const testPlatform = process.env.WEAVE_MOBILE_TEST_PLATFORM === "android" ? "android" : "ios";

export default defineConfig({
  test: {
    hookTimeout: 60_000,
    testTimeout: 60_000,
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["**/*.test.{ts,tsx,mjs}"],
          exclude: ["**/node_modules/**", ".generated/**", "android/**", "ios/**", ...reactTests],
          setupFiles: [
            "../../packages/shared/src/testing/realDataGuard.ts",
            "../../packages/shared/src/testing/longTempDir.ts",
            "../../packages/shared/src/testing/providerEnv.ts",
          ],
        },
      },
      {
        extends: true,
        plugins: [
          {
            name: `mobile-release-react-compiler-${testPlatform}`,
            enforce: "pre",
            async transform(code, id) {
              if (
                !normalizePath(id).startsWith(sourceRoot) ||
                !/\.tsx?$/.test(id) ||
                /\.test\.tsx?$/.test(id)
              ) {
                return;
              }
              const result = await babel.transformAsync(code, {
                ...babelConfig,
                presets: babelConfig.presets.map(([name, options]: [string, object]) => [
                  require.resolve(name),
                  // Vite runs in Node; inline Babel helpers instead of Metro runtime imports.
                  { ...options, enableBabelRuntime: false },
                ]),
                filename: id,
                babelrc: false,
                configFile: false,
                sourceMaps: true,
                caller: {
                  name: "metro",
                  bundler: "metro",
                  platform: testPlatform,
                  isDev: false,
                  isServer: false,
                  isNodeModule: false,
                  supportsStaticESM: true,
                  supportsReactCompiler: true,
                },
              });
              if (result?.code) return { code: result.code, map: result.map };
            },
          },
        ],
        test: {
          name: "react",
          include: reactTests,
          // Native components mock React Native and render through react-dom in these tests.
          environment: "jsdom",
          setupFiles: [
            "../../packages/shared/src/testing/realDataGuard.ts",
            "../../packages/shared/src/testing/providerEnv.ts",
          ],
        },
      },
    ],
  },
});
