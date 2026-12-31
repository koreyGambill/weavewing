import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import type { ComponentProps, ReactNode } from "react";
import { Pressable, View } from "react-native";
import { THREAD_WORK_ROW_MIN_HEIGHT, type deriveThreadWorkLogSizing } from "../../lib/layout";

export function WorkLogBlock({
  children,
  layout = "standalone",
  continues = false,
}: {
  children: ReactNode;
  layout?: "standalone" | "group-header";
  continues?: boolean | undefined;
}) {
  return (
    <View className={continues || layout === "group-header" ? "-mx-1 px-1" : "-mx-1 mb-1 px-1"}>
      {children}
    </View>
  );
}

export function WorkLogRows({ children }: { children: ReactNode }) {
  return <View className="gap-px">{children}</View>;
}

export function WorkLogIconSlot({ children, height }: { children: ReactNode; height?: number }) {
  return (
    <View
      className="relative h-6 w-6 shrink-0 items-center justify-center"
      style={height === undefined ? undefined : { height }}
    >
      {children}
    </View>
  );
}

export function WorkLogPressable({
  children,
  rowSizing,
  wraps = false,
  ...props
}: Omit<ComponentProps<typeof Pressable>, "children" | "className" | "style" | "hitSlop"> & {
  children: ReactNode;
  rowSizing?: ReturnType<typeof deriveThreadWorkLogSizing>;
  wraps?: boolean;
}) {
  return (
    <Pressable {...props} hitSlop={4} className="rounded-md px-0.5 py-0 active:bg-subtle">
      <View
        className={cn("flex-row gap-1.5", wraps ? "items-start" : "items-center")}
        style={{ minHeight: rowSizing?.estimatedRowHeight ?? THREAD_WORK_ROW_MIN_HEIGHT }}
      >
        {children}
      </View>
    </Pressable>
  );
}

export function WorkLogLabel({
  children,
  tone = "default",
  wrap,
}: {
  children: ReactNode;
  tone?: "default" | "danger" | "warning";
  wrap?: ReturnType<typeof deriveThreadWorkLogSizing>["wrap"] | undefined;
}) {
  return (
    <Text
      selectable={false}
      numberOfLines={wrap?.lines ?? 1}
      ellipsizeMode="tail"
      style={wrap === undefined ? undefined : { paddingVertical: wrap.inset }}
      className={cn(
        "min-w-0 flex-1 text-sm text-foreground-muted",
        tone === "danger" && "font-weave-medium text-adaptive-rose-600-400",
        tone === "warning" && "font-weave-medium text-warning-foreground",
      )}
    >
      {children}
    </Text>
  );
}
