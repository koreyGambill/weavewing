import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import type { EnvironmentId } from "@weave/contracts";
import { Platform, Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { isNonArchiveSideChat, resolveSideChatAttention } from "./inlineSideChat.logic";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { ThreadGlyph } from "./ThreadGlyph";
import { resolveThreadListV2Status } from "./threadListV2";

/**
 * Standalone entry point for rewind `contextArchive` branches ("Earlier conversation"),
 * keeping archived history reachable after regular side chats move inline.
 */
export function ThreadContextArchivesRow(props: {
  readonly compact?: boolean;
  readonly environmentId: EnvironmentId;
  readonly archives: ReadonlyArray<EnvironmentThreadShell>;
}) {
  const openLinkedThread = useOpenLinkedThread();
  const archives = props.archives.filter((branch) => !isNonArchiveSideChat(branch));
  if (archives.length === 0) return null;
  if (props.compact)
    return <ConversationButton threads={archives} earlier openThread={openLinkedThread} />;
  return (
    <View
      className={cn(
        "flex-row items-center gap-2 py-2 pl-4",
        Platform.OS === "android" ? "bg-thread-canvas" : "bg-screen",
      )}
    >
      <SymbolView name="archivebox" size={12} tintColorClassName="accent-foreground-muted" />
      <Text className="text-xs text-foreground-muted">Earlier</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} className="flex-1">
        <View className="flex-row gap-1 pr-4">
          {archives.map((archive) => (
            <Pressable
              key={archive.id}
              accessibilityRole="button"
              accessibilityLabel={`Open earlier conversation ${archive.title}`}
              className="max-w-56 flex-row items-center gap-1.5 rounded-full bg-subtle px-2.5 py-1"
              onPress={() =>
                openLinkedThread({ environmentId: props.environmentId, threadId: archive.id })
              }
            >
              <Text className="shrink text-xs text-foreground" numberOfLines={1}>
                {archive.title || "Earlier conversation"}
              </Text>
            </Pressable>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

/**
 * Fallback strip for side chats whose source message isn't loaded in the current history page
 * or has no matching anchor or run. Each opens as a standalone thread so no side chat disappears.
 */
export function ThreadSideChatsRow(props: {
  readonly compact?: boolean;
  readonly environmentId: EnvironmentId;
  readonly sideChats: ReadonlyArray<EnvironmentThreadShell>;
}) {
  const openLinkedThread = useOpenLinkedThread();
  const sideChats = props.sideChats.filter(isNonArchiveSideChat);
  if (sideChats.length === 0) return null;
  if (props.compact)
    return <ConversationButton threads={sideChats} openThread={openLinkedThread} />;
  return (
    <View
      className={cn(
        "flex-row items-center gap-2 py-2 pl-4",
        Platform.OS === "android" ? "bg-thread-canvas" : "bg-screen",
      )}
    >
      <SymbolView
        name="bubble.left.and.bubble.right"
        size={12}
        tintColorClassName="accent-foreground-muted"
      />
      <Text className="text-xs text-foreground-muted">Side chats</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} className="flex-1">
        <View className="flex-row gap-1 pr-4">
          {sideChats.map((sideChat) => {
            const needs = resolveSideChatAttention(sideChat);
            const working = resolveThreadListV2Status(sideChat) === "working";
            return (
              <Pressable
                key={sideChat.id}
                accessibilityRole="button"
                accessibilityLabel={`Open side chat ${sideChat.title}${needs === null ? "" : `, needs ${needs}`}${working ? ", working" : ""}`}
                className="max-w-48 flex-row items-center gap-1.5 rounded-full bg-subtle px-2.5 py-1"
                onPress={() =>
                  openLinkedThread({ environmentId: props.environmentId, threadId: sideChat.id })
                }
              >
                <ThreadGlyph
                  threadId={sideChat.id}
                  seed={sideChat.glyphSeed}
                  working={working}
                  attention={needs !== null}
                  size={32}
                />
                <Text className="shrink text-xs text-foreground" numberOfLines={1}>
                  {sideChat.title}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </ScrollView>
    </View>
  );
}

function ConversationButton({
  threads,
  earlier,
  openThread,
}: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly earlier?: boolean;
  readonly openThread: ReturnType<typeof useOpenLinkedThread>;
}) {
  const actions = threads.map((thread) => {
    const needs = resolveSideChatAttention(thread);
    const working = resolveThreadListV2Status(thread) === "working";
    const status = needs ? `needs ${needs}` : working ? "working" : "";
    return {
      id: thread.id,
      title: thread.title || (earlier ? "Earlier conversation" : "Side chat"),
      ...(status ? { subtitle: status } : {}),
    };
  });
  const needsAttention = threads.some((thread) => resolveSideChatAttention(thread) !== null);
  const icon = (
    <SymbolView
      name={earlier ? "archivebox" : "bubble.left.and.bubble.right"}
      size={17}
      tintColorClassName={needsAttention ? "accent-primary-text" : "accent-foreground-muted"}
    />
  );
  const only = threads.length === 1 ? threads[0] : undefined;
  const open = (thread: EnvironmentThreadShell) =>
    openThread({ environmentId: thread.environmentId, threadId: thread.id });
  if (only) {
    const action = actions[0]!;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open ${earlier ? "earlier conversation" : "side chat"} ${action.title}${action.subtitle ? ", " + action.subtitle : ""}`}
        className="size-11 items-center justify-center active:opacity-60"
        onPress={() => open(only)}
      >
        {icon}
      </Pressable>
    );
  }
  return (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={`${earlier ? "Earlier conversations" : "Side chats"}: ${threads.length}`}
      actions={actions}
      onPressAction={({ nativeEvent }) => {
        const thread = threads.find((item) => item.id === nativeEvent.event);
        if (thread) open(thread);
      }}
    >
      <View className="min-h-11 min-w-11 flex-row items-center justify-center gap-1">
        {icon}
        <Text className="text-xs tabular-nums text-foreground-muted">{threads.length}</Text>
      </View>
    </Menu>
  );
}
