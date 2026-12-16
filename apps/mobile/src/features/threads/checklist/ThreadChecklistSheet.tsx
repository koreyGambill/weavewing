import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import type { MenuAction } from "@react-native-menu/menu";
import { AuthOrchestrationReadScope, type ListItem, type ScopedThreadRef } from "@weave/contracts";
import { useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../../components/RelativeTime";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { ControlPill } from "../../../components/ui/ControlPill";
import * as Dialog from "../../../components/ui/Dialog";
import { FitSheet } from "../../../components/ui/FitSheet";
import { Menu } from "../../../components/ui/Menu";
import { Notice } from "../../../components/ui/Notice";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";
import { Sheet } from "../../../components/ui/Sheet";
import { copyTextWithHaptic, tryCopyTextWithHaptic } from "../../../lib/copyTextWithHaptic";
import { NativeScrollView } from "../../../native/NativeScrollViewMarker";
import { scopedThreadKey } from "../../../lib/scopedEntities";
import { useEnvironmentScope } from "../../../state/session";
import {
  updateThreadChecklist,
  useThreadChecklist,
  writeThreadChecklist,
  type ThreadChecklist,
} from "../../../state/thread-checklist";
import { answerArtifactView, type AnswerArtifactView } from "../waiting/answerArtifact.logic";
import {
  CHECKLIST_FILTERS,
  CHECKLIST_STATE_LABEL,
  canNestUnder,
  checklistDraftBlocked,
  checklistOwnerLabel,
  checklistProgressLabel,
  checklistRows,
  checklistToggle,
  classifyChecklistError,
  isClosedChecklistItem,
  singleLineText,
  type ChecklistRowData,
  type ChecklistSaveError,
  type ChecklistOwnerFilter,
} from "./checklist.logic";
import {
  checklistDraftChanged,
  checklistDraftSavable,
  discardChecklistDraft,
  editChecklistDraft,
  saveChecklistDraft,
  startChecklistDraft,
  useChecklistDraft,
  type ChecklistDraft,
} from "./checklistDraft";

const OWNER_OPTIONS = [
  { value: "you", label: "You", accessibilityLabel: "You're responsible" },
  { value: "agent", label: "Agent", accessibilityLabel: "An agent is responsible" },
] as const;

/**
 * One thread's checklist: items in their hierarchy with owner and state, filtered by who is
 * responsible, with adding, editing and closing items where the connection can write.
 */
export function ThreadChecklistSheet(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const { environmentId, threadId } = props.threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  return (
    <Sheet title="Checklist" onClose={props.onClose}>
      {canRead ? (
        <ChecklistContent
          key={scopedThreadKey(environmentId, threadId)}
          threadRef={props.threadRef}
        />
      ) : (
        <FitSheet header={null} contentContainerClassName="px-5 pt-2">
          <Text className="text-sm text-foreground-muted">
            You need read access to see this checklist.
          </Text>
        </FitSheet>
      )}
    </Sheet>
  );
}

function ChecklistContent(props: { readonly threadRef: ScopedThreadRef }) {
  const { threadRef } = props;
  const key = scopedThreadKey(threadRef.environmentId, threadRef.threadId);
  const { read, checklist, verifying } = useThreadChecklist(threadRef);
  const canWrite = useAtomValue(updateThreadChecklist.permissionAtom(threadRef.environmentId));
  const draft = useChecklistDraft(key);
  const view = answerArtifactView(read);

  if (draft !== null && checklist !== null && view.kind !== "denied")
    return (
      <ChecklistEditor
        threadRef={threadRef}
        draftKey={key}
        draft={draft}
        checklist={checklist}
        canWrite={canWrite}
        refreshing={read.isPending}
        readError={read.error}
        refresh={read.refresh}
      />
    );
  if (view.kind !== "ready" || checklist === null) {
    // A read of a thread the server no longer has answers with no entry.
    const state = view.kind === "ready" ? { kind: "missing" as const } : view;
    return (
      <FitSheet header={null} contentContainerClassName="gap-3 px-5 pt-2">
        <ReadState state={state} refresh={read.refresh} retrying={read.isPending} />
      </FitSheet>
    );
  }
  return (
    <ChecklistList
      draftKey={key}
      threadRef={threadRef}
      checklist={checklist}
      canWrite={canWrite}
      refresh={read.refresh}
      refreshing={read.isPending}
      verifying={verifying}
    />
  );
}

function ChecklistList(props: {
  readonly draftKey: string;
  readonly threadRef: ScopedThreadRef;
  readonly checklist: ThreadChecklist;
  readonly canWrite: boolean;
  readonly refresh: () => void;
  readonly refreshing: boolean;
  readonly verifying: boolean;
}) {
  const { checklist, canWrite } = props;
  const [filter, setFilter] = useState<ChecklistOwnerFilter>("all");
  const [showClosed, setShowClosed] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<ChecklistSaveError | null>(null);
  const writing = useRef(false);
  const insets = useSafeAreaInsets();
  const rows = checklistRows(checklist.items, { filter, showClosed });
  const closedCount = checklist.items.filter(isClosedChecklistItem).length;
  const progress = checklistProgressLabel(checklist.items);
  const canMutate =
    canWrite &&
    !props.refreshing &&
    pendingId === null &&
    checklist.revision >= (error?.retryAtRevision ?? 0);

  const changeState = async (item: ListItem, state: ListItem["state"]) => {
    if (!canMutate || writing.current) return;
    writing.current = true;
    setPendingId(item.id);
    setError(null);
    try {
      await writeThreadChecklist(props.threadRef, {
        expectedRevision: checklist.revision,
        changes: [{ id: item.id, state }],
      });
    } catch (cause) {
      setError(classifyChecklistError(cause, checklist.revision));
    }
    writing.current = false;
    setPendingId(null);
  };
  const actions = {
    toggle: (item: ListItem) => void changeState(item, checklistToggle(item).state),
    edit: (item: ListItem) => startChecklistDraft(props.draftKey, { kind: "edit", item }),
    addChild: (item: ListItem) =>
      startChecklistDraft(props.draftKey, { kind: "add", parent: item }),
  };

  return (
    <LegendList
      renderScrollComponent={NativeScrollView}
      data={rows}
      extraData={{ actions, canWrite, canMutate, expanded }}
      keyExtractor={(row) => row.item.id}
      recycleItems={false}
      estimatedItemSize={52}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{
        paddingHorizontal: 16,
        paddingTop: 8,
        paddingBottom: Math.max(20, insets.bottom),
      }}
      ListHeaderComponent={
        <View className="gap-3 pb-3">
          <SegmentedControl
            role="tab"
            size="compact"
            selected={filter}
            onSelect={setFilter}
            options={CHECKLIST_FILTERS}
          />
          <View className="flex-row flex-wrap items-center gap-2">
            <Text className="flex-1 text-xs text-foreground-muted" textRole="footnote">
              {progress ?? ""}
            </Text>
            {closedCount > 0 ? (
              <Button
                label={showClosed ? "Hide closed" : `Show closed (${closedCount})`}
                icon={showClosed ? "eye.slash" : "eye"}
                size="compact"
                onPress={() => setShowClosed(!showClosed)}
              />
            ) : null}
            <Button
              label="Refresh"
              icon="arrow.clockwise"
              size="compact"
              disabled={props.refreshing}
              accessibilityLabel="Refresh checklist"
              onPress={props.refresh}
            />
          </View>
          {error ? (
            <Notice tone="danger" icon="exclamationmark.triangle" message={error.message} />
          ) : props.verifying ? (
            <Notice message="Checking for the latest checklist…" />
          ) : null}
          {canWrite ? (
            <View className="items-start">
              <Button
                label="Add item"
                icon="plus"
                disabled={!canMutate}
                onPress={() => startChecklistDraft(props.draftKey, { kind: "add", parent: null })}
              />
            </View>
          ) : (
            <Notice message="Your access to this environment is read-only, so this checklist cannot be changed here." />
          )}
        </View>
      }
      ListEmptyComponent={
        <Text className="px-1 py-2 text-sm text-foreground-muted">
          {checklist.items.length === 0
            ? "No checklist items yet. Agents add items as they plan their work."
            : "Nothing matches this filter."}
        </Text>
      }
      renderItem={({ item }) => (
        <ChecklistRow
          node={item}
          canWrite={canWrite}
          canMutate={canMutate}
          expanded={expanded}
          onExpand={(id) => setExpanded(expanded === id ? null : id)}
          actions={actions}
        />
      )}
    />
  );
}

type RowActions = {
  readonly toggle: (item: ListItem) => void;
  readonly edit: (item: ListItem) => void;
  readonly addChild: (item: ListItem) => void;
};

function ChecklistRow(props: {
  readonly node: ChecklistRowData;
  readonly canWrite: boolean;
  readonly canMutate: boolean;
  readonly expanded: string | null;
  readonly onExpand: (id: string) => void;
  readonly actions: RowActions;
}) {
  const { item, depth, context } = props.node;
  const closed = isClosedChecklistItem(item);
  const open = props.expanded === item.id;
  const toggle = checklistToggle(item);
  const ownerLabel = checklistOwnerLabel(item.owner);
  const menuActions: MenuAction[] = [
    ...(props.canWrite
      ? [
          {
            id: "toggle",
            title: toggle.label,
            image: toggle.icon,
            attributes: { disabled: !props.canMutate },
          },
          {
            id: "edit",
            title: "Edit",
            image: "square.and.pencil",
            attributes: { disabled: !props.canMutate },
          },
          ...(canNestUnder(depth)
            ? [
                {
                  id: "add-child",
                  title: "Add sub-item",
                  image: "plus",
                  attributes: { disabled: !props.canMutate },
                },
              ]
            : []),
        ]
      : []),
    { id: "copy", title: "Copy text", image: "doc.on.doc" },
  ];
  return (
    <View
      accessibilityRole="none"
      className="border-b border-border-subtle"
      style={{ paddingLeft: Math.min(depth, 3) * 20, opacity: context ? 0.6 : 1 }}
    >
      <View className="flex-row items-center gap-1">
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: closed, disabled: !props.canMutate }}
          accessibilityLabel={`${toggle.label}: ${item.text}`}
          disabled={!props.canMutate}
          onPress={() => props.actions.toggle(item)}
          className="size-11 items-center justify-center active:opacity-60"
        >
          {closed ? (
            <SymbolView
              name="checkmark.circle.fill"
              size={20}
              tintColorClassName="accent-icon-muted"
            />
          ) : (
            <View className="size-5 rounded-full border-2 border-foreground-muted" />
          )}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={`${item.text}, ${ownerLabel}, ${CHECKLIST_STATE_LABEL[item.state]}`}
          accessibilityHint={open ? "Hides details" : "Shows details"}
          onPress={() => props.onExpand(item.id)}
          className="min-h-11 min-w-0 flex-1 justify-center gap-0.5 py-2 active:opacity-60"
        >
          <Text
            className={
              closed
                ? "font-sans text-sm text-foreground-muted line-through"
                : "font-sans text-sm text-foreground"
            }
          >
            {item.ref ? `${item.ref} · ` : ""}
            {item.text}
          </Text>
          <Text className="font-sans text-xs text-foreground-muted">
            {checklistOwnerLabel(item.owner)}
            {item.state === "open" ? "" : ` · ${CHECKLIST_STATE_LABEL[item.state]}`}
            {item.details.trim() === "" ? "" : " · Has details"}
          </Text>
        </Pressable>
        <Menu
          accessible
          accessibilityRole="button"
          accessibilityLabel={`${item.text} actions`}
          title={item.text}
          actions={menuActions}
          onPressAction={({ nativeEvent }) => {
            const id = nativeEvent.event;
            if (id !== "copy" && !props.canMutate) return;
            if (id === "toggle") props.actions.toggle(item);
            else if (id === "edit") props.actions.edit(item);
            else if (id === "add-child") props.actions.addChild(item);
            else if (id === "copy") copyTextWithHaptic(item.text, { target: "item text" });
          }}
        >
          <ControlPill icon="ellipsis" accessibilityLabel={`${item.text} actions`} />
        </Menu>
      </View>
      {open ? <ChecklistItemDetails item={item} /> : null}
    </View>
  );
}

function ChecklistItemDetails(props: { readonly item: ListItem }) {
  const { item } = props;
  return (
    <View className="gap-1 pb-3 pl-12 pr-2">
      {item.details.trim() === "" ? (
        <Text className="text-xs text-foreground-muted">No details.</Text>
      ) : (
        <Text selectable className="text-sm text-foreground-secondary">
          {item.details}
        </Text>
      )}
      {item.note ? (
        <Text selectable className="text-xs text-foreground-secondary">
          Closing note: {item.note}
        </Text>
      ) : null}
      <Text className="text-xs text-foreground-muted">
        {checklistOwnerLabel(item.owner)} · {CHECKLIST_STATE_LABEL[item.state]} · Added{" "}
        <RelativeTime timestamp={item.createdAt} />
        {item.doneAt ? (
          <>
            {" "}
            · Closed <RelativeTime timestamp={item.doneAt} />
          </>
        ) : null}
      </Text>
    </View>
  );
}

function ChecklistEditor(props: {
  readonly threadRef: ScopedThreadRef;
  readonly draftKey: string;
  readonly draft: ChecklistDraft;
  readonly checklist: ThreadChecklist;
  readonly canWrite: boolean;
  readonly refreshing: boolean;
  readonly readError: string | null;
  readonly refresh: () => void;
}) {
  const { draft, draftKey } = props;
  const blocked = draft.saving ? null : checklistDraftBlocked(draft.target, props.checklist.items);
  const needsRefresh =
    props.readError !== null || props.checklist.revision < (draft.error?.retryAtRevision ?? 0);
  const canSave =
    props.canWrite &&
    blocked === null &&
    !props.refreshing &&
    !needsRefresh &&
    !draft.saving &&
    checklistDraftSavable(draft);
  const save = () => {
    if (!canSave) return;
    void saveChecklistDraft(draftKey, props.checklist, (input) =>
      writeThreadChecklist(props.threadRef, input),
    );
  };
  const discard = (message: string) => {
    if (!checklistDraftChanged(draft)) return discardChecklistDraft(draftKey);
    Dialog.confirm({
      title: "Discard your changes?",
      message,
      confirmText: "Discard",
      destructive: true,
      onConfirm: () => discardChecklistDraft(draftKey),
    });
  };
  const heading =
    draft.target.kind === "edit"
      ? "Edit item"
      : draft.target.parent
        ? `New sub-item of “${draft.target.parent.text}”`
        : "New item";

  return (
    <FitSheet
      header={null}
      avoidsKeyboard
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      contentContainerClassName="gap-3 px-5 pt-2"
      footer={
        <View className="flex-row gap-3">
          <View className="flex-1">
            <Button
              label="Cancel"
              fullWidth
              disabled={draft.saving}
              onPress={() => discard("Your unsaved checklist changes will be lost.")}
            />
          </View>
          <View className="flex-1">
            <Button
              label="Save"
              tone="primary"
              fullWidth
              loading={draft.saving}
              disabled={!canSave}
              onPress={save}
            />
          </View>
        </View>
      }
    >
      <Text
        accessibilityRole="header"
        className="font-weave-medium text-sm text-foreground"
        textRole="footnote"
      >
        {draft.saving ? `${heading} · Saving…` : heading}
      </Text>
      {blocked !== null ? (
        <View className="gap-2">
          <Notice
            tone="danger"
            icon="exclamationmark.triangle"
            message={`${blocked} Copy your text, then discard your draft to see the latest.`}
          />
          <View className="flex-row flex-wrap gap-2">
            <Button
              label="Copy my text"
              size="compact"
              onPress={() =>
                void tryCopyTextWithHaptic(
                  draft.details.trim() === "" ? draft.text : `${draft.text}\n\n${draft.details}`,
                  { target: "checklist item" },
                )
              }
            />
            <Button
              label="Discard my draft"
              tone="danger"
              size="compact"
              onPress={() => discard("Copy your text first if you want to keep it.")}
            />
          </View>
        </View>
      ) : draft.error ? (
        <Notice tone="danger" icon="exclamationmark.triangle" message={draft.error.message} />
      ) : !props.canWrite ? (
        <Notice message="Your access to this environment is read-only, so this draft cannot be saved." />
      ) : null}
      {needsRefresh && blocked === null && props.canWrite ? (
        <View className="items-start">
          <Button
            label="Refresh checklist"
            size="compact"
            loading={props.refreshing}
            onPress={props.refresh}
          />
        </View>
      ) : null}
      <AppTextInput
        autoFocus={draft.target.kind === "add"}
        accessibilityLabel="Item text"
        value={draft.text}
        editable={!draft.saving}
        onChangeText={(text) => editChecklistDraft(draftKey, { text: singleLineText(text) })}
        placeholder="What needs doing?"
        returnKeyType="done"
      />
      <AppTextInput
        multiline
        scrollEnabled={false}
        accessibilityLabel="Item details"
        value={draft.details}
        editable={!draft.saving}
        onChangeText={(details) => editChecklistDraft(draftKey, { details })}
        placeholder="Details (optional)"
        textAlignVertical="top"
        className="min-h-28"
      />
      <View className="gap-1">
        <Text className="text-xs text-foreground-muted" textRole="footnote">
          Who is responsible
        </Text>
        <SegmentedControl
          size="compact"
          selected={draft.owner}
          onSelect={(owner) => editChecklistDraft(draftKey, { owner })}
          options={OWNER_OPTIONS}
        />
      </View>
    </FitSheet>
  );
}

function ReadState(props: {
  readonly state: Exclude<AnswerArtifactView<unknown>, { readonly kind: "ready" }>;
  readonly refresh: () => void;
  readonly retrying: boolean;
}) {
  const message = (() => {
    switch (props.state.kind) {
      case "loading":
        return { text: "Loading checklist…", retry: false };
      case "denied":
        return { text: "This device can no longer read this thread.", retry: false };
      case "older-server":
        return {
          text: "This environment's server is too old to show the checklist here. Update it, or open the thread on web or desktop.",
          retry: false,
        };
      case "missing":
        return { text: "This thread is no longer on its server.", retry: true };
      case "failed":
        return { text: `Could not load the checklist. ${props.state.message}`, retry: true };
    }
  })();
  return (
    <View className="items-start gap-2">
      <Text
        selectable
        className={
          props.state.kind === "failed"
            ? "text-sm text-danger-foreground"
            : "text-sm text-foreground-muted"
        }
      >
        {message.text}
      </Text>
      {message.retry ? (
        <Button label="Try again" loading={props.retrying} onPress={props.refresh} />
      ) : null}
    </View>
  );
}
