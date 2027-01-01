import { useSidebarWorkspaceTabs } from "../layout/workspace/useSystemWorkspaceTabBar";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import type { ComposerTextPaste } from "../../native/WeaveComposerEditor.types";
import { useDeviceType } from "../../native/native-layout-metrics";
import { useAdaptiveWorkspaceLayout } from "../layout/AdaptiveWorkspaceLayout";
import {
  useAppearancePreferences,
  useAndroidFloatingTabs,
} from "../settings/appearance/AppearancePreferencesProvider";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import { settlePromise, squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";
import { useAtomValue } from "@effect/atom-react";
import {
  clampFileAttachmentUploadBytes,
  picturesNotAcceptedMessage,
} from "@weave/client-runtime/state/attachments";
import { pastedTextDisposition, replaceTextSelection } from "@weave/client-runtime/text-paste";
import {
  AuthOrchestrationOperateScope,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  type ChatAttachment,
  type EnvironmentId,
  type MessageId,
  type ModelSelection,
  type ScopedThreadRef,
  type ServerConfig as WeaveServerConfig,
  type UsageLimitsReport,
} from "@weave/contracts";
import {
  collectProviderUsageLimits,
  hasProviderUsageLimits,
  isUsageLimitsCommand,
} from "@weave/shared/usageLimits";
import { parseSideChatCommand } from "@weave/shared/composerTrigger";
import { StackActions, useFocusEffect, useNavigation } from "@react-navigation/native";
import type { ReactNode } from "react";
import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
  type RefObject,
} from "react";
import { I18nManager, Keyboard, Platform, View, type ViewStyle } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { composerImageGallery } from "../../lib/composerImageGallery";
import { filePreviewGallery } from "../../lib/filePreviewGallery";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import {
  composerAttachmentUploadBlockReason,
  composerAttachmentsStillUploading,
  composerAttachmentUploadsAtom,
} from "../../state/composer-attachment-uploads";
import Animated, {
  FadeIn,
  FadeOut,
  type LayoutAnimationFunction,
  ReduceMotion,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { themeColorWithAlpha } from "../../lib/mobileTheme";
import { scopedThreadKey } from "../../lib/scopedEntities";
import {
  getComposerDraftSnapshot,
  composerContextImportsAtom,
  countComposerDraftAttachmentsAfterSelection,
  setSideChatRefreshArmed,
  useComposerDraft,
  useComposerDraftSettings,
} from "../../state/use-composer-drafts";
import { pastedFileInsertion } from "../../state/use-composer-attachment-actions";
import type { ComposerDocumentAttachment } from "../../lib/composerContext";
import { useProject, useVisibleThreadShells } from "../../state/entities";
import { useMentionableEnvironments } from "../../state/environments";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { useEnvironmentScopeDenied } from "../../state/session";
import { scopeProjectRef } from "@weave/client-runtime/environment";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ComposerAttachmentButton } from "./ComposerAttachmentButton";
import { ComposerContextMeter, ContextUsageContent } from "./ComposerContextMeter";
import { ThreadToolsControl, useContextQuickLookTab } from "./ThreadToolsControl";
import {
  ComposerAttachmentStrip,
  ComposerAttachmentThumbnail,
} from "../../components/ComposerAttachmentStrip";
import { VideoPreviewModal, type VideoPreviewSource } from "../../components/ui/VideoPreviewModal";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { ComposerEditor, type ComposerEditorHandle } from "../../components/ComposerEditor";
import { fileRoutePathSegments } from "../files/filePath";
import {
  ComposerActionButton,
  ComposerInlineControl,
  ComposerToolbarRow,
  ComposerToolbarScroller,
} from "../../components/ComposerToolbar";
import { formatTokens } from "@weave/shared/usageFormat";
import { ComposerModelControl } from "../../components/ComposerModelControl";
import {
  composerStripAttachments,
  type DraftComposerFileAttachment,
} from "../../lib/composerImages";
import {
  buildModelOptions,
  isModelSelectionUnavailable,
  serverConfigForCwd,
} from "../../lib/modelOptions";
import { useComposerTextRole, type ScaledTextRole } from "../settings/appearance/useScaledTextRole";
import type { RemoteClientConnectionState } from "../../lib/connection";
import { MOBILE_TYPOGRAPHY } from "../../lib/typography";
import { Menu } from "../../components/ui/Menu";
import type { ActiveTurnComposerAction } from "@weave/client-runtime/state/composer-dispatch";
import type { ProviderFollowUpBehavior } from "../../lib/followUpBehavior";
import {
  resolveComposerSendPresentation,
  type ComposerSendPresentation,
} from "./composerSendPresentation";
import { compactEditorInsets } from "./compactEditorInsets";
import { ComposerCommandPopover } from "./ComposerCommandPopover";
import { ComposerPopoverAnchor } from "./ComposerPopoverAnchor";
import { ComposerQueuedEditAttachments } from "./ComposerQueuedEdit";
import { useComposerCommandMenu } from "./use-composer-command-menu";
import { appAtomRegistry } from "../../state/atom-registry";
import { beginThreadSubmission, threadSubmissionAtom } from "../../state/thread-submission";
import type { ComposerEnvironmentCandidate } from "@weave/client-runtime/composerThreadItems";
import { offersLinkedEnvironments } from "@weave/client-runtime/link-request";
import type { SubagentPillSegment } from "@weave/client-runtime/state/thread-subagents";
import type { ExistingThreadSettingsRouteParams } from "./ThreadSettingsSheet";
import {
  useThreadSettingsSheetPresentation,
  type NavigationWithFinishTransitioning,
} from "./use-thread-settings-sheet-presentation";
import { threadToolsProvider } from "@weave/client-runtime/thread-tools";

export const COMPOSER_COLLAPSED_CHROME = 60;
export const PHONE_COMPOSER_CHROME = COMPOSER_COLLAPSED_CHROME + 44;

const NO_MACHINES: ReadonlyArray<ComposerEnvironmentCandidate> = [];
const COLLAPSED_EDITOR_DEFAULT_INSET = 6;
// iOS puts line-height slack above glyphs. DM Sans's lowercase midline is
// descender (0.31em) + half x-height (0.504em) above the line bottom.
const LOWERCASE_MIDLINE_EM = 0.562;

function lowercaseMidline(text: ScaledTextRole): number {
  return text.lineHeight - LOWERCASE_MIDLINE_EM * text.fontSize;
}

function collapsedEditorInset(text: ScaledTextRole): number {
  const shift = lowercaseMidline(text) - lowercaseMidline(MOBILE_TYPOGRAPHY.body);
  return Math.max(0, Math.round(COLLAPSED_EDITOR_DEFAULT_INSET - shift));
}

const EXPANDED_EDITOR_INSET = 14;
// Room under the expanded editor for the toolbar row.
const EXPANDED_EDITOR_BOTTOM = 52;

function useComposerEditorLayout(
  text: ScaledTextRole,
  value: string,
  stacked: boolean,
  animate: boolean,
) {
  const [contentSize, setContentSize] = useState({ width: 0, height: 0 });
  const [compactWidth, setCompactWidth] = useState(0);
  const contentHeight = contentSize.height;
  const rowWidth = useSharedValue(0);
  const editorX = useSharedValue(0);
  const editorWidth = useSharedValue(0);
  const inset =
    Platform.OS === "android" ? COLLAPSED_EDITOR_DEFAULT_INSET : collapsedEditorInset(text);
  const minimum = Math.max(INLINE_EDITOR_HEIGHT, Math.ceil(text.lineHeight) + 2 * inset);
  const height = Math.max(
    minimum,
    Math.min(text.lineHeight * 4 + 2 * inset, contentHeight + 2 * inset),
  );
  // A line that fits the expanded editor may still overflow its compact slot.
  // Compare its measured width too so widening cannot trigger a collapse loop.
  const isExpanded =
    !stacked &&
    value.length > 0 &&
    (contentHeight > text.lineHeight * 1.5 ||
      (compactWidth > 0 && contentSize.width > compactWidth));
  const compactRowHeight = Math.max(44, minimum);
  const compactBottom = (compactRowHeight - minimum) / 2;
  const isRTL = I18nManager.isRTL;
  const expandedRowHeight = height + EXPANDED_EDITOR_BOTTOM;
  const expansion = useDerivedValue(() => {
    const target = isExpanded ? 1 : 0;
    return animate
      ? withTiming(target, {
          duration: COMPOSER_TRANSITION_DURATION_MS,
          reduceMotion: ReduceMotion.System,
        })
      : target;
  });
  const editorStyle = useAnimatedStyle(() => {
    if (stacked) {
      return {
        position: "relative",
        overflow: "hidden",
        opacity: 1,
        height: Math.max(compactRowHeight, height),
        marginHorizontal: EXPANDED_EDITOR_INSET,
        top: undefined,
        left: undefined,
        right: undefined,
      };
    }
    const compactInsets = compactEditorInsets({
      slotX: editorX.value,
      slotWidth: editorWidth.value,
      rowWidth: rowWidth.value,
      isRTL,
    });
    const progress = expansion.value;
    // Hanging from the row top lets the text ride the growing edge and ignore the stale
    // height measured while it still wrapped in the compact slot. Layout props only:
    // Reanimated applies transforms frames ahead of layout, which tore the text from its frame.
    return {
      position: "absolute",
      overflow: "hidden",
      marginHorizontal: 0,
      // The compact slot is unknown until its first layout, so the editor would draw over the + button.
      opacity: isExpanded || editorWidth.value > 0 ? 1 : 0,
      height,
      top: compactBottom * (1 - progress),
      left: compactInsets.left + (EXPANDED_EDITOR_INSET - compactInsets.left) * progress,
      // Snapping the far edge keeps the line from rewrapping while the near edge moves.
      right: isExpanded ? EXPANDED_EDITOR_INSET : compactInsets.right,
    };
  });
  const containerStyle = useAnimatedStyle(() => ({
    height: compactRowHeight + (expandedRowHeight - compactRowHeight) * expansion.value,
  }));
  return {
    isExpanded,
    containerStyle,
    // The expanded toolbar takes the row the text is leaving; reveal it once the text has lifted.
    // An entering animation hides it from its first frame, which a shared-value opacity cannot.
    toolbarControlsEntering:
      animate && isExpanded
        ? FadeIn.delay(COMPOSER_TRANSITION_DURATION_MS / 2)
            .duration(COMPOSER_TRANSITION_DURATION_MS / 2)
            .reduceMotion(ReduceMotion.System)
        : undefined,
    editorStyle,
    onRowLayout: (event: { nativeEvent: { layout: { width: number } } }) => {
      rowWidth.set(event.nativeEvent.layout.width);
    },
    onEditorLayout: (event: { nativeEvent: { layout: { x: number; width: number } } }) => {
      // The expanded toolbar gives this slot to the model control. Keep the
      // compact geometry for the return transition, rather than recording zero.
      if (!isExpanded) {
        editorX.set(event.nativeEvent.layout.x);
        editorWidth.set(event.nativeEvent.layout.width);
        setCompactWidth(Math.max(0, event.nativeEvent.layout.width - 8));
      }
    },
    editorProps: {
      singleLineCentered: stacked ? contentHeight <= text.lineHeight * 1.5 : !isExpanded,
      scrollEnabled: Platform.OS === "android" || contentHeight >= text.lineHeight * 4,
      contentInsetVertical: inset,
      onContentSizeChange: (size: { width: number; height: number }) => {
        setContentSize(size);
      },
      style: { flex: 1 },
    },
  };
}

/** The composer's own send, for a surface that sends the draft without its button. */
export interface ComposerSendHandle {
  /** Sends the draft, or resolves null when the composer could not send it now. */
  readonly send: () => Promise<MessageId | null>;
  /** Why the draft cannot send right now, as the send button reports it. */
  readonly blockedReason: string | null;
}

export interface ThreadComposerProps {
  readonly stacked: boolean;
  readonly isDraft?: boolean;
  readonly canOperateThread: boolean;
  readonly placeholder: string;
  readonly contentMaxWidth?: number;
  /**
   * What a new thread shows above the message box. `composerHeight` is all below it, null until
   * measured. It leaves these controls out, so what they do with the room cannot change it.
   */
  readonly draftControls?: (composerHeight: number | null) => ReactNode;
  readonly footer?: ReactNode;
  readonly bottomInset?: number;
  readonly connectionState: RemoteClientConnectionState;
  readonly environmentLabel: string | null;
  readonly selectedThread: EnvironmentThreadShell;
  readonly agents: (SubagentPillSegment & { readonly liveCount: number }) | null;
  readonly onOpenAgents: () => void;
  /** Lasting shortcuts to the thread's collaboration, shown before Agents. */
  readonly renderCollaboration?: ((size: "regular" | "large") => ReactNode) | null;
  readonly reportedModelSelection?: ModelSelection | null;
  readonly contextThreadRef: ScopedThreadRef | null;
  readonly contextSwitchPending?: boolean;
  readonly hasCompactableConversation: boolean;
  /** The context sheet's Compact action; null where this composer cannot compact its thread. */
  readonly compactContext?: { readonly disabled: boolean; readonly onCompact: () => void } | null;
  /** Set while the next send compacts the thread first. */
  readonly compactBeforeSend?: {
    readonly tokens: number;
    readonly keepFullHistory: boolean;
    readonly toggleKeepFullHistory: () => void;
  } | null;
  /** Arms a fresh session for the next message; absent where `/clear` is unavailable. */
  readonly onFreshSession?: () => void;
  readonly offersSideChat?: boolean;
  /** This side chat's thread key while "Get newest context" is offered. */
  readonly sideChatRefreshKey?: string | null;
  readonly serverConfig: WeaveServerConfig | null;
  readonly queueCount: number;
  readonly activeThreadBusy: boolean;
  /** Sending declines a pending approval and redirects the agent, so `/side` is plain text. */
  readonly redirectsApproval: boolean;
  readonly canStopThread: boolean;
  readonly environmentId: EnvironmentId;
  readonly projectCwd: string | null;
  readonly sendBlockedReason?: string | null;
  readonly interactionLocked?: boolean;
  readonly draftKey?: string;
  readonly queuedEdit?: {
    readonly existingAttachments: ReadonlyArray<ChatAttachment>;
    readonly saving: boolean;
    readonly onRemoveExistingAttachment: (attachmentId: string) => void;
  } | null;
  readonly followUpBehavior: ProviderFollowUpBehavior;
  readonly canSteerActiveTurn: boolean;
  readonly hidden: boolean;
  readonly editorRef?: RefObject<ComposerEditorHandle | null>;
  /** Lets a surface outside the composer send its draft as the send button would. */
  readonly sendRef?: RefObject<ComposerSendHandle | null>;
  /** Opens an agent question from its answer chip, at that question. */
  readonly onOpenQuestion?: (questionId: string) => void;
  readonly onChangeDraftMessage: (value: string) => void;
  readonly onPickDraftMedia: () => Promise<void>;
  readonly onPickDraftFiles: () => Promise<void>;
  readonly onNativePasteImages: (uris: ReadonlyArray<string>) => Promise<void>;
  readonly onNativePasteText: (paste: ComposerTextPaste) => Promise<void>;
  readonly onRemoveDraftImage: (imageId: string) => void;
  readonly onStopThread: () => void;
  /** Present while the thread's queue is held. */
  readonly onResumeQueue: (() => Promise<void>) | null;
  /** `stillSendable` reports whether the draft is unchanged after any wait before sending. */
  readonly onSendMessage: (
    followUp?: ActiveTurnComposerAction,
    stillSendable?: () => boolean,
  ) => Promise<MessageId | null>;
  readonly onShowUsageLimits: (report: UsageLimitsReport | null) => void;
  readonly canSwitchProvider: boolean;
  readonly onHeightChange?: (height: number) => void;
  readonly onEditorFocusChange?: (focused: boolean) => void;
}

// Android KeyboardStickyView tracks the IME; concurrent timed layout morphs cause jitter.
const COMPOSER_TRANSITION_DURATION_MS = 220;
// Side panes animate dock width; nested horizontal transitions would make the surface trail the toolbar.
const composerHeightTransition: LayoutAnimationFunction = (values) => {
  "worklet";
  const timing = {
    duration: COMPOSER_TRANSITION_DURATION_MS,
    reduceMotion: ReduceMotion.System,
  };
  return {
    initialValues: {
      originX: values.targetOriginX,
      originY: values.currentOriginY,
      width: values.targetWidth,
      height: values.currentHeight,
    },
    animations: {
      originX: values.targetOriginX,
      originY: withTiming(values.targetOriginY, timing),
      width: values.targetWidth,
      height: withTiming(values.targetHeight, timing),
    },
  };
};
const COMPOSER_LAYOUT_TRANSITION = Platform.OS === "android" ? undefined : composerHeightTransition;
// Share of the one-row composer the draft keeps; a long model name truncates first.
const INLINE_EDITOR_MIN_WIDTH = "40%";
const INLINE_EDITOR_HEIGHT = 36;

const COMPOSER_ATTACHMENT_ENTERING =
  Platform.OS === "android"
    ? FadeIn.duration(160)
    : FadeIn.delay(COMPOSER_TRANSITION_DURATION_MS).duration(160).reduceMotion(ReduceMotion.System);

const AnimatedGlassSurface = Animated.createAnimatedComponent(GlassSurface);

const FOLLOW_UP_ACTION_LABEL = {
  queue: "Queue",
  steer: "Steer now",
  restart: "Restart turn",
} as const;

const FOLLOW_UP_ACTION_SUBTITLE = {
  queue: "Run after the current turn",
  steer: "Interrupt what the agent is doing",
  restart: "Start the turn over with this message",
} as const;

function SendActionButton(props: {
  readonly size?: "regular" | "large";
  readonly accessibilityLabel: string;
  readonly presentation: ComposerSendPresentation;
  readonly disabled: boolean;
  readonly onSend: (followUp?: ActiveTurnComposerAction) => void;
}) {
  const { presentation } = props;
  const button = (
    <ComposerActionButton
      accessibilityLabel={props.accessibilityLabel}
      size={props.size}
      icon={presentation.icon}
      variant="primary"
      disabled={props.disabled}
      onPress={() => props.onSend()}
    />
  );
  if (!presentation.offersFollowUpChoice || presentation.action === null || props.disabled) {
    return button;
  }
  const actions = [presentation.action, presentation.alternate].filter(
    (action): action is ActiveTurnComposerAction => action !== null,
  );
  return (
    <Menu
      accessibilityLabel="Choose how to send this message"
      shouldOpenOnLongPress
      actions={actions.map((action) => ({
        id: action,
        title: FOLLOW_UP_ACTION_LABEL[action],
        subtitle: FOLLOW_UP_ACTION_SUBTITLE[action],
        state: action === presentation.action ? ("on" as const) : ("off" as const),
      }))}
      onPressAction={({ nativeEvent }) =>
        props.onSend(nativeEvent.event as ActiveTurnComposerAction)
      }
    >
      {button}
    </Menu>
  );
}

function ComposerSurface(props: {
  readonly children: ReactNode;
  readonly style: ViewStyle;
  readonly animateLayout?: boolean;
}) {
  const colors = useUniwindTheme();
  const targetBorderRadius =
    typeof props.style.borderRadius === "number" ? props.style.borderRadius : 0;
  const shouldAnimate = props.animateLayout !== false && Platform.OS !== "android";
  const animatedBorderRadius = useDerivedValue(() =>
    shouldAnimate
      ? withTiming(targetBorderRadius, {
          duration: COMPOSER_TRANSITION_DURATION_MS,
          reduceMotion: ReduceMotion.System,
        })
      : targetBorderRadius,
  );
  const borderCurve = props.style.borderCurve;
  const animatedShapeStyle = useAnimatedStyle(() => ({
    borderRadius: animatedBorderRadius.value,
    ...(borderCurve ? { borderCurve } : {}),
  }));
  const layoutTransition = shouldAnimate ? COMPOSER_LAYOUT_TRANSITION : undefined;

  // Animate every native frame or glass and content jump to final height inside the clip.
  return (
    <Animated.View
      className={
        Platform.OS === "android" ? undefined : "shadow-[0_6px_28px] shadow-adaptive-black-a15-a35"
      }
      layout={layoutTransition}
      style={[
        animatedShapeStyle,
        {
          overflow: "hidden",
        },
      ]}
    >
      <AnimatedGlassSurface
        chrome="none"
        fallbackColor={colors["--color-composer-surface"]}
        fallbackClassName="border border-composer-border"
        glassEffectStyle="regular"
        pointerEvents="none"
        tintColor="transparent"
        layout={layoutTransition}
        style={[{ position: "absolute", inset: 0 }, animatedShapeStyle]}
      >
        {null}
      </AnimatedGlassSurface>
      <Animated.View
        collapsable={false}
        layout={layoutTransition}
        style={[props.style, animatedShapeStyle]}
      >
        {props.children}
      </Animated.View>
    </Animated.View>
  );
}

/** Space below the composer pill, inside the bottom inset it is given. */
export const THREAD_COMPOSER_BOTTOM_GUTTER = 6;

export const ThreadComposer = function ThreadComposer(props: ThreadComposerProps) {
  const project = useProject(scopeProjectRef(props.environmentId, props.selectedThread.projectId));
  const { themeVariables: materialTheme } = useAppearancePreferences();
  const composerPanel = materialTheme["--color-composer-panel"];
  const composerSurface = materialTheme["--color-composer-surface"];
  const screenColor = materialTheme["--color-screen"];
  const navigation = useNavigation();
  const foregroundColor = useUniwindTheme()["--color-foreground"];
  const bodyText = useComposerTextRole();
  const fallbackInputRef = useRef<ComposerEditorHandle>(null);
  const inputRef = props.editorRef ?? fallbackInputRef;
  const [isFocused, setIsFocused] = useState(false);
  const isKeyboardVisible = useKeyboardState((state) => state.isVisible);
  const pendingPastedTextAttachmentCountRef = useRef(0);
  const pendingNativeImagePasteCountRef = useRef(0);
  const [pendingPastedTextAttachmentCount, setPendingPastedTextAttachmentCount] = useState(0);
  const settingsRoutePresentedRef = useRef(false);
  const settingsSheetPresentation = useThreadSettingsSheetPresentation({
    editorRef: inputRef,
    onPresent: () => {
      if (settingsRoutePresentedRef.current) return;
      settingsRoutePresentedRef.current = true;
      // The draft composer edits the new-task flow, which owns its own settings route.
      navigation.dispatch(
        props.isDraft
          ? StackActions.push("NewTaskThreadSettings")
          : StackActions.push("ThreadSettingsSheet", {
              environmentId: props.environmentId,
              threadId: props.selectedThread.id,
              draftKey: composerDraftKey,
            } satisfies ExistingThreadSettingsRouteParams),
      );
    },
  });
  const disposeSettingsSheetPresentation = useEffectEvent(settingsSheetPresentation.dispose);
  const wasExpandedBeforePreviewRef = useRef(false);

  const [previewFile, setPreviewFile] = useState<FilePreviewSource | null>(null);
  const [previewVideo, setPreviewVideo] = useState<VideoPreviewSource | null>(null);
  const composerOwnerKey = scopedThreadKey(props.environmentId, props.selectedThread.id);
  const composerDraftKey = props.draftKey ?? composerOwnerKey;
  const { text: draftMessage, attachments: draftAttachments } = useComposerDraft(composerDraftKey);
  const queuedEdit = props.queuedEdit ?? null;
  const sideChatRefreshKey = props.sideChatRefreshKey ?? null;
  const { sideChatRefresh, freshContext } = useComposerDraftSettings(sideChatRefreshKey);
  const sideChatRefreshArmed = sideChatRefresh === true;
  const hasContent =
    draftMessage.trim().length > 0 ||
    draftAttachments.length > 0 ||
    (queuedEdit?.existingAttachments.length ?? 0) > 0;
  const stripAttachments = composerStripAttachments(draftAttachments);
  const showStopAction = !hasContent && props.canStopThread && queuedEdit === null;
  const onResumeQueue = props.onResumeQueue;
  const [resumingQueue, setResumingQueue] = useState(false);
  const showResumeAction =
    !hasContent && !showStopAction && queuedEdit === null && onResumeQueue !== null;
  const handleResumeQueue = async () => {
    if (resumingQueue || onResumeQueue === null) return;
    setResumingQueue(true);
    await onResumeQueue();
    setResumingQueue(false);
  };

  const operateDenied = useEnvironmentScopeDenied(
    props.environmentId,
    AuthOrchestrationOperateScope,
  );
  const uploadStates = useAtomValue(composerAttachmentUploadsAtom);
  const attachmentsUploading =
    props.connectionState === "connected" &&
    composerAttachmentsStillUploading({
      environmentId: props.environmentId,
      attachments: draftAttachments,
      serverConfig: props.serverConfig,
      states: uploadStates,
    });
  const sendPresentation = resolveComposerSendPresentation({
    editingQueuedMessage: queuedEdit !== null,
    // A side-chat command starts a side chat; it never queues or steers the running turn.
    running:
      props.activeThreadBusy &&
      (props.redirectsApproval || parseSideChatCommand(draftMessage) === null),
    canSteer: props.canSteerActiveTurn,
    startsOwnTurn:
      sideChatRefreshArmed &&
      !freshContext &&
      !props.redirectsApproval &&
      !draftMessage.trimStart().startsWith("/"),
    followUpBehavior: props.followUpBehavior,
    deliveryDeferred:
      props.connectionState !== "connected" || props.queueCount > 0 || attachmentsUploading,
  });
  const sendLabel = sendPresentation.label;
  const currentModelSelection = props.selectedThread.modelSelection;
  const modelUnavailable =
    props.connectionState === "connected" &&
    isModelSelectionUnavailable(
      props.serverConfig,
      currentModelSelection,
      props.selectedThread.projectId,
    );
  const selectedProviderStatus = (() => {
    if (!props.serverConfig) return null;
    return (
      props.serverConfig.providers.find(
        (p) => p.instanceId === props.selectedThread.modelSelection.instanceId,
      ) ?? null
    );
  })();
  const picturesNotAccepted = stripAttachments.some((attachment) => attachment.type === "image")
    ? picturesNotAcceptedMessage([
        props.serverConfig?.providers.find(
          (provider) => provider.instanceId === currentModelSelection.instanceId,
        ) ?? null,
      ])
    : null;
  const openDraftDocument = (attachment: ComposerDocumentAttachment) => {
    Keyboard.dismiss();
    navigation.navigate("ThreadAttachment", {
      environmentId: String(props.environmentId),
      threadId: String(props.selectedThread.id),
      attachmentId: attachment.attachmentId,
      name: attachment.name,
      mimeType: attachment.mimeType,
      sizeBytes: String(attachment.sizeBytes),
      draftKey: composerDraftKey,
    });
  };
  const { onSendMessage, onChangeDraftMessage, onShowUsageLimits } = props;
  const usageLimitsOffered =
    selectedProviderStatus !== null &&
    hasProviderUsageLimits(
      selectedProviderStatus.driver,
      props.serverConfig?.providers ?? [],
      props.serverConfig?.usageLimitSources ?? [],
    );
  const openUsageLimits = () => {
    const report = collectProviderUsageLimits(
      currentModelSelection.instanceId,
      props.serverConfig?.providers ?? [],
      props.serverConfig?.usageLimitSources ?? [],
      Date.now(),
    );
    onShowUsageLimits(report);
    if (!report) {
      Dialog.alert("Usage limits unavailable", "This provider does not currently report limits.");
    }
    return report !== null;
  };

  const mentionableEnvironments = useMentionableEnvironments();
  // Mentions name any model for the agent, so they aren't limited to models this thread can switch to.
  const mentionModelOptions = buildModelOptions(
    props.serverConfig,
    currentModelSelection,
    undefined,
    props.selectedThread.projectId,
  );
  const composerMenu = useComposerCommandMenu({
    draftMessage: draftMessage,
    ownerKey: composerDraftKey,
    environmentId: props.environmentId,
    threadShells: useVisibleThreadShells(),
    environments: offersLinkedEnvironments(props.serverConfig)
      ? mentionableEnvironments
      : NO_MACHINES,
    linkedEnvironments: useLinkedEnvironments(props.environmentId),
    currentThreadId: props.selectedThread.id,
    projectId: props.selectedThread.projectId,
    toolOverrides: props.selectedThread.toolOverrides,
    projectCwd: props.projectCwd,
    pullRequestProjectId: props.serverConfig ? (project?.id ?? null) : null,
    pullRequestRepository: project?.repositoryIdentity?.displayName ?? null,
    threadPullRequests: props.selectedThread.pullRequests,
    selectedProviderStatus,
    hasThread: !props.isDraft,
    hasCompactableConversation: props.hasCompactableConversation,
    onChangeDraftMessage: props.onChangeDraftMessage,
    offersUsageLimits: usageLimitsOffered,
    onUsageLimits:
      usageLimitsOffered && draftAttachments.length === 0 ? openUsageLimits : undefined,
    onOpenModelPicker: settingsSheetPresentation.open,
    modelOptions: mentionModelOptions,
    modelProviders: props.serverConfig?.providers,
    ...(props.onFreshSession === undefined ? {} : { onFreshSession: props.onFreshSession }),
    offersSideChat: props.offersSideChat === true,
  });
  const isSubmissionLocked = props.interactionLocked === true || queuedEdit?.saving === true;
  const isExpanded = isFocused || settingsSheetPresentation.keepsComposerExpanded;
  const { layout } = useAdaptiveWorkspaceLayout();
  const floatingSidebarComposer = useAndroidFloatingTabs() && layout.usesSplitView;
  const sidebarWorkspaceTabs = useSidebarWorkspaceTabs();
  const deviceType = useDeviceType();
  const usesLargeControls = sidebarWorkspaceTabs === "picker" || deviceType === "pad";
  const surfacePaddingVertical = usesLargeControls ? 9 : floatingSidebarComposer ? 6 : 2;
  const [compactRowWidth, setCompactRowWidth] = useState(0);
  const [messageBoxHeight, setMessageBoxHeight] = useState<number | null>(null);
  const compactAttachmentLimit = compactRowWidth >= 500 ? 3 : 1;
  // Animate only while typing; a thread switch or restored draft lands in place.
  const editorLayout = useComposerEditorLayout(
    bodyText,
    draftMessage,
    props.stacked,
    Platform.OS === "ios" && isFocused,
  );
  const hasEditingAttachments =
    (queuedEdit !== null && queuedEdit.existingAttachments.length > 0) ||
    stripAttachments.length > 0;
  const attachmentBlockReason = composerAttachmentUploadBlockReason({
    environmentId: props.environmentId,
    attachments: draftAttachments,
    connected: props.connectionState === "connected",
    serverConfig: props.serverConfig,
    states: uploadStates,
  });
  const contextImports = useAtomValue(composerContextImportsAtom);
  const threadSubmission = useAtomValue(threadSubmissionAtom(composerOwnerKey));
  const sendBlockedReason =
    (queuedEdit?.saving === true ? "Saving…" : null) ??
    props.sendBlockedReason ??
    (threadSubmission?.kind === "rewind"
      ? "Writing the rewind summary…"
      : threadSubmission?.kind === "compact"
        ? "Starting compaction…"
        : null) ??
    (pendingPastedTextAttachmentCount > 0 ? "Attaching pasted text" : null) ??
    attachmentBlockReason;
  const canSend =
    (props.canOperateThread || props.connectionState !== "connected") &&
    hasContent &&
    !contextImports[composerDraftKey] &&
    !isSubmissionLocked &&
    sendBlockedReason === null &&
    !modelUnavailable;

  // A pending sheet presentation or focus restore has no composer left to act on.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- disposes the pending settings sheet presentation and focus restore on unmount
  useEffect(() => () => disposeSettingsSheetPresentation(), []);

  const onPressPreview = (source: FilePreviewSource) => {
    wasExpandedBeforePreviewRef.current = isFocused;
    setPreviewVideo(null);
    setPreviewFile(
      (current) =>
        current ?? {
          ...source,
          gallery: filePreviewGallery(source, composerImageGallery(draftAttachments)),
        },
    );
  };

  const closePreview = () => {
    setPreviewFile(null);
    setPreviewVideo(null);
    if (wasExpandedBeforePreviewRef.current) {
      setTimeout(() => {
        if (navigation.isFocused()) inputRef.current?.focus();
      }, 100);
    }
  };

  const onPressVideo = (attachment: DraftComposerFileAttachment, sourceIdentifier: string) => {
    wasExpandedBeforePreviewRef.current = isFocused;
    setPreviewFile(null);
    setPreviewVideo((current) => current ?? { type: "local", attachment, sourceIdentifier });
  };

  const onEditorFocusChange = props.onEditorFocusChange;
  const handleFocus = () => {
    setIsFocused(true);
    settingsSheetPresentation.onEditorFocusChange(true);
    onEditorFocusChange?.(true);
  };

  const handleBlur = () => {
    setIsFocused(false);
    settingsSheetPresentation.onEditorFocusChange(false);
    onEditorFocusChange?.(false);
  };
  const handleCompactContext = () => {
    const threadKey = scopedThreadKey(props.environmentId, props.selectedThread.id);
    if (!appAtomRegistry.get(threadSubmissionAtom(threadKey))) props.compactContext?.onCompact();
  };
  const handleSend = async (followUp?: ActiveTurnComposerAction): Promise<MessageId | null> => {
    if (
      isSubmissionLocked ||
      sendBlockedReason !== null ||
      pendingPastedTextAttachmentCountRef.current > 0 ||
      pendingNativeImagePasteCountRef.current > 0
    )
      return null;
    if (usageLimitsOffered && isUsageLimitsCommand(draftMessage) && draftAttachments.length === 0) {
      if (openUsageLimits()) onChangeDraftMessage("");
      return null;
    }
    const threadKey = scopedThreadKey(props.environmentId, props.selectedThread.id);
    const release = beginThreadSubmission(threadKey, { kind: "send" });
    if (!release) return null;
    const sent = await settlePromise(async () => {
      await inputRef.current?.flushPendingInput();
      const draftAtSend = getComposerDraftSnapshot(composerDraftKey);
      const stillSendable = () => {
        const draft = getComposerDraftSnapshot(composerDraftKey);
        return (
          pendingPastedTextAttachmentCountRef.current === 0 &&
          pendingNativeImagePasteCountRef.current === 0 &&
          draft.text === draftAtSend.text &&
          draft.attachments.length === draftAtSend.attachments.length &&
          draft.attachments.every(
            (attachment, index) => attachment.id === draftAtSend.attachments[index]?.id,
          )
        );
      };
      return onSendMessage(followUp, stillSendable);
    }).finally(release);
    if (AsyncResult.isFailure(sent)) {
      console.error("[composer] send failed", squashAtomCommandFailure(sent));
      return null;
    }
    return AsyncResult.isSuccess(sent) ? sent.value : null;
  };
  useImperativeHandle(props.sendRef, () => ({
    send: () => (canSend ? handleSend() : Promise.resolve(null)),
    blockedReason: sendBlockedReason,
  }));

  const lockedProviderInstanceId = props.canSwitchProvider
    ? undefined
    : currentModelSelection.instanceId;
  const modelOptions = buildModelOptions(
    serverConfigForCwd(props.serverConfig, props.projectCwd),
    currentModelSelection,
    lockedProviderInstanceId,
    props.selectedThread.projectId,
  );
  const currentModelOption =
    modelOptions.find(
      (option) =>
        option.selection.instanceId === currentModelSelection.instanceId &&
        option.selection.model === currentModelSelection.model,
    ) ?? null;
  const openSettings = () => {
    settingsSheetPresentation.open();
  };

  useFocusEffect(() => {
    if (!settingsRoutePresentedRef.current) {
      return;
    }

    settingsRoutePresentedRef.current = false;
    settingsSheetPresentation.onDismissed();
  });

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- subscribes to the native stack's finishTransitioning event to restore the keyboard after a sheet dismisses
  useEffect(
    () =>
      // The native-stack patch exposes UIKit dismissal completion; restore the keyboard then.
      (navigation as unknown as NavigationWithFinishTransitioning).addListener(
        "finishTransitioning",
        settingsSheetPresentation.onStackTransitionsFinished,
      ),
    [navigation, settingsSheetPresentation.onStackTransitionsFinished],
  );

  // These previews provide removal as well as opening the attachment.
  const editingAttachments = hasEditingAttachments ? (
    <>
      {queuedEdit !== null && queuedEdit.existingAttachments.length > 0 ? (
        <Animated.View
          className="px-[14px] pb-2.5 pt-2"
          entering={COMPOSER_ATTACHMENT_ENTERING}
          exiting={FadeOut.duration(120)}
        >
          <ComposerQueuedEditAttachments
            environmentId={props.environmentId}
            attachments={queuedEdit.existingAttachments}
            disabled={isSubmissionLocked}
            onRemove={queuedEdit.onRemoveExistingAttachment}
          />
        </Animated.View>
      ) : null}
      {stripAttachments.length > 0 ? (
        <Animated.View
          className="px-[14px] pb-2.5 pt-2"
          entering={COMPOSER_ATTACHMENT_ENTERING}
          exiting={FadeOut.duration(120)}
        >
          <ComposerAttachmentStrip
            environmentId={props.environmentId}
            attachments={stripAttachments}
            onRemove={isSubmissionLocked ? () => undefined : props.onRemoveDraftImage}
            onPressPreview={isSubmissionLocked ? undefined : onPressPreview}
            onPressVideo={isSubmissionLocked ? undefined : onPressVideo}
            onPressDocument={
              isSubmissionLocked
                ? undefined
                : (attachment) =>
                    openDraftDocument({
                      attachmentId: attachment.id,
                      name: attachment.name,
                      mimeType: attachment.mimeType,
                      sizeBytes: attachment.sizeBytes,
                    })
            }
          />
          {picturesNotAccepted !== null ? (
            <Text accessibilityRole="alert" className="pt-1.5 text-xs text-warning-foreground">
              {picturesNotAccepted}
            </Text>
          ) : null}
        </Animated.View>
      ) : null}
    </>
  ) : null;

  const modelControl = (
    <View className="min-w-0 shrink">
      <ComposerModelControl
        size={usesLargeControls ? "large" : "regular"}
        modelOption={currentModelOption}
        selection={currentModelSelection}
        provider={selectedProviderStatus?.driver}
        reportedSelection={props.reportedModelSelection}
        prompt={draftMessage}
        surfaceColor={composerPanel}
        onPress={openSettings}
      />
    </View>
  );

  const toolsProvider =
    props.isDraft || props.contextThreadRef === null
      ? null
      : threadToolsProvider(props.serverConfig, props.selectedThread.providerInstanceId);
  const contextProviders =
    serverConfigForCwd(props.serverConfig, props.projectCwd)?.providers ?? [];
  const contextCompact = props.compactContext
    ? { ...props.compactContext, onCompact: handleCompactContext }
    : null;
  // Lives here, not in the meter, so the toolbar's compact and expanded remounts keep it open.
  const [contextLook, setContextLook] = useContextQuickLookTab(
    toolsProvider !== null && props.contextThreadRef !== null ? composerOwnerKey : null,
  );
  const toolsControl =
    toolsProvider !== null && props.contextThreadRef !== null ? (
      <ThreadToolsControl
        size={usesLargeControls ? "large" : "regular"}
        environmentId={props.contextThreadRef.environmentId}
        thread={props.selectedThread}
        provider={toolsProvider}
        canOperate={props.canOperateThread}
        look={{
          tab: contextLook,
          onTab: setContextLook,
          usage: (
            <ContextUsageContent
              threadRef={props.contextThreadRef}
              providerInstanceId={currentModelSelection.instanceId}
              selection={currentModelSelection}
              switchPending={props.contextSwitchPending}
              providers={contextProviders}
              working={props.activeThreadBusy}
              compact={contextCompact}
              onClose={() => setContextLook(null)}
            />
          ),
        }}
      />
    ) : null;

  const compactBeforeSend =
    props.compactBeforeSend && !showResumeAction && queuedEdit === null
      ? props.compactBeforeSend
      : null;
  const compactTokens = compactBeforeSend ? formatTokens(compactBeforeSend.tokens) : null;
  const sideChatRefreshControl =
    sideChatRefreshKey !== null &&
    queuedEdit === null &&
    (sideChatRefreshArmed ||
      props.serverConfig?.environment.capabilities.sideChatContextRefresh === true) ? (
      <ComposerInlineControl
        size={usesLargeControls ? "large" : "regular"}
        label="Newest context"
        iconOnly
        renderIcon={(size) => (
          <View
            className={`size-7 items-center justify-center rounded-full ${sideChatRefreshArmed ? "bg-primary/15" : ""}`}
          >
            <SymbolView
              name="arrow.clockwise"
              size={size}
              tintColorClassName={
                sideChatRefreshArmed ? "accent-primary-text" : "accent-icon-muted"
              }
              type="monochrome"
            />
          </View>
        )}
        selected={sideChatRefreshArmed}
        showChevron={false}
        accessibilityLabel="Get newest context"
        accessibilityHint={
          sideChatRefreshArmed
            ? "Newest context will accompany your next message. Tap to cancel."
            : "Sends the parent chat's newest context with your next message"
        }
        onPress={() => setSideChatRefreshArmed(sideChatRefreshKey, !sideChatRefreshArmed)}
      />
    ) : null;
  const compactControl =
    compactBeforeSend && compactTokens !== null ? (
      <ComposerInlineControl
        size={usesLargeControls ? "large" : "regular"}
        icon="arrow.down.right.and.arrow.up.left"
        label={compactTokens}
        selected={!compactBeforeSend.keepFullHistory}
        showChevron={false}
        disabled={!props.canOperateThread}
        accessibilityLabel={
          compactBeforeSend.keepFullHistory
            ? `Next send keeps all ${compactTokens} tokens of history`
            : `Next send compacts ${compactTokens} tokens of history first`
        }
        accessibilityHint={
          compactBeforeSend.keepFullHistory ? "Compacts first" : "Keeps the full history"
        }
        onPress={compactBeforeSend.toggleKeepFullHistory}
      />
    ) : null;

  const attachmentControl = (
    <ComposerAttachmentButton
      size={usesLargeControls ? "large" : "regular"}
      disabled={isSubmissionLocked}
      supportsFiles={props.serverConfig !== null}
      onPickMedia={props.onPickDraftMedia}
      onPickFiles={props.onPickDraftFiles}
    />
  );
  const contextControls = (
    <>
      {compactControl}
      {sideChatRefreshControl}
      {modelControl}
      {props.contextThreadRef ? (
        <ComposerContextMeter
          key={scopedThreadKey(
            props.contextThreadRef.environmentId,
            props.contextThreadRef.threadId,
          )}
          threadRef={props.contextThreadRef}
          providerInstanceId={currentModelSelection.instanceId}
          selection={currentModelSelection}
          switchPending={props.contextSwitchPending}
          providers={contextProviders}
          working={props.activeThreadBusy}
          compact={contextCompact}
          onOpen={toolsControl === null ? undefined : () => setContextLook("usage")}
        />
      ) : null}
    </>
  );
  const collaborationControls = (
    <>
      {toolsControl}
      {props.renderCollaboration?.(usesLargeControls ? "large" : "regular")}
      {props.agents ? (
        <ComposerInlineControl
          size={usesLargeControls ? "large" : "regular"}
          accessibilityLabel={`Open agents, ${props.agents.accessibilityLabel}`}
          label={String(props.agents.liveCount)}
          icon="person.2"
          iconOnly={props.agents.liveCount === 0}
          emphasized={props.agents.liveCount > 0}
          showChevron={false}
          onPress={props.onOpenAgents}
        />
      ) : null}
    </>
  );
  const primaryAction = showStopAction ? (
    <ComposerActionButton
      size={usesLargeControls ? "large" : "regular"}
      accessibilityLabel="Stop agent"
      icon="stop.fill"
      variant="danger"
      disabled={!props.canOperateThread}
      onPress={props.onStopThread}
    />
  ) : showResumeAction ? (
    <ComposerActionButton
      size={usesLargeControls ? "large" : "regular"}
      accessibilityLabel="Resume thread"
      icon="play"
      disabled={!props.canOperateThread || resumingQueue}
      onPress={() => void handleResumeQueue()}
    />
  ) : (
    <SendActionButton
      size={usesLargeControls ? "large" : "regular"}
      accessibilityLabel={sendBlockedReason ?? sendLabel}
      presentation={sendPresentation}
      disabled={!canSend}
      onSend={handleSend}
    />
  );

  const paddingTop = 6;
  const paddingBottom = (props.bottomInset ?? 0) + THREAD_COMPOSER_BOTTOM_GUTTER;
  return (
    <Animated.View
      onLayout={(event) => props.onHeightChange?.(event.nativeEvent.layout.height)}
      className="px-[12px]"
      style={{
        paddingTop,
        paddingBottom,
        backgroundColor:
          Platform.OS === "android" ? themeColorWithAlpha(composerPanel, 1) : undefined,
      }}
    >
      {/* Use a plain View: Reanimated Animated.View drops experimental_backgroundImage on Android. */}
      <View
        className={Platform.OS === "android" ? "hidden" : "absolute inset-0"}
        pointerEvents="none"
        // Theme colors with an opacity class paint nothing in a native gradient.
        style={{
          experimental_backgroundImage: `linear-gradient(to bottom, ${themeColorWithAlpha(screenColor, 0)} 0%, ${themeColorWithAlpha(screenColor, 0.95)} 55%)`,
        }}
      />
      <Animated.View
        className="relative w-full self-center"
        style={{ maxWidth: props.contentMaxWidth }}
      >
        {props.draftControls?.(
          messageBoxHeight === null ? null : paddingTop + messageBoxHeight + paddingBottom,
        )}
        <View
          onLayout={
            props.draftControls
              ? (event) => setMessageBoxHeight(event.nativeEvent.layout.height)
              : undefined
          }
        >
          {!isSubmissionLocked &&
          composerMenu.trigger &&
          (composerMenu.items.length > 0 || composerMenu.trigger.kind === "pull-request") ? (
            <ComposerPopoverAnchor>
              <ComposerCommandPopover
                items={composerMenu.items}
                triggerKind={composerMenu.trigger.kind}
                isLoading={composerMenu.isLoading}
                error={composerMenu.error}
                onSelect={composerMenu.onSelect}
              />
            </ComposerPopoverAnchor>
          ) : null}

          {selectedProviderStatus?.compatibilityAdvisory?.message &&
          (selectedProviderStatus.compatibilityAdvisory.status === "unsupported" ||
            selectedProviderStatus.compatibilityAdvisory.status === "broken") ? (
            <Text
              accessibilityRole={
                selectedProviderStatus.compatibilityAdvisory.status === "broken"
                  ? "alert"
                  : undefined
              }
              accessibilityLiveRegion={
                selectedProviderStatus.compatibilityAdvisory.status === "broken"
                  ? "assertive"
                  : "polite"
              }
              className={
                selectedProviderStatus.compatibilityAdvisory.status === "broken"
                  ? "bg-danger px-3 py-2 text-xs text-danger-foreground"
                  : "px-3 py-2 text-xs text-foreground"
              }
            >
              {selectedProviderStatus.compatibilityAdvisory.message}
            </Text>
          ) : null}
          {modelUnavailable ? (
            <Button
              label="Model unavailable. Open model settings."
              tone="text"
              onPress={openSettings}
            />
          ) : null}

          <ComposerSurface
            animateLayout={false}
            style={{
              borderRadius: usesLargeControls ? 31 : 27,
              borderCurve: "circular",
              overflow: "hidden",
              paddingVertical: surfacePaddingVertical,
            }}
          >
            {props.stacked || isExpanded ? editingAttachments : null}
            <View
              onLayout={
                props.stacked
                  ? undefined
                  : (event) => {
                      editorLayout.onRowLayout(event);
                      setCompactRowWidth(event.nativeEvent.layout.width);
                    }
              }
            >
              <View className={props.stacked ? undefined : "flex-row items-end"}>
                {props.stacked ? null : attachmentControl}
                {props.stacked ? null : (
                  <Animated.View
                    className="min-w-0 flex-1"
                    onLayout={editorLayout.onEditorLayout}
                    style={[
                      {
                        minWidth:
                          editorLayout.isExpanded || stripAttachments.length > 0
                            ? 0
                            : props.agents
                              ? "30%"
                              : INLINE_EDITOR_MIN_WIDTH,
                      },
                      editorLayout.containerStyle,
                      editorLayout.isExpanded ? { flex: 0, width: 0 } : undefined,
                    ]}
                  ></Animated.View>
                )}
                {/* TalkBack orders siblings by position; outside this row the editor reads after Send. */}
                <Animated.View style={editorLayout.editorStyle}>
                  <ComposerEditor
                    hidden={props.hidden}
                    draftKey={composerDraftKey}
                    environmentId={props.environmentId}
                    onOpenMention={(path) => {
                      Keyboard.dismiss();
                      if (props.isDraft) {
                        navigation.navigate("NewTaskFile", {
                          environmentId: String(props.environmentId),
                          cwd: props.projectCwd ?? undefined,
                          path: fileRoutePathSegments(path),
                        });
                      } else {
                        navigation.navigate("ThreadFile", {
                          environmentId: String(props.environmentId),
                          threadId: String(props.selectedThread.id),
                          path: fileRoutePathSegments(path),
                        });
                      }
                    }}
                    onOpenAttachment={openDraftDocument}
                    {...(props.onOpenQuestion === undefined
                      ? {}
                      : {
                          onOpenQuestion: (questionId: string) => {
                            Keyboard.dismiss();
                            props.onOpenQuestion?.(questionId);
                          },
                        })}
                    chipsInert={!isExpanded}
                    onInertChipPress={() => inputRef.current?.focus()}
                    ref={inputRef}
                    multiline
                    value={draftMessage}
                    // The save uses a draft snapshot; further typing would be discarded on success.
                    readOnly={isSubmissionLocked}
                    skills={composerMenu.skills}
                    selection={composerMenu.selection}
                    onChangeText={(text) => {
                      if (!isSubmissionLocked) props.onChangeDraftMessage(text);
                    }}
                    onSelectionChange={composerMenu.onSelectionChange}
                    onPasteImages={(uris) => {
                      if (isSubmissionLocked) return;
                      pendingNativeImagePasteCountRef.current += 1;
                      void props.onNativePasteImages(uris).finally(() => {
                        pendingNativeImagePasteCountRef.current -= 1;
                      });
                    }}
                    onPasteText={(paste) => {
                      if (isSubmissionLocked) return;
                      const insertPaste = () => {
                        const insertion = replaceTextSelection({
                          value: paste.value,
                          selection: paste.selection,
                          text: paste.text,
                        });
                        const selection = { start: insertion.cursor, end: insertion.cursor };
                        props.onChangeDraftMessage(insertion.value);
                        composerMenu.onSelectionChange(selection);
                      };
                      const capabilities = props.serverConfig?.environment.capabilities;
                      const advertisedMax = capabilities?.fileAttachments?.maxUploadBytes;
                      const maxBytes =
                        advertisedMax === undefined
                          ? null
                          : clampFileAttachmentUploadBytes(advertisedMax);
                      const wouldExceedInputLimit =
                        paste.value.length -
                          Math.max(0, paste.selection.end - paste.selection.start) +
                          paste.text.length >
                        PROVIDER_SEND_TURN_MAX_INPUT_CHARS;
                      const canAttach =
                        maxBytes !== null &&
                        countComposerDraftAttachmentsAfterSelection(
                          composerDraftKey,
                          pastedFileInsertion(paste),
                        ) < PROVIDER_SEND_TURN_MAX_ATTACHMENTS &&
                        new TextEncoder().encode(paste.text).byteLength <= maxBytes;
                      if (
                        pastedTextDisposition({
                          text: paste.text,
                          wouldExceedInputLimit,
                          canAttach: true,
                        }) === "attachment"
                      ) {
                        if (canAttach) {
                          pendingPastedTextAttachmentCountRef.current += 1;
                          setPendingPastedTextAttachmentCount(
                            pendingPastedTextAttachmentCountRef.current,
                          );
                          const finishAttachment = () => {
                            pendingPastedTextAttachmentCountRef.current = Math.max(
                              0,
                              pendingPastedTextAttachmentCountRef.current - 1,
                            );
                            setPendingPastedTextAttachmentCount(
                              pendingPastedTextAttachmentCountRef.current,
                            );
                          };
                          void props
                            .onNativePasteText(paste)
                            .then(finishAttachment, finishAttachment);
                        } else if (!wouldExceedInputLimit) {
                          insertPaste();
                        } else {
                          Dialog.alert(
                            "Pasted text is too large for this message",
                            "Remove some text or an attachment, then paste again.",
                          );
                        }
                        return;
                      }
                      insertPaste();
                    }}
                    placeholder={props.placeholder}
                    onFocus={handleFocus}
                    onBlur={handleBlur}
                    onSubmit={(alternate) =>
                      void handleSend(
                        alternate && sendPresentation.alternate !== null
                          ? sendPresentation.alternate
                          : undefined,
                      )
                    }
                    submitTitle={sendPresentation.label}
                    alternateSubmitTitle={
                      sendPresentation.alternate === null
                        ? sendPresentation.label
                        : FOLLOW_UP_ACTION_LABEL[sendPresentation.alternate]
                    }
                    {...editorLayout.editorProps}
                    textStyle={{
                      ...bodyText,
                      color: foregroundColor,
                    }}
                  />
                </Animated.View>
                {!props.stacked && !isExpanded && stripAttachments.length > 0 ? (
                  <View className="h-[44px] shrink-0 flex-row items-center gap-1 pl-1">
                    {stripAttachments.slice(0, compactAttachmentLimit).map((attachment) => (
                      <ComposerAttachmentThumbnail
                        environmentId={props.environmentId}
                        key={attachment.id}
                        attachment={attachment}
                        size={30}
                        borderRadius={8}
                        compact
                        onPressPreview={isSubmissionLocked ? undefined : onPressPreview}
                        onPressVideo={isSubmissionLocked ? undefined : onPressVideo}
                      />
                    ))}
                    {stripAttachments.length > compactAttachmentLimit ? (
                      <View className="size-[30px] items-center justify-center rounded-lg bg-subtle-strong">
                        <Text className="text-foreground-muted text-2xs font-weave-bold">
                          +{stripAttachments.length - compactAttachmentLimit}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                ) : null}
                {props.stacked ? (
                  <ComposerToolbarRow paddingTop={0} paddingBottom={2} paddingHorizontal={4}>
                    {attachmentControl}
                    <ComposerToolbarScroller
                      fadeOpaque={composerSurface}
                      fadeTransparent={themeColorWithAlpha(composerSurface, 0)}
                    >
                      {contextControls}
                      {collaborationControls}
                    </ComposerToolbarScroller>
                    {primaryAction}
                  </ComposerToolbarRow>
                ) : (
                  <View
                    className="min-w-0 shrink flex-row items-center"
                    style={
                      editorLayout.isExpanded ? { flex: 1, justifyContent: "flex-end" } : undefined
                    }
                  >
                    <Animated.View
                      key={editorLayout.isExpanded ? "expanded" : "compact"}
                      className="min-w-0 shrink flex-row items-center"
                      entering={editorLayout.toolbarControlsEntering}
                    >
                      {contextControls}
                    </Animated.View>
                    {/* Tools owns staged edits that must outlive the toolbar's entrance animation. */}
                    {collaborationControls}
                    {primaryAction}
                  </View>
                )}
              </View>
            </View>
          </ComposerSurface>

          <View className="flex-row items-center">
            <View className="min-w-0 flex-1">{props.footer}</View>
            {isFocused && isKeyboardVisible ? (
              <ComposerInlineControl
                label="Hide keyboard"
                iconOnly={props.stacked}
                icon={{ ios: "keyboard.chevron.compact.down", android: "keyboard_hide" }}
                showChevron={false}
                onPress={() => inputRef.current?.blur()}
              />
            ) : null}
          </View>
          {props.connectionState === "connected" && operateDenied ? (
            <Text className="pt-2 text-xs text-foreground-muted">
              This connection cannot control this task. You can still edit your draft.
            </Text>
          ) : null}
        </View>
      </Animated.View>

      <VideoPreviewModal source={previewVideo} onRequestClose={closePreview} />
      <FilePreviewModal source={previewFile} onRequestClose={closePreview} />
    </Animated.View>
  );
};
