import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { Platform, Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { cn } from "../../lib/cn";
import { isNonArchiveSideChat, resolveSideChatAttention } from "./inlineSideChat.logic";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { ThreadGlyph } from "./ThreadGlyph";
import { resolveThreadListV2GlyphWorking, resolveThreadListV2Status } from "./threadListV2";

/**
 * Standalone entry point for rewind `contextArchive` branches ("Earlier conversation"),
 * keeping archived history reachable after regular side chats move inline.
 */
export function ThreadContextArchivesRow(props: {
  readonly environmentId: EnvironmentId;
  readonly archives: ReadonlyArray<EnvironmentThreadShell>;
}) {
  const openLinkedThread = useOpenLinkedThread();
  const archives = props.archives.filter((branch) => !isNonArchiveSideChat(branch));
  if (archives.length === 0) return null;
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
  readonly environmentId: EnvironmentId;
  readonly sideChats: ReadonlyArray<EnvironmentThreadShell>;
}) {
  const openLinkedThread = useOpenLinkedThread();
  const sideChats = props.sideChats.filter(isNonArchiveSideChat);
  if (sideChats.length === 0) return null;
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
            const working = resolveThreadListV2GlyphWorking(
              sideChat,
              resolveThreadListV2Status(sideChat),
            );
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
