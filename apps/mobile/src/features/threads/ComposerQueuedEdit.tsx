import { Button } from "../../components/ui/Button";
import type { ChatAttachment, EnvironmentId, ScopedThreadRef } from "@weave/contracts";
import { useEffect } from "react";
import { Image } from "expo-image";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useAssetUrl } from "../../state/assets";
import { assetImageSource } from "../../lib/assetImageSource";
import { useAtomValue } from "@effect/atom-react";
import { readableMessageText } from "@weave/shared/composerContextReferences";
import * as Dialog from "../../components/ui/Dialog";
import { Toast } from "../../components/ui/Toast";
import {
  deletedEditsAtom,
  deleteSetAsideEdit,
  finishDeleteSetAsideEdit,
  interruptedEditMessage,
  isAlreadyInMessage,
  takeBackEdit,
  undoDeleteSetAsideEdit,
} from "../../state/queued-run-edit";
import { clearComposerDraft, setAsideEditsAtom } from "../../state/use-composer-drafts";
import { environmentThreadDetails } from "../../state/threads";

/** The newest edit that something interrupted, until the user takes it back or deletes it. */
export function SetAsideEditRow(props: {
  readonly threadRef: ScopedThreadRef;
  readonly threadKey: string;
  /** The composer holds something else, such as another edit. */
  readonly composerBusy: boolean;
  readonly connected: boolean;
}) {
  const stored = useAtomValue(setAsideEditsAtom(props.threadKey));
  const thread = useAtomValue(environmentThreadDetails.quietThreadAtom(props.threadRef));
  // Before that, the message may have changed or gone out without this phone knowing.
  const isCurrent =
    useAtomValue(environmentThreadDetails.statusAtom(props.threadRef)) === "live" &&
    props.connected;
  const saved = stored.filter((edit) => isCurrent && isAlreadyInMessage(edit, thread?.projection));
  const edits = stored.filter((edit) => !saved.includes(edit));
  const savedKeys = saved.map(({ key }) => key).join("\n");
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- removes stored edits that turn out to be in their message once the thread has loaded from the server
  useEffect(() => {
    for (const key of savedKeys.split("\n")) if (key) clearComposerDraft(key);
  }, [savedKeys]);
  const deleted = useAtomValue(deletedEditsAtom);
  const undoable = edits.find(({ key }) => key in deleted);
  if (undoable !== undefined)
    return (
      <View className="px-4 pb-3">
        <Toast
          message="Edit deleted"
          action={{ label: "Undo", onPress: () => undoDeleteSetAsideEdit(undoable.key) }}
          onDismiss={() => finishDeleteSetAsideEdit(undoable.key)}
        />
      </View>
    );
  const [edit] = edits;
  if (edit === undefined) return null;
  const { text, attachments, messageEdit } = edit.draft;
  const words = readableMessageText(text).trim().replace(/\s+/g, " ");
  const takeBack = () => {
    if (!takeBackEdit(props.threadKey, edit.key, thread?.projection))
      Dialog.alert("Too many attachments", "Remove some from your message to take this edit back.");
  };
  return (
    <View className="px-4 pb-3">
      <View className="gap-2 rounded-2xl border border-border bg-card p-3">
        <Text className="text-xs text-foreground-muted" accessibilityLiveRegion="polite">
          {interruptedEditMessage[messageEdit?.interruptedBy ?? "unknown"]}
          {messageEdit?.attachmentMissing ? " An attachment you were adding is missing." : ""}
        </Text>
        <Text className="text-foreground" numberOfLines={1}>
          {words || `Attachments: ${attachments.length}`}
        </Text>
        <View className="flex-row items-center justify-end gap-2">
          <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
            {[
              ...(isCurrent ? [] : [props.connected ? "Checking…" : "Waiting for the connection"]),
              ...(edits.length > 1 ? [`${edits.length} unsaved edits`] : []),
            ].join(" · ")}
          </Text>
          <Button
            label="Delete"
            tone="text"
            accessibilityLabel="Delete unsaved edit"
            onPress={() => deleteSetAsideEdit(edit.key)}
          />
          <Button
            label="Take back"
            tone="secondary"
            size="compact"
            accessibilityLabel="Take unsaved edit back into the message box"
            disabled={props.composerBusy || !isCurrent}
            onPress={takeBack}
          />
        </View>
      </View>
    </View>
  );
}

export function ComposerQueuedEditBanner(props: {
  readonly saving: boolean;
  readonly onCancel: () => void;
}) {
  return (
    <View className="flex-row items-center gap-2 px-4 pb-2">
      <SymbolView name="pencil" size={12} tintColorClassName="accent-foreground-muted" />
      <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
        Editing queued message
      </Text>
      <Button
        label="Cancel"
        tone="text"
        accessibilityLabel="Cancel editing queued message"
        disabled={props.saving}
        onPress={props.onCancel}
      />
    </View>
  );
}

export function ComposerQueuedEditAttachments(props: {
  readonly environmentId: EnvironmentId;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly disabled: boolean;
  readonly onRemove: (attachmentId: string) => void;
}) {
  if (props.attachments.length === 0) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always"
      className="grow-0"
      contentContainerClassName="flex-row items-center gap-2"
    >
      {props.attachments.map((attachment) => (
        <QueuedEditAttachmentChip
          key={attachment.id}
          environmentId={props.environmentId}
          attachment={attachment}
          disabled={props.disabled}
          onRemove={props.onRemove}
        />
      ))}
    </ScrollView>
  );
}

function QueuedEditAttachmentChip(props: {
  readonly environmentId: EnvironmentId;
  readonly attachment: ChatAttachment;
  readonly disabled: boolean;
  readonly onRemove: (attachmentId: string) => void;
}) {
  const { attachment } = props;
  const isImage = attachment.mimeType.startsWith("image/");
  const resource = {
    _tag: "attachment",
    attachmentId: attachment.id,
    fileName: attachment.name,
    mimeType: attachment.mimeType,
    disposition: "inline",
  } as const;
  const url = useAssetUrl(props.environmentId, isImage ? resource : null);

  return (
    <View className="max-w-[180px] flex-row items-center gap-2 rounded-xl border border-border bg-card py-1 pl-1 pr-2">
      {isImage && url !== null ? (
        <Image
          source={assetImageSource(props.environmentId, resource, url)}
          cachePolicy="memory-disk"
          contentFit="cover"
          style={{ width: 24, height: 24, borderRadius: 6 }}
          accessibilityIgnoresInvertColors
        />
      ) : (
        <View className="h-6 w-6 items-center justify-center rounded-md bg-subtle">
          <SymbolView
            name={isImage ? "photo" : "doc"}
            size={12}
            tintColorClassName="accent-icon-subtle"
          />
        </View>
      )}
      <Text className="min-w-0 shrink text-xs text-foreground" numberOfLines={1}>
        {attachment.name}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Remove ${attachment.name}`}
        disabled={props.disabled}
        hitSlop={8}
        onPress={() => props.onRemove(attachment.id)}
        className="active:opacity-70 disabled:opacity-40"
      >
        <SymbolView name="xmark.circle.fill" size={14} tintColorClassName="accent-icon-subtle" />
      </Pressable>
    </View>
  );
}
