import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { View } from "react-native";

import { ScreenContent } from "../../components/ui/ScreenContent";
import { useEnvironmentAccent } from "../../state/environment-accents";
import {
  ThreadAppearanceScope,
  useAppearancePreferences,
} from "../settings/appearance/AppearancePreferencesProvider";
import { ChatEdgeSwipe } from "../layout/workspace/ChatEdgeSwipe";
import { ThreadDetailScreen, type ThreadDetailScreenProps } from "./ThreadDetailScreen";

type BoundThreadScreenProps = ThreadDetailScreenProps & { readonly onBackSwipe?: () => void };

type ThreadScreenContent =
  | { readonly props: BoundThreadScreenProps }
  | { readonly fallback: ReactNode; readonly header?: ReactNode };

function createThreadScreenStore() {
  let current: ThreadScreenContent | null = null;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish: (content: ThreadScreenContent) => {
      current = content;
      for (const listener of listeners) listener();
    },
  };
}
const ThreadScreenContext = createContext<ReturnType<typeof createThreadScreenStore> | null>(null);

function ThreadScreenOutlet() {
  const store = useContext(ThreadScreenContext)!;
  const content = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const environmentId = content !== null && "props" in content ? content.props.environmentId : null;
  const accent = useEnvironmentAccent(environmentId);
  const { themeAppearance } = useAppearancePreferences();
  if (content === null) return null;
  const body = "props" in content ? <ThreadDetailScreen {...content.props} /> : content.fallback;
  const onBackSwipe = "props" in content ? content.props.onBackSwipe : undefined;
  return (
    <ThreadAppearanceScope accent={accent?.[themeAppearance] ?? null}>
      <View className="flex-1 bg-screen android:bg-header">
        {"props" in content ? content.props.header : content.header}
        <ChatEdgeSwipe edge="left" onSwipe={onBackSwipe}>
          <ScreenContent surface="canvas">{body}</ScreenContent>
        </ChatEdgeSwipe>
      </View>
    </ThreadAppearanceScope>
  );
}

// Controllers can change from draft to live without replacing the native screen,
// the keyboard host, or the editor. Publish before paint to avoid an intermediate frame.
export function ThreadScreenHost({ children }: { readonly children: ReactNode }) {
  const [store] = useState(createThreadScreenStore);
  return (
    <ThreadScreenContext.Provider value={store}>
      {children}
      <ThreadScreenOutlet />
    </ThreadScreenContext.Provider>
  );
}

export function ThreadScreenBinding(props: BoundThreadScreenProps) {
  const store = useContext(ThreadScreenContext)!;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- publishes the route's thread screen props to the external store the outlet reads
  useLayoutEffect(() => {
    store.publish({ props });
  });
  return null;
}

export function ThreadScreenFallback({
  children,
  header,
}: {
  readonly children: ReactNode;
  readonly header?: ReactNode;
}) {
  const store = useContext(ThreadScreenContext)!;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- publishes the fallback content and header to the external store the outlet reads
  useLayoutEffect(() => {
    store.publish({ fallback: children, header });
  });
  return null;
}
